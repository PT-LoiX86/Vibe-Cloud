import { Router } from "express";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { requireAdmin } from "../middleware/auth.middleware.js";
import { env } from "../config/env.js";
import {
  provisionOpenNebulaUser,
  applyUserQuota,
} from "../integrations/opennebula/identity.service.js";
import { recordAudit } from "../services/audit.service.js";
import {
  RANGE_TO_MS,
  downsampleArray,
  serializeMetricSample,
  fetchVmMonitoringBackfill,
} from "../integrations/opennebula/monitoring.service.js";
import { recordVmStatusEvent } from "../services/vm-status-event.service.js";
import {
  getInfrastructureCapacity,
  computeDynamicQuotaLimits,
} from "../integrations/opennebula/inventory.service.js";

const router = Router();

const USER_PUBLIC_SELECT = {
  id: true,
  username: true,
  email: true,
  role: true,
  accountStatus: true,
  emailVerifiedAt: true,
  opennebulaUserId: true,
  opennebulaUsername: true,
  quotaMaxVms: true,
  quotaMaxMemoryMb: true,
  quotaMaxCpu: true,
  quotaMaxDiskGb: true,
  rejectionReason: true,
  createdAt: true,
  activatedAt: true,
};

const VALID_ACCOUNT_STATUSES = new Set([
  "PENDING_EMAIL_VERIFICATION",
  "PENDING_ADMIN_ACTIVATION",
  "PROVISIONING_OPENNEBULA_IDENTITY",
  "ACTIVE",
  "REJECTED",
  "SUSPENDED",
]);

const VALID_VM_STATUSES = new Set([
  "ACTIVE",
  "UNDEPLOYED",
  "POWEROFF",
  "SUSPENDED",
  "TERMINATED",
  "ERROR",
]);

const quotaUpdateSchema = z.object({
  quotaMaxVms: z.coerce.number().int().min(1),
  quotaMaxMemoryMb: z.coerce.number().int().min(256),
  quotaMaxCpu: z.coerce.number().min(0.5),
  quotaMaxDiskGb: z.coerce.number().int().min(1),
});

router.get("/admin/quota-limits", requireAdmin, async (req, res) => {
  try {
    const infra = await getInfrastructureCapacity();
    return res.json(computeDynamicQuotaLimits(infra));
  } catch (err) {
    return res.status(502).json({
      error: `Failed to compute dynamic quota limits: ${err.message}`,
    });
  }
});
function parseBoundedInt(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

router.get("/admin/users", requireAdmin, async (req, res) => {
  const status = req.query.status ? String(req.query.status) : undefined;
  if (status && !VALID_ACCOUNT_STATUSES.has(status)) {
    return res.status(400).json({ error: "Invalid account status filter." });
  }
  const where = status ? { accountStatus: status } : {};

  const users = await prisma.user.findMany({
    where,
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      username: true,
      email: true,
      role: true,
      accountStatus: true,
      emailVerifiedAt: true,
      opennebulaUserId: true,
      opennebulaUsername: true,
      quotaMaxVms: true,
      quotaMaxMemoryMb: true,
      quotaMaxCpu: true,
      quotaMaxDiskGb: true,
      rejectionReason: true,
      createdAt: true,
      activatedAt: true,
      _count: {
        select: {
          virtualMachines: { where: { status: { not: "TERMINATED" } } },
        },
      },
    },
  });

  return res.json({ users });
});

router.post("/admin/users/:id/activate", requireAdmin, async (req, res) => {
  const targetUser = await prisma.user.findUnique({
    where: { id: req.params.id },
    select: USER_PUBLIC_SELECT,
  });
  if (!targetUser) {
    return res.status(404).json({ error: "User not found." });
  }

  if (targetUser.accountStatus === "PENDING_EMAIL_VERIFICATION") {
    return res.status(400).json({
      error: "Cannot activate an account whose email is not verified yet.",
    });
  }

  if (
    targetUser.accountStatus === "ACTIVE" &&
    targetUser.opennebulaUserId !== null
  ) {
    return res.json({ message: "User is already active.", user: targetUser });
  }

  const claimed = await prisma.user.updateMany({
    where: {
      id: targetUser.id,
      accountStatus: {
        in: ["PENDING_ADMIN_ACTIVATION", "REJECTED", "SUSPENDED"],
      },
    },
    data: { accountStatus: "PROVISIONING_OPENNEBULA_IDENTITY" },
  });

  if (claimed.count === 0) {
    return res.status(409).json({
      error: "Account activation is already in progress.",
    });
  }

  try {
    const mapped = await provisionOpenNebulaUser(
      targetUser.username,
      targetUser.opennebulaUserId,
      targetUser.opennebulaUsername,
    );

    await prisma.user.update({
      where: { id: targetUser.id },
      data: {
        opennebulaUserId: mapped.opennebulaUserId,
        opennebulaUsername: mapped.opennebulaUsername,
      },
    });

    await applyUserQuota(mapped.opennebulaUserId, {
      maxVms: targetUser.quotaMaxVms,
      maxMemoryMb: targetUser.quotaMaxMemoryMb,
      maxCpu: targetUser.quotaMaxCpu,
      maxDiskGb: targetUser.quotaMaxDiskGb,
    });

    const updated = await prisma.user.update({
      where: { id: targetUser.id },
      data: {
        accountStatus: "ACTIVE",
        activatedAt: new Date(),
        rejectionReason: null,
      },
      select: USER_PUBLIC_SELECT,
    });

    await recordAudit({
      actorUserId: req.currentUser.id,
      targetType: "User",
      targetId: targetUser.id,
      action: "ADMIN_ACTIVATED_USER",
      metadata: mapped,
    });

    return res.json({
      message: `Activated ${updated.username} and mapped OpenNebula identity '${mapped.opennebulaUsername}' (ID ${mapped.opennebulaUserId}).`,
      user: updated,
    });
  } catch (err) {
    await prisma.user.update({
      where: { id: targetUser.id },
      data: { accountStatus: targetUser.accountStatus },
    });

    return res.status(502).json({
      error: `OpenNebula identity provisioning failed: ${err.message}. You can safely retry activation.`,
    });
  }
});

router.put("/admin/users/:id/quota", requireAdmin, async (req, res) => {
  const parsed = quotaUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0].message });
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: req.params.id },
  });
  if (!targetUser) {
    return res.status(404).json({ error: "User not found." });
  }

  const { quotaMaxVms, quotaMaxMemoryMb, quotaMaxCpu, quotaMaxDiskGb } =
    parsed.data;

  try {
    const infra = await getInfrastructureCapacity();
    const { limits } = computeDynamicQuotaLimits(infra);

    const violations = [];
    if (quotaMaxVms > limits.maxVms) {
      violations.push(`Max VMs cannot exceed ${limits.maxVms}`);
    }
    if (quotaMaxMemoryMb > limits.maxMemoryMb) {
      violations.push(`Max Memory cannot exceed ${limits.maxMemoryMb} MB`);
    }
    if (quotaMaxCpu > limits.maxCpu) {
      violations.push(`Max CPU cannot exceed ${limits.maxCpu} units`);
    }
    if (quotaMaxDiskGb > limits.maxDiskGb) {
      violations.push(`Max Storage cannot exceed ${limits.maxDiskGb} GB`);
    }

    if (violations.length > 0) {
      return res.status(400).json({
        code: "QUOTA_EXCEEDS_HOST_POLICY",
        error: `Requested quota exceeds current host limits: ${violations.join("; ")}.`,
        limits,
      });
    }

    if (
      targetUser.opennebulaUserId !== null &&
      targetUser.opennebulaUserId !== 0
    ) {
      await applyUserQuota(targetUser.opennebulaUserId, {
        maxVms: quotaMaxVms,
        maxMemoryMb: quotaMaxMemoryMb,
        maxCpu: quotaMaxCpu,
        maxDiskGb: quotaMaxDiskGb,
      });
    }

    const updated = await prisma.user.update({
      where: { id: targetUser.id },
      data: {
        quotaMaxVms,
        quotaMaxMemoryMb,
        quotaMaxCpu,
        quotaMaxDiskGb,
      },
      select: USER_PUBLIC_SELECT,
    });

    await recordAudit({
      actorUserId: req.currentUser.id,
      targetType: "User",
      targetId: targetUser.id,
      action: "ADMIN_UPDATED_USER_QUOTA",
      metadata: { quotaMaxVms, quotaMaxMemoryMb, quotaMaxCpu, quotaMaxDiskGb },
    });

    return res.json({
      message: `Updated quota for @${updated.username} and synchronized with OpenNebula.`,
      user: updated,
    });
  } catch (err) {
    return res.status(502).json({
      error: `Failed to sync quota with OpenNebula: ${err.message}`,
    });
  }
});

router.post("/admin/users/:id/reject", requireAdmin, async (req, res) => {
  const targetUser = await prisma.user.findUnique({
    where: { id: req.params.id },
  });
  if (!targetUser) {
    return res.status(404).json({ error: "User not found." });
  }
  if (targetUser.role === "ADMIN") {
    return res
      .status(400)
      .json({ error: "Cannot reject an administrator account." });
  }

  const reason =
    String(req.body?.reason || "").trim() ||
    "Registration declined by administrator.";
  const updated = await prisma.user.update({
    where: { id: targetUser.id },
    data: {
      accountStatus: "REJECTED",
      rejectionReason: reason,
    },
    select: USER_PUBLIC_SELECT,
  });

  await recordAudit({
    actorUserId: req.currentUser.id,
    targetType: "User",
    targetId: targetUser.id,
    action: "ADMIN_REJECTED_USER",
    metadata: { reason },
  });

  return res.json({ message: "User registration rejected.", user: updated });
});

router.post("/admin/users/:id/suspend", requireAdmin, async (req, res) => {
  const targetUser = await prisma.user.findUnique({
    where: { id: req.params.id },
  });
  if (!targetUser) {
    return res.status(404).json({ error: "User not found." });
  }
  if (targetUser.role === "ADMIN") {
    return res
      .status(400)
      .json({ error: "Cannot suspend an administrator account." });
  }

  const updated = await prisma.user.update({
    where: { id: targetUser.id },
    data: { accountStatus: "SUSPENDED" },
    select: USER_PUBLIC_SELECT,
  });

  await recordAudit({
    actorUserId: req.currentUser.id,
    targetType: "User",
    targetId: targetUser.id,
    action: "ADMIN_SUSPENDED_USER",
  });

  return res.json({ message: "User suspended.", user: updated });
});

router.get("/admin/resources", requireAdmin, async (req, res) => {
  try {
    const capacity = await getInfrastructureCapacity();
    return res.json(capacity);
  } catch (err) {
    return res.status(502).json({
      error: `Failed to query OpenNebula infrastructure: ${err.message}`,
    });
  }
});

router.get("/admin/provisioning-operations", requireAdmin, async (req, res) => {
  const [operations, lifecycleOperations] = await Promise.all([
    prisma.provisioningOperation.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      select: {
        id: true,
        userId: true,
        requestMode: true,
        requestedName: true,
        operatingSystemId: true,
        vmOfferingId: true,
        vcpu: true,
        cpuCapacity: true,
        memoryMb: true,
        rootDiskGb: true,
        opennebulaTemplateId: true,
        opennebulaVmId: true,
        status: true,
        failureCode: true,
        failureMessage: true,
        createdAt: true,
        updatedAt: true,
        completedAt: true,
        user: {
          select: { username: true, email: true, opennebulaUsername: true },
        },
        operatingSystem: { select: { name: true } },
        vmOffering: { select: { name: true } },
      },
    }),
    prisma.vmLifecycleOperation.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        user: { select: { username: true } },
        virtualMachine: { select: { name: true, opennebulaVmId: true } },
      },
    }),
  ]);

  return res.json({ operations, lifecycleOperations });
});

function serializeHostSample(s) {
  const totalCpu = s.totalCpuUnits || 1;
  const totalMem = s.totalMemoryMb || 1;
  return {
    sampledAt: s.sampledAt.toISOString(),
    opennebulaHostId: s.opennebulaHostId,
    hostName: s.hostName,
    runningVms: s.runningVms,
    totalCpuUnits: s.totalCpuUnits,
    allocatedCpuUnits: s.allocatedCpuUnits,
    usedCpuUnits: s.usedCpuUnits,
    allocatedCpuPct: Number(
      ((s.allocatedCpuUnits / totalCpu) * 100).toFixed(1),
    ),
    usedCpuPct: Number(((s.usedCpuUnits / totalCpu) * 100).toFixed(1)),
    totalMemoryMb: s.totalMemoryMb,
    allocatedMemoryMb: s.allocatedMemoryMb,
    usedMemoryMb: s.usedMemoryMb,
    allocatedMemoryPct: Number(
      ((s.allocatedMemoryMb / totalMem) * 100).toFixed(1),
    ),
    usedMemoryPct: Number(((s.usedMemoryMb / totalMem) * 100).toFixed(1)),
  };
}

router.get("/admin/monitoring/system", requireAdmin, async (req, res) => {
  const rawRange = String(req.query.range || "1h").toLowerCase();
  const range = Object.prototype.hasOwnProperty.call(RANGE_TO_MS, rawRange)
    ? rawRange
    : "1h";

  try {
    const infra = await getInfrastructureCapacity();

    // Ensure at least the current live host sample exists in history
    if (infra.hosts.length > 0) {
      await prisma.hostMetricSample.createMany({
        data: infra.hosts.map((h) => ({
          opennebulaHostId: h.id,
          hostName: h.name,
          stateCode: h.stateCode,
          runningVms: h.runningVms,
          totalMemoryMb: h.totalMemoryMb,
          allocatedMemoryMb: h.allocatedMemoryMb,
          usedMemoryMb: h.usedMemoryMb,
          totalCpuUnits: h.totalCpuUnits,
          allocatedCpuUnits: h.allocatedCpuUnits,
          usedCpuUnits: h.usedCpuUnits,
          sampledAt: h.sampledAt,
        })),
        skipDuplicates: true,
      });
    }

    const windowMs = RANGE_TO_MS[range];
    const hostWhere = windowMs
      ? { sampledAt: { gte: new Date(Date.now() - windowMs) } }
      : {};

    const [
      rawHostSamples,
      vmStatusGroups,
      activeUsersCount,
      latestActiveSamples,
    ] = await Promise.all([
      prisma.hostMetricSample.findMany({
        where: hostWhere,
        orderBy: { sampledAt: "asc" },
      }),
      prisma.virtualMachine.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      prisma.user.count({
        where: { accountStatus: "ACTIVE", role: "USER" },
      }),
      prisma.vmMetricSample.findMany({
        where: { virtualMachine: { status: "ACTIVE" } },
        orderBy: { sampledAt: "desc" },
        distinct: ["virtualMachineId"],
        include: {
          virtualMachine: {
            select: {
              id: true,
              name: true,
              opennebulaVmId: true,
              vcpu: true,
              memoryMb: true,
              rootDiskGb: true,
              ipAddress: true,
              user: { select: { id: true, username: true, email: true } },
              operatingSystem: { select: { name: true } },
            },
          },
        },
      }),
    ]);

    const hostSeries = downsampleArray(rawHostSamples, 240).map(
      serializeHostSample,
    );

    const fleetCounts = {
      ACTIVE: 0,
      STOPPED: 0,
      ERROR: 0,
      TERMINATED: 0,
      TOTAL_NON_TERMINATED: 0,
    };
    for (const row of vmStatusGroups) {
      const count = row._count._all;
      if (row.status === "ACTIVE") {
        fleetCounts.ACTIVE += count;
        fleetCounts.TOTAL_NON_TERMINATED += count;
      } else if (["UNDEPLOYED", "POWEROFF", "SUSPENDED"].includes(row.status)) {
        fleetCounts.STOPPED += count;
        fleetCounts.TOTAL_NON_TERMINATED += count;
      } else if (row.status === "ERROR") {
        fleetCounts.ERROR += count;
        fleetCounts.TOTAL_NON_TERMINATED += count;
      } else if (row.status === "TERMINATED") {
        fleetCounts.TERMINATED += count;
      }
    }

    let totalNetRxKbps = 0;
    let totalNetTxKbps = 0;
    let totalDiskRdKbps = 0;
    let totalDiskWrKbps = 0;

    const activeVmConsumers = latestActiveSamples.map((sample) => {
      const vm = sample.virtualMachine;
      const metrics = serializeMetricSample(sample, vm.vcpu);
      totalNetRxKbps += metrics.netRxKbps;
      totalNetTxKbps += metrics.netTxKbps;
      totalDiskRdKbps += metrics.diskRdKbps;
      totalDiskWrKbps += metrics.diskWrKbps;

      return {
        vmId: vm.id,
        opennebulaVmId: vm.opennebulaVmId,
        vmName: vm.name,
        owner: vm.user,
        operatingSystem: vm.operatingSystem?.name || "Linux",
        vcpu: vm.vcpu,
        memoryMb: vm.memoryMb,
        rootDiskGb: vm.rootDiskGb,
        ipAddress: vm.ipAddress,
        metrics,
      };
    });

    activeVmConsumers.sort(
      (a, b) =>
        b.metrics.cpuNormalizedPct - a.metrics.cpuNormalizedPct ||
        b.metrics.memoryUsedPct - a.metrics.memoryUsedPct,
    );

    return res.json({
      range,
      hosts: infra.hosts,
      datastores: infra.datastores,
      summary: infra.summary,
      hostSeries,
      fleet: {
        ...fleetCounts,
        activeUsersCount,
        totalNetRxKbps: Number(totalNetRxKbps.toFixed(2)),
        totalNetTxKbps: Number(totalNetTxKbps.toFixed(2)),
        totalDiskRdKbps: Number(totalDiskRdKbps.toFixed(2)),
        totalDiskWrKbps: Number(totalDiskWrKbps.toFixed(2)),
      },
      topConsumers: activeVmConsumers.slice(0, 10),
    });
  } catch (err) {
    return res.status(502).json({
      error: `Failed to fetch system monitoring metrics: ${err.message}`,
    });
  }
});

router.get("/admin/vms", requireAdmin, async (req, res) => {
  const userId = req.query.userId ? String(req.query.userId) : undefined;
  const statusFilter = req.query.status
    ? String(req.query.status).toUpperCase()
    : undefined;
  const includeTerminated =
    req.query.includeTerminated === "true" || statusFilter === "TERMINATED";

  const where = {
    ...(userId ? { userId } : {}),
  };

  if (statusFilter === "STOPPED") {
    where.status = { in: ["UNDEPLOYED", "POWEROFF", "SUSPENDED"] };
  } else if (statusFilter) {
    if (!VALID_VM_STATUSES.has(statusFilter)) {
      return res.status(400).json({ error: "Invalid VM status filter." });
    }
    where.status = statusFilter;
  } else if (!includeTerminated) {
    where.status = { not: "TERMINATED" };
  }

  const vms = await prisma.virtualMachine.findMany({
    where,
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      opennebulaVmId: true,
      name: true,
      vcpu: true,
      cpuCapacity: true,
      memoryMb: true,
      rootDiskGb: true,
      ipAddress: true,
      status: true,
      lcmState: true,
      terminatedAt: true,
      lastSyncedAt: true,
      createdAt: true,
      user: {
        select: {
          id: true,
          username: true,
          email: true,
          opennebulaUsername: true,
        },
      },
      operatingSystem: {
        select: { id: true, name: true, defaultSshUser: true },
      },
      vmOffering: { select: { id: true, name: true } },
      lifecycleOperations: {
        where: { status: { in: ["PENDING", "SUBMITTING", "IN_PROGRESS"] } },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
      metricSamples: {
        orderBy: { sampledAt: "desc" },
        take: 1,
      },
    },
  });

  const formatted = vms.map(
    ({ lifecycleOperations, metricSamples, ...vm }) => ({
      ...vm,
      activeOperation: lifecycleOperations[0] || null,
      latestMetrics: metricSamples[0]
        ? serializeMetricSample(metricSamples[0], vm.vcpu)
        : null,
    }),
  );

  return res.json({ virtualMachines: formatted });
});

router.get("/admin/vms/:id/monitoring", requireAdmin, async (req, res) => {
  const vm = await prisma.virtualMachine.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      opennebulaVmId: true,
      name: true,
      status: true,
      lcmState: true,
      vcpu: true,
      cpuCapacity: true,
      memoryMb: true,
      rootDiskGb: true,
      terminatedAt: true,
      lastSyncedAt: true,
      user: { select: { opennebulaUsername: true } },
    },
  });

  if (!vm) {
    return res.status(404).json({ error: "Virtual machine not found." });
  }

  const rawRange = String(req.query.range || "1h").toLowerCase();
  const range = Object.prototype.hasOwnProperty.call(RANGE_TO_MS, rawRange)
    ? rawRange
    : "1h";

  const latestExisting = await prisma.vmMetricSample.findFirst({
    where: { virtualMachineId: vm.id },
    orderBy: { sampledAt: "desc" },
    select: { sampledAt: true },
  });

  const isStaleOrEmpty =
    !latestExisting || Date.now() - latestExisting.sampledAt.getTime() > 60_000;

  if (isStaleOrEmpty && vm.status === "ACTIVE") {
    try {
      const actor = vm.user?.opennebulaUsername || env.oneServerUser;
      const backfill = await fetchVmMonitoringBackfill(
        actor,
        vm.opennebulaVmId,
        vm.memoryMb,
      );
      if (backfill.length > 0) {
        await prisma.vmMetricSample.createMany({
          data: backfill.map((s) => ({
            virtualMachineId: vm.id,
            opennebulaVmId: vm.opennebulaVmId,
            sampledAt: s.sampledAt,
            cpuPercent: s.cpuPercent,
            memoryUsedMb: s.memoryUsedMb,
            memoryAllocatedMb: vm.memoryMb || s.memoryAllocatedMb,
            netRxBytes: s.netRxBytes,
            netTxBytes: s.netTxBytes,
            netRxBps: s.netRxBps,
            netTxBps: s.netTxBps,
            diskRdBytes: s.diskRdBytes,
            diskWrBytes: s.diskWrBytes,
            diskRdBps: s.diskRdBps,
            diskWrBps: s.diskWrBps,
            diskRdIops: s.diskRdIops,
            diskWrIops: s.diskWrIops,
            rootDiskUsedMb: s.rootDiskUsedMb,
          })),
          skipDuplicates: true,
        });
      }
    } catch (err) {
      console.warn(
        `Admin monitoring backfill skipped for VM #${vm.opennebulaVmId}:`,
        err.message,
      );
    }
  }

  const windowMs = RANGE_TO_MS[range];
  const where = {
    virtualMachineId: vm.id,
    ...(windowMs
      ? { sampledAt: { gte: new Date(Date.now() - windowMs) } }
      : {}),
  };

  const [rawSamples, latestRow] = await Promise.all([
    prisma.vmMetricSample.findMany({
      where,
      orderBy: { sampledAt: "asc" },
    }),
    prisma.vmMetricSample.findFirst({
      where: { virtualMachineId: vm.id },
      orderBy: { sampledAt: "desc" },
    }),
  ]);

  const series = downsampleArray(rawSamples, 240).map((s) =>
    serializeMetricSample(s, vm.vcpu),
  );
  const latest = latestRow ? serializeMetricSample(latestRow, vm.vcpu) : null;

  return res.json({
    vm,
    range,
    totalSamples: rawSamples.length,
    guestAgentAvailable: false,
    latest,
    series,
  });
});

router.get("/admin/vms/:id/status-history", requireAdmin, async (req, res) => {
  const vm = await prisma.virtualMachine.findUnique({
    where: { id: req.params.id },
    select: {
      id: true,
      opennebulaVmId: true,
      name: true,
      status: true,
      lcmState: true,
      ipAddress: true,
      createdAt: true,
      terminatedAt: true,
    },
  });

  if (!vm) {
    return res.status(404).json({ error: "Virtual machine not found." });
  }

  const limit = parseBoundedInt(req.query.limit, 25, 1, 100);
  const offset = parseBoundedInt(req.query.offset, 0, 0, 100_000);
  const filter = String(req.query.filter || "ALL").toUpperCase();

  const where = { virtualMachineId: vm.id };
  if (filter === "LIFECYCLE") {
    where.eventType = {
      in: ["PROVISIONED", "ACTION_REQUESTED", "ACTION_COMPLETED", "TERMINATED"],
    };
  } else if (filter === "SYNC") {
    where.source = "OPENNEBULA_SYNC";
  } else if (filter === "ERRORS") {
    where.OR = [
      { eventType: "ACTION_FAILED" },
      { newStatus: "ERROR" },
      { failureCode: { not: null } },
    ];
  }

  const [events, total] = await Promise.all([
    prisma.vmStatusEvent.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    }),
    prisma.vmStatusEvent.count({ where }),
  ]);

  return res.json({
    events,
    total,
    hasMore: offset + events.length < total,
  });
});

const adminEmergencyActionSchema = z.object({
  action: z.enum(["STOP", "FORCE_STOP", "TERMINATE"]),
});

router.post("/admin/vms/:id/actions", requireAdmin, async (req, res) => {
  const parsed = adminEmergencyActionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0].message });
  }

  const vm = await prisma.virtualMachine.findUnique({
    where: { id: req.params.id },
    include: { user: { select: { id: true, username: true } } },
  });

  if (!vm) {
    return res.status(404).json({ error: "Virtual machine not found." });
  }

  if (vm.status === "TERMINATED") {
    return res
      .status(400)
      .json({ error: "Terminated virtual machines cannot be modified." });
  }

  const existingOp = await prisma.vmLifecycleOperation.findFirst({
    where: {
      virtualMachineId: vm.id,
      status: { in: ["PENDING", "SUBMITTING", "IN_PROGRESS"] },
    },
  });

  if (existingOp) {
    return res.status(409).json({
      error: `Another lifecycle operation (${existingOp.action}) is already in progress for this VM.`,
    });
  }

  const { action } = parsed.data;
  if (["STOP", "FORCE_STOP"].includes(action) && vm.status !== "ACTIVE") {
    return res.status(400).json({
      error: `Cannot perform ${action} while VM is ${vm.status}.`,
    });
  }

  const operation = await prisma.vmLifecycleOperation.create({
    data: {
      userId: vm.userId,
      virtualMachineId: vm.id,
      opennebulaVmId: vm.opennebulaVmId,
      action,
      status: "PENDING",
    },
  });

  await recordVmStatusEvent({
    virtualMachineId: vm.id,
    opennebulaVmId: vm.opennebulaVmId,
    eventType: "ACTION_REQUESTED",
    source: "PORTAL",
    action,
    previousStatus: vm.status,
    newStatus: vm.status,
    lcmState: vm.lcmState,
    ipAddress: vm.ipAddress,
    message: `Administrator @${req.currentUser.username} initiated ${action.replace("_", " ").toLowerCase()} on "${vm.name}".`,
  });

  await recordAudit({
    actorUserId: req.currentUser.id,
    targetType: "VirtualMachine",
    targetId: String(vm.opennebulaVmId),
    action: `ADMIN_VM_${action}_REQUESTED`,
    metadata: {
      operationId: operation.id,
      vmName: vm.name,
      ownerUsername: vm.user?.username,
    },
  });

  return res.status(202).json({ operation });
});

export default router;
