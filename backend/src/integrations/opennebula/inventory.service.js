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
  const num = Number(extractScalar(val));
  return Number.isFinite(num) ? num : fallback;
}

function firstNode(val) {
  return Array.isArray(val) ? val[0] : val;
}

function extractVmQuota(quotaBlock) {
  const block = firstNode(quotaBlock);
  const vmEntry = firstNode(block?.VM);
  if (!vmEntry) {
    return {
      vms: { used: 0, limit: null },
      memoryMb: { used: 0, limit: null },
      cpu: { used: 0, limit: null },
      diskMb: { used: 0, limit: null },
    };
  }

  const parseLimit = (val) => {
    const scalar = extractScalar(val);
    if (scalar === null || scalar === undefined || scalar === "") return null;
    const num = Number(scalar);
    return !Number.isFinite(num) || num < 0 ? null : num;
  };

  return {
    vms: {
      used: toNumber(vmEntry.VMS_USED, 0),
      limit: parseLimit(vmEntry.VMS),
    },
    memoryMb: {
      used: toNumber(vmEntry.MEMORY_USED, 0),
      limit: parseLimit(vmEntry.MEMORY),
    },
    cpu: {
      used: toNumber(vmEntry.CPU_USED, 0),
      limit: parseLimit(vmEntry.CPU),
    },
    diskMb: {
      used: toNumber(
        vmEntry.SYSTEM_DISK_SIZE_USED ?? vmEntry.DISK_SIZE_USED,
        0,
      ),
      limit: parseLimit(vmEntry.SYSTEM_DISK_SIZE ?? vmEntry.DISK_SIZE),
    },
  };
}

export async function getUserQuotaAndUsage(opennebulaUsername) {
  const userXml = await callOne("one.user.info", [-1], opennebulaUsername);
  const userParsed = parseOneXml(userXml);
  const userObj = firstNode(userParsed?.USER) || {};
  const gid = toNumber(userObj.GID, env.oneDefaultGroupId);

  const userQuotas = extractVmQuota(userObj.VM_QUOTA);

  let groupQuotas = null;
  try {
    const groupXml = await callOne("one.group.info", [gid], env.oneServerUser);
    const groupParsed = parseOneXml(groupXml);
    const groupObj = firstNode(groupParsed?.GROUP) || {};
    groupQuotas = extractVmQuota(groupObj.VM_QUOTA);
  } catch {
    groupQuotas = null;
  }

  const rawId = extractScalar(userObj.ID);
  const opennebulaUserId =
    rawId !== null &&
    rawId !== undefined &&
    rawId !== "" &&
    Number.isFinite(Number(rawId))
      ? Number(rawId)
      : null;

  return {
    opennebulaUserId,
    opennebulaUsername: extractScalar(userObj.NAME) ?? opennebulaUsername,
    groupId: gid,
    groupName: extractScalar(userObj.GNAME) || "users",
    userQuotas,
    groupQuotas,
  };
}

export async function getInfrastructureCapacity() {
  const adminActor = env.oneServerUser;
  const [hostPoolXml, dsPoolXml] = await Promise.all([
    callOne("one.hostpool.info", [], adminActor),
    callOne("one.datastorepool.info", [], adminActor),
  ]);

  const hostsRaw = parseOneXml(hostPoolXml)?.HOST_POOL?.HOST || [];
  const datastoresRaw = parseOneXml(dsPoolXml)?.DATASTORE_POOL?.DATASTORE || [];

  const hosts = hostsRaw.map((h) => {
    const share =
      (Array.isArray(h.HOST_SHARE) ? h.HOST_SHARE[0] : h.HOST_SHARE) || {};
    const monArr = Array.isArray(h.MONITORING)
      ? h.MONITORING
      : h.MONITORING
        ? [h.MONITORING]
        : [];
    const latestMon = monArr[monArr.length - 1] || {};

    const totalMemKb = toNumber(share.TOTAL_MEM, 0);
    const allocMemKb = toNumber(share.MEM_USAGE, 0);
    const usedMemKb = toNumber(share.USED_MEM, 0);
    const freeMemKb = toNumber(share.FREE_MEM, 0);

    const totalCpu = Math.round(toNumber(share.TOTAL_CPU, 0));
    const allocatedCpu = Math.round(toNumber(share.CPU_USAGE, 0));
    const usedCpu = Math.round(toNumber(share.USED_CPU, 0));

    const stateCode = toNumber(h.STATE, 0);
    const stateLabel =
      stateCode === 2
        ? "MONITORED"
        : stateCode === 3
          ? "ERROR"
          : stateCode === 4
            ? "DISABLED"
            : `STATE_${stateCode}`;

    const rawPollTs =
      toNumber(latestMon.TIMESTAMP, 0) || toNumber(h.LAST_MON_TIME, 0);
    const sampledAt =
      rawPollTs > 0
        ? new Date(rawPollTs * 1000)
        : new Date(Math.floor(Date.now() / 30_000) * 30_000);

    return {
      id: toNumber(h.ID, 0),
      name: String(extractScalar(h.NAME) || `host-${h.ID}`),
      stateCode,
      stateLabel,
      runningVms: toNumber(share.RUNNING_VMS, 0),
      totalMemoryMb: Math.round(totalMemKb / 1024),
      allocatedMemoryMb: Math.round(allocMemKb / 1024),
      usedMemoryMb: Math.round(usedMemKb / 1024),
      freeMemoryMb: Math.round(freeMemKb / 1024),
      totalCpuUnits: totalCpu,
      allocatedCpuUnits: allocatedCpu,
      usedCpuUnits: usedCpu,
      sampledAt,
    };
  });

  const datastores = datastoresRaw.map((ds) => {
    const dsType = toNumber(ds.TYPE, 0);
    const dsState = toNumber(ds.STATE, 0);
    return {
      id: toNumber(ds.ID, 0),
      name: String(extractScalar(ds.NAME) || `ds-${ds.ID}`),
      type: dsType === 0 ? "IMAGE" : dsType === 1 ? "SYSTEM" : "FILE",
      stateLabel: dsState === 0 ? "READY" : `STATE_${dsState}`,
      totalMb: toNumber(ds.TOTAL_MB, 0),
      usedMb: toNumber(ds.USED_MB, 0),
      freeMb: toNumber(ds.FREE_MB, 0),
    };
  });

  const monitoredHosts = hosts.filter((h) => h.stateCode === 2);

  const totalMemoryMb = monitoredHosts.reduce(
    (acc, h) => acc + h.totalMemoryMb,
    0,
  );
  const allocatedMemoryMb = monitoredHosts.reduce(
    (acc, h) => acc + h.allocatedMemoryMb,
    0,
  );
  const usedMemoryMb = monitoredHosts.reduce(
    (acc, h) => acc + h.usedMemoryMb,
    0,
  );
  const availableMemoryMb = monitoredHosts.reduce(
    (acc, h) => acc + Math.max(0, h.totalMemoryMb - h.allocatedMemoryMb),
    0,
  );

  const totalCpuUnits = monitoredHosts.reduce(
    (acc, h) => acc + h.totalCpuUnits,
    0,
  );
  const allocatedCpuUnits = monitoredHosts.reduce(
    (acc, h) => acc + h.allocatedCpuUnits,
    0,
  );
  const usedCpuUnits = monitoredHosts.reduce(
    (acc, h) => acc + h.usedCpuUnits,
    0,
  );
  const availableCpuUnits = monitoredHosts.reduce(
    (acc, h) => acc + Math.max(0, h.totalCpuUnits - h.allocatedCpuUnits),
    0,
  );

  const systemDs = datastores.find((d) => d.type === "SYSTEM") || datastores[0];
  const totalDiskMb = systemDs ? systemDs.totalMb : 0;
  const availableDiskMb = systemDs ? systemDs.freeMb : 0;

  return {
    hosts,
    datastores,
    summary: {
      totalMemoryMb,
      allocatedMemoryMb,
      usedMemoryMb,
      availableMemoryMb,
      totalCpuUnits,
      allocatedCpuUnits,
      usedCpuUnits,
      availableCpuUnits,
      availableDiskMb,
      totalDiskMb,
    },
  };
}

function floorToStep(value, step, min) {
  const floored = Math.floor(value / step) * step;
  return Math.max(min, Number(floored.toFixed(2)));
}

export function computeDynamicQuotaLimits(infra) {
  const { totalCpuUnits, totalMemoryMb, totalDiskMb } = infra.summary;

  if (totalCpuUnits <= 0 || totalMemoryMb <= 0 || totalDiskMb <= 0) {
    throw new Error(
      "No monitored OpenNebula hosts or datastores reported usable capacity.",
    );
  }

  const hostCpuCores = Number((totalCpuUnits / 100).toFixed(2));
  const hostDiskGb = Math.floor(totalDiskMb / 1024);

  const maxCpu = floorToStep(hostCpuCores * env.quotaUserCpuRatio, 0.5, 0.5);
  const maxMemoryMb = floorToStep(
    totalMemoryMb * env.quotaUserMemoryRatio,
    256,
    256,
  );
  const maxDiskGb = floorToStep(hostDiskGb * env.quotaUserDiskRatio, 1, 1);
  const maxVms = Math.max(
    1,
    Math.min(
      Math.floor(maxCpu / env.quotaMinVmCpu),
      Math.floor(maxMemoryMb / env.quotaMinVmMemoryMb),
    ),
  );

  return {
    host: {
      cpuCores: hostCpuCores,
      memoryMb: totalMemoryMb,
      diskGb: hostDiskGb,
    },
    ratios: {
      cpu: env.quotaUserCpuRatio,
      memory: env.quotaUserMemoryRatio,
      disk: env.quotaUserDiskRatio,
    },
    limits: {
      maxVms,
      maxMemoryMb,
      maxCpu,
      maxDiskGb,
    },
  };
}
