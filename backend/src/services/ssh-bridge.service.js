import { Client as SshClient } from "ssh2";
import * as keyVault from "./vm-key-vault.service.js";

function decryptKey(vm) {
  const fn = keyVault.decryptVmPrivateKey || keyVault.decryptPrivateKey;
  if (typeof fn !== "function") {
    throw new Error(
      "vm-key-vault.service.js must export decryptVmPrivateKey or decryptPrivateKey.",
    );
  }
  // Support both object-arg and 3-positional-arg signatures
  if (fn.length >= 3) {
    return fn(vm.encryptedPrivateKey, vm.keyIv, vm.keyAuthTag);
  }
  return fn({
    encryptedPrivateKey: vm.encryptedPrivateKey,
    keyIv: vm.keyIv,
    keyAuthTag: vm.keyAuthTag,
  });
}

export function attachSshBridge({ ws, vm, onActivity, onClose }) {
  const sendControl = (payload) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  if (!vm.ipAddress) {
    sendControl({
      type: "error",
      message: "VM does not have an assigned IP address yet.",
    });
    ws.close(4004, "No IP address");
    onClose("no_ip_address");
    return () => {};
  }

  if (!vm.encryptedPrivateKey || !vm.keyIv || !vm.keyAuthTag) {
    sendControl({
      type: "error",
      message:
        "Portal managed SSH key is not available for this VM. Switch to the VNC Display tab instead.",
    });
    ws.close(4005, "No managed SSH key");
    onClose("no_managed_ssh_key");
    return () => {};
  }

  let privateKey;
  try {
    privateKey = decryptKey(vm);
  } catch (err) {
    sendControl({
      type: "error",
      message: `Failed to unlock portal SSH key: ${err.message}`,
    });
    ws.close(4500, "Key decrypt failed");
    onClose("key_decrypt_failed");
    return () => {};
  }

  const ssh = new SshClient();
  let stream = null;
  let cleanedUp = false;
  let pendingCols = 100;
  let pendingRows = 30;

  const cleanup = (reason = "closed") => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      if (stream) stream.end();
    } catch {}
    try {
      ssh.end();
    } catch {}
    onClose(reason);
  };

  ssh.on("ready", () => {
    ssh.shell(
      { term: "xterm-256color", cols: pendingCols, rows: pendingRows },
      (err, shellStream) => {
        if (err) {
          sendControl({
            type: "error",
            message: `SSH shell allocation failed: ${err.message}`,
          });
          ws.close(4500, "Shell failed");
          cleanup("shell_error");
          return;
        }

        stream = shellStream;
        sendControl({ type: "status", status: "connected" });

        stream.on("data", (chunk) => {
          onActivity();
          if (ws.readyState === ws.OPEN) {
            ws.send(
              JSON.stringify({ type: "output", data: chunk.toString("utf8") }),
            );
          }
        });

        stream.stderr?.on("data", (chunk) => {
          onActivity();
          if (ws.readyState === ws.OPEN) {
            ws.send(
              JSON.stringify({ type: "output", data: chunk.toString("utf8") }),
            );
          }
        });

        stream.on("close", () => {
          if (ws.readyState === ws.OPEN) {
            ws.close(1000, "Remote shell exited");
          }
          cleanup("remote_shell_closed");
        });
      },
    );
  });

  ssh.on("error", (err) => {
    let friendly = `SSH connection error: ${err.message}`;
    if (err.code === "ECONNREFUSED") {
      friendly =
        "SSH port 22 refused connection (sshd may still be booting). Try reconnecting or switch to VNC Display.";
    } else if (err.level === "client-authentication") {
      friendly =
        "Portal SSH key authentication was rejected by the guest VM. Switch to VNC Display to inspect authorized_keys.";
    } else if (err.level === "client-timeout") {
      friendly = `Timed out connecting to ${vm.ipAddress}:22. Check guest networking or switch to VNC Display.`;
    }
    sendControl({ type: "error", message: friendly });
    if (ws.readyState === ws.OPEN) {
      ws.close(4502, "SSH error");
    }
    cleanup(`ssh_error:${err.code || err.level || "unknown"}`);
  });

  ssh.on("end", () => {
    if (ws.readyState === ws.OPEN) {
      ws.close(1000, "SSH connection ended");
    }
    cleanup("ssh_ended");
  });

  ws.on("message", (raw) => {
    onActivity();
    try {
      const msg = JSON.parse(raw.toString("utf8"));
      if (msg.type === "resize") {
        const cols = Math.min(400, Math.max(20, Number(msg.cols) || 100));
        const rows = Math.min(200, Math.max(5, Number(msg.rows) || 30));
        pendingCols = cols;
        pendingRows = rows;
        if (stream) {
          stream.setWindow(rows, cols, 0, 0);
        }
      } else if (
        msg.type === "input" &&
        typeof msg.data === "string" &&
        stream
      ) {
        stream.write(msg.data);
      }
    } catch {
      // Ignore malformed client frames
    }
  });

  ws.on("close", () => cleanup("client_closed"));

  const username = vm.operatingSystem?.defaultSshUser || "root";
  ssh.connect({
    host: vm.ipAddress,
    port: 22,
    username,
    privateKey,
    readyTimeout: 10_000,
    keepaliveInterval: 15_000,
    keepaliveCountMax: 3,
  });

  return cleanup;
}
