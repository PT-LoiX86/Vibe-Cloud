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
 * Fetches full monitoring blocks for ACTIVE VMs via one.vm.info in batches of 10.
 * OpenNebula 7.4 pool queries omit <MONITORING>, whereas one.vm.info includes it.
 */
export async function fetchActiveVmMetrics(activeVms = []) {
  const result = new Map();
  if (!Array.isArray(activeVms) || activeVms.length === 0) return result;

  const BATCH_SIZE = 10;
  for (let i = 0; i < activeVms.length; i += BATCH_SIZE) {
    const batch = activeVms.slice(i, i + BATCH_SIZE);
    const settled = await Promise.allSettled(
      batch.map((vm) =>
        callOne("one.vm.info", [Number(vm.opennebulaVmId)], env.oneServerUser),
      ),
    );

    for (let j = 0; j < settled.length; j += 1) {
      const outcome = settled[j];
      const targetVm = batch[j];
      if (outcome.status !== "fulfilled") {
        console.warn(
          `Failed to poll one.vm.info for VM #${targetVm.opennebulaVmId}:`,
          outcome.reason?.message || outcome.reason,
        );
        continue;
      }

      const parsed = parseOneXml(outcome.value);
      const vm = parsed?.VM;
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
      const allocatedMemMb =
        Number(targetVm.memoryMb || 0) || toNumber(tpl?.MEMORY, 0);
      const sample = parseMonitoringBlock(latestMon, allocatedMemMb);
      if (sample) {
        result.set(vmId, sample);
      }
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

export const RANGE_TO_MS = {
  "15m": 15 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  all: null,
};

export function downsampleArray(items, maxPoints = 240) {
  if (items.length <= maxPoints) return items;
  const step = (items.length - 1) / (maxPoints - 1);
  const out = [];
  for (let i = 0; i < maxPoints; i += 1) {
    out.push(items[Math.round(i * step)]);
  }
  return out;
}

export function serializeMetricSample(s, vcpu) {
  const memAlloc = s.memoryAllocatedMb || 1;
  const memoryUsedPct = Number(
    Math.min(100, (s.memoryUsedMb / memAlloc) * 100).toFixed(1),
  );
  const cpuNormalizedPct = Number(
    Math.min(100, s.cpuPercent / Math.max(1, vcpu || 1)).toFixed(1),
  );

  return {
    sampledAt: s.sampledAt.toISOString(),
    cpuPercent: s.cpuPercent,
    cpuNormalizedPct,
    memoryUsedMb: s.memoryUsedMb,
    memoryAllocatedMb: s.memoryAllocatedMb,
    memoryUsedPct,
    netRxBytes: Number(s.netRxBytes),
    netTxBytes: Number(s.netTxBytes),
    netRxKbps: Number((s.netRxBps / 1024).toFixed(2)),
    netTxKbps: Number((s.netTxBps / 1024).toFixed(2)),
    diskRdBytes: Number(s.diskRdBytes),
    diskWrBytes: Number(s.diskWrBytes),
    diskRdKbps: Number((s.diskRdBps / 1024).toFixed(2)),
    diskWrKbps: Number((s.diskWrBps / 1024).toFixed(2)),
    diskRdIops: s.diskRdIops,
    diskWrIops: s.diskWrIops,
    rootDiskUsedMb: s.rootDiskUsedMb,
  };
}
