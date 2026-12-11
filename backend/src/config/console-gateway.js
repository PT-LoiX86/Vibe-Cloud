import crypto from "node:crypto";
import { WebSocketServer } from "ws";
import { prisma } from "./prisma.js";
import { env } from "./env.js";
import { sessionMiddleware } from "./session.js";
import { recordAudit } from "../services/audit.service.js";
import { attachSshBridge } from "../services/ssh-bridge.service.js";
import { attachVncBridge } from "../services/vnc-bridge.service.js";

const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const HEARTBEAT_INTERVAL_MS = 30 * 1000;

export function hashConsoleTicket(rawTicket) {
  return crypto.createHash("sha256").update(rawTicket).digest("hex");
}

function isAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  if (origin === env.frontendOrigin) return true;
  if (
    !env.isProd &&
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  ) {
    return true;
  }
  return false;
}

function runSessionMiddleware(req) {
  return new Promise((resolve, reject) => {
    sessionMiddleware(req, {}, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function rejectUpgrade(socket, statusCode, message) {
  socket.write(
    `HTTP/1.1 ${statusCode} ${message}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${message}`,
  );
  socket.destroy();
}

export function attachConsoleGateway(httpServer) {
  const wss = new WebSocketServer({
    noServer: true,
    // Accept "binary" subprotocol requested by noVNC while allowing plain WS for SSH
    handleProtocols: (protocols) => {
      if (protocols.has("binary")) return "binary";
      return false;
    },
  });

  httpServer.on("upgrade", async (req, socket, head) => {
    try {
      const url = new URL(
        req.url || "/",
        `http://${req.headers.host || "localhost"}`,
      );
      if (url.pathname !== "/api/ws/console") {
        socket.destroy();
        return;
      }

      if (!isAllowedOrigin(req)) {
        return rejectUpgrade(socket, 403, "Forbidden Origin");
      }

      await runSessionMiddleware(req);
      const sessionUserId = req.session?.userId;
      if (!sessionUserId) {
        return rejectUpgrade(socket, 401, "Authentication Required");
      }

      const rawTicket = url.searchParams.get("ticket");
      if (!rawTicket || rawTicket.length < 32) {
        return rejectUpgrade(socket, 400, "Missing Console Ticket");
      }

      const tokenHash = hashConsoleTicket(rawTicket);
      const now = new Date();

      // Atomically consume single-use ticket bound to this exact authenticated user
      const consumed = await prisma.vmConsoleSession.updateMany({
        where: {
          tokenHash,
          userId: sessionUserId,
          consumedAt: null,
          expiresAt: { gt: now },
        },
        data: {
          consumedAt: now,
        },
      });

      if (consumed.count === 0) {
        return rejectUpgrade(socket, 403, "Invalid or Expired Console Ticket");
      }

      const consoleSession = await prisma.vmConsoleSession.findUnique({
        where: { tokenHash },
        include: {
          user: {
            select: { id: true, accountStatus: true, opennebulaUsername: true },
          },
          virtualMachine: {
            include: {
              operatingSystem: { select: { name: true, defaultSshUser: true } },
            },
          },
        },
      });

      if (
        !consoleSession ||
        consoleSession.user.accountStatus !== "ACTIVE" ||
        consoleSession.virtualMachine.userId !== sessionUserId ||
        consoleSession.virtualMachine.status !== "ACTIVE"
      ) {
        return rejectUpgrade(socket, 403, "VM Unavailable for Console Access");
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req, consoleSession);
      });
    } catch (err) {
      console.error("Console WebSocket upgrade error:", err.message);
      rejectUpgrade(socket, 500, "Console Upgrade Failed");
    }
  });

  wss.on("connection", async (ws, _req, consoleSession) => {
    const vm = consoleSession.virtualMachine;
    const connectedAt = Date.now();
    let lastActivityAt = Date.now();
    let isAlive = true;
    let finalized = false;
    let heartbeatTimer = null;

    prisma.vmConsoleSession
      .update({
        where: { id: consoleSession.id },
        data: { connectedAt: new Date(connectedAt) },
      })
      .catch(() => {});

    recordAudit({
      actorUserId: consoleSession.userId,
      targetType: "VirtualMachine",
      targetId: String(vm.opennebulaVmId),
      action: "VM_CONSOLE_OPENED",
      metadata: {
        consoleSessionId: consoleSession.id,
        protocol: consoleSession.protocol,
        vmName: vm.name,
      },
    });

    const finalizeSession = async (reason) => {
      if (finalized || ws.readyState !== ws.OPEN) {
        teardownBridge("closed_during_setup");
        return;
      }
      finalized = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }

      const durationSec = Math.max(
        0,
        Math.round((Date.now() - connectedAt) / 1000),
      );

      try {
        await prisma.vmConsoleSession.update({
          where: { id: consoleSession.id },
          data: {
            disconnectedAt: new Date(),
            closeReason: String(reason || "closed").slice(0, 120),
          },
        });
      } catch {}

      await recordAudit({
        actorUserId: consoleSession.userId,
        targetType: "VirtualMachine",
        targetId: String(vm.opennebulaVmId),
        action: "VM_CONSOLE_CLOSED",
        metadata: {
          consoleSessionId: consoleSession.id,
          protocol: consoleSession.protocol,
          durationSec,
          reason,
        },
      });
    };

    ws.on("pong", () => {
      isAlive = true;
    });

    const onActivity = () => {
      lastActivityAt = Date.now();
    };

    let teardownBridge = () => {};
    if (consoleSession.protocol === "SSH") {
      teardownBridge = attachSshBridge({
        ws,
        vm,
        onActivity,
        onClose: finalizeSession,
      });
    } else if (consoleSession.protocol === "VNC") {
      teardownBridge = await attachVncBridge({
        ws,
        vm,
        opennebulaUsername: consoleSession.user.opennebulaUsername,
        onActivity,
        onClose: finalizeSession,
      });
    }

    if (finalized || ws.readyState !== ws.OPEN) {
      teardownBridge("closed_during_setup");
      return;
    }

    heartbeatTimer = setInterval(async () => {
      if (!isAlive) {
        teardownBridge("heartbeat_timeout");
        ws.terminate();
        return;
      }

      if (Date.now() - lastActivityAt > IDLE_TIMEOUT_MS) {
        if (ws.readyState === ws.OPEN) {
          ws.close(4008, "Session closed due to inactivity");
        }
        teardownBridge("idle_timeout");
        return;
      }

      try {
        const currentVm = await prisma.virtualMachine.findUnique({
          where: { id: vm.id },
          select: {
            status: true,
            user: { select: { accountStatus: true } },
          },
        });
        if (
          !currentVm ||
          currentVm.status !== "ACTIVE" ||
          currentVm.user?.accountStatus !== "ACTIVE"
        ) {
          if (ws.readyState === ws.OPEN) {
            ws.close(4009, "VM or account is no longer active");
          }
          teardownBridge("vm_or_account_state_changed");
          return;
        }
      } catch {}

      isAlive = false;
      ws.ping();
    }, HEARTBEAT_INTERVAL_MS);
  });

  return wss;
}
