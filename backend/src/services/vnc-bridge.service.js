import net from "node:net";
import { callOne } from "../integrations/opennebula/xmlrpc-client.js";
import { parseOneXml } from "../integrations/opennebula/xml-parser.js";

function extractScalar(val) {
  if (val === null || val === undefined) return null;
  if (Array.isArray(val)) return extractScalar(val[0]);
  if (typeof val === "object") {
    if ("#text" in val) return extractScalar(val["#text"]);
    if ("_" in val) return extractScalar(val._);
    return null;
  }
  return val;
}

export async function getLiveVmVncTarget(opennebulaUsername, opennebulaVmId) {
  const xml = await callOne(
    "one.vm.info",
    [Number(opennebulaVmId)],
    opennebulaUsername,
  );
  const parsed = parseOneXml(xml);
  const vm = Array.isArray(parsed?.VM) ? parsed.VM[0] : parsed?.VM;
  if (!vm) {
    throw new Error("VM not found in OpenNebula.");
  }

  const state = Number(extractScalar(vm.STATE));
  const lcmState = Number(extractScalar(vm.LCM_STATE));
  if (state !== 3 || lcmState !== 3) {
    throw new Error("VM must be ACTIVE and RUNNING for VNC console access.");
  }

  const tpl = Array.isArray(vm.TEMPLATE) ? vm.TEMPLATE[0] : vm.TEMPLATE;
  const graphics = Array.isArray(tpl?.GRAPHICS)
    ? tpl.GRAPHICS[0]
    : tpl?.GRAPHICS;

  const port = Number(extractScalar(graphics?.PORT));
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error("OpenNebula did not report a live VNC graphics port.");
  }

  const historyArr = vm?.HISTORY_RECORDS?.HISTORY || [];
  const latestHistory = Array.isArray(historyArr)
    ? historyArr[historyArr.length - 1]
    : historyArr;
  const rawHost = String(
    extractScalar(latestHistory?.HOSTNAME) || "localhost",
  ).trim();
  const host = rawHost === "localhost" ? "127.0.0.1" : rawHost;

  return { host, port };
}

export async function attachVncBridge({
  ws,
  vm,
  opennebulaUsername,
  onActivity,
  onClose,
}) {
  let closedBeforeConnect = false;
  const onEarlyClose = () => {
    closedBeforeConnect = true;
  };
  ws.once("close", onEarlyClose);

  let target;
  try {
    target = await getLiveVmVncTarget(opennebulaUsername, vm.opennebulaVmId);
  } catch (err) {
    ws.off("close", onEarlyClose);
    console.error(
      `VNC lookup failed for VM #${vm.opennebulaVmId}:`,
      err.message,
    );
    if (ws.readyState === ws.OPEN) {
      ws.close(4502, err.message.slice(0, 120));
    }
    onClose(`vnc_lookup_failed:${err.message}`);
    return () => {};
  }

  ws.off("close", onEarlyClose);
  if (closedBeforeConnect || ws.readyState !== ws.OPEN) {
    onClose("client_closed_before_vnc_connect");
    return () => {};
  }

  const tcp = net.createConnection({ host: target.host, port: target.port });
  let cleanedUp = false;

  const cleanup = (reason = "closed") => {
    if (cleanedUp) return;
    cleanedUp = true;
    try {
      tcp.destroy();
    } catch {}
    onClose(reason);
  };

  tcp.setNoDelay(true);

  tcp.on("data", (chunk) => {
    onActivity();
    if (ws.readyState === ws.OPEN) {
      ws.send(chunk, { binary: true });
    }
  });

  tcp.on("error", (err) => {
    if (ws.readyState === ws.OPEN) {
      ws.close(4502, `VNC TCP error: ${err.code || err.message}`.slice(0, 120));
    }
    cleanup(`vnc_tcp_error:${err.code || "unknown"}`);
  });

  tcp.on("close", () => {
    if (ws.readyState === ws.OPEN) {
      ws.close(1000, "VNC server closed connection");
    }
    cleanup("vnc_server_closed");
  });

  ws.on("message", (data) => {
    onActivity();
    if (!tcp.destroyed) {
      const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
      tcp.write(buf);
    }
  });

  ws.on("close", () => cleanup("client_closed"));

  return cleanup;
}
