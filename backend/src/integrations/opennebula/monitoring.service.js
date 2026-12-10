import { callOne } from "./xmlrpc-client.js";
import { parseOneXml } from "./xml-parser.js";
import { env } from "../../config/env.js";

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

function toNumber(val, fallback = 0) {
  const scalar = extractScalar(val);
  const num = Number(scalar);
  return Number.isFinite(num) ? num : fallback;
}

function toBigInt(val) {
  const num = Math.max(0, Math.round(toNumber(val, 0)));
  return BigInt(num);
}

export function parseMonitoringBlock(mon, allocatedMemMb = 0) {
  if (!mon || typeof mon !== "object") return null;

  const tsSeconds = toNumber(mon.TIMESTAMP, 0);
  if (!tsSeconds || tsSeconds <= 0) return null;

  const memKb = Math.max(0, toNumber(mon.MEMORY, 0));
  const memoryUsedMb = Number((memKb / 1024).toFixed(1));

  // Extract thin-provisioned qcow2 usage for Disk 0 (root disk) in MB
  let rootDiskUsedMb = null;
  const diskSizes = Array.isArray(mon.DISK_SIZE)
    ? mon.DISK_SIZE
    : mon.DISK_SIZE
      ? [mon.DISK_SIZE]
      : [];
  const disk0 = diskSizes.find((d) => toNumber(d?.ID, -1) === 0);
  if (disk0 && extractScalar(disk0.SIZE) !== null) {
    rootDiskUsedMb = Math.max(0, Math.round(toNumber(disk0.SIZE, 0)));
  }

  const qemuPing = String(extractScalar(mon.VM_QEMU_PING) || "").trim();

  return {
    sampledAt: new Date(tsSeconds * 1000),
    cpuPercent: Number(Math.max(0, toNumber(mon.CPU, 0)).toFixed(2)),
    memoryUsedMb,
    memoryAllocatedMb: Number(allocatedMemMb || 0),
    netRxBytes: toBigInt(mon.NETRX),
    netTxBytes: toBigInt(mon.NETTX),
    netRxBps: Number(Math.max(0, toNumber(mon.NETRX_BW, 0)).toFixed(2)),
    netTxBps: Number(Math.max(0, toNumber(mon.NETTX_BW, 0)).toFixed(2)),
    diskRdBytes: toBigInt(mon.DISKRDBYTES),
    diskWrBytes: toBigInt(mon.DISKWRBYTES),
    diskRdBps: Number(Math.max(0, toNumber(mon.DISKRDBYTES_BW, 0)).toFixed(2)),
    diskWrBps: Number(Math.max(0, toNumber(mon.DISKWRBYTES_BW, 0)).toFixed(2)),
    diskRdIops: Number(Math.max(0, toNumber(mon.DISKRDIOPS_BW, 0)).toFixed(2)),
    diskWrIops: Number(Math.max(0, toNumber(mon.DISKWRIOPS_BW, 0)).toFixed(2)),
    rootDiskUsedMb,
    guestAgentNote: qemuPing || null,
  };
}

/**
 * Fetches full monitoring blocks for all ACTIVE (state=3) VMs in a single XML-RPC call.
 * Uses one.vmpool.infoextended so <MONITORING> is included.
 */
export async function fetchActiveVmMetricsFromPool() {
  // filter=-2 (all VMs), start=-1, end=-1, state=3 (ACTIVE only)
  const poolXml = await callOne(
    "one.vmpool.infoextended",
    [-2, -1, -1, 3],
    env.oneServerUser,
  );
  const parsed = parseOneXml(poolXml);
  const vms = parsed?.VM_POOL?.VM || [];

  const result = new Map();
  for (const vm of vms) {
    if (!vm) continue;
    const vmId = toNumber(vm.ID, NaN);
    const state = toNumber(vm.STATE, -1);
    const lcmState = toNumber(vm.LCM_STATE, -1);
    if (Number.isNaN(vmId) || state !== 3 || lcmState !== 3) continue;

    const monList = Array.isArray(vm.MONITORING)
      ? vm.MONITORING
      : vm.MONITORING
        ? [vm.MONITORING]
        : [];
    const latestMon = monList[monList.length - 1];
    if (!latestMon) continue;

    const tpl = Array.isArray(vm.TEMPLATE) ? vm.TEMPLATE[0] : vm.TEMPLATE;
    const allocatedMemMb = toNumber(tpl?.MEMORY, 0);
    const sample = parseMonitoringBlock(latestMon, allocatedMemMb);
    if (sample) {
      result.set(vmId, sample);
    }
  }
  return result;
}

/**
 * Fetches OpenNebula's native rolling monitoring buffer for a single VM
 * (impersonating the VM's owner so OpenNebula ACLs are respected).
 * Used for immediate backfill on first view of an existing VM.
 */
export async function fetchVmMonitoringBackfill(
  opennebulaUsername,
  opennebulaVmId,
  allocatedMemMb,
) {
  const xml = await callOne(
    "one.vm.monitoring",
    [Number(opennebulaVmId)],
    opennebulaUsername,
  );
  const parsed = parseOneXml(xml);
  const root = parsed?.MONITORING_DATA || {};

  // OpenNebula returns <MONITORING_DATA><VM><MONITORING>...</MONITORING></VM></MONITORING_DATA>
  // or <MONITORING_DATA><MONITORING>...</MONITORING></MONITORING_DATA>
  let rawBlocks = [];
  if (Array.isArray(root.VM) && root.VM.length > 0) {
    for (const entry of root.VM) {
      if (Array.isArray(entry?.MONITORING)) {
        rawBlocks.push(...entry.MONITORING);
      } else if (entry?.MONITORING) {
        rawBlocks.push(entry.MONITORING);
      }
    }
  } else if (Array.isArray(root.MONITORING)) {
    rawBlocks = root.MONITORING;
  }

  const samples = [];
  for (const block of rawBlocks) {
    const sample = parseMonitoringBlock(block, allocatedMemMb);
    if (sample) samples.push(sample);
  }
  return samples;
}
