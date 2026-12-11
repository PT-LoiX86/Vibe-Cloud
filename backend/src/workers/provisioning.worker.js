import { prisma } from "../config/prisma.js";
import {
  instantiateVmForUser,
  inspectVmState,
  resizeVmDisk,
  performVmAction,
  listAllVmsFromPool,
} from "../integrations/opennebula/provisioning.service.js";
import { fetchActiveVmMetrics } from "../integrations/opennebula/monitoring.service.js";
import { recordAudit } from "../services/audit.service.js";
import { recordVmStatusEvent } from "../services/vm-status-event.service.js";
import { getInfrastructureCapacity } from "../integrations/opennebula/inventory.service.js";

const PROVISION_TIMEOUT_MS = 5 * 60 * 1000;
const LIFECYCLE_TIMEOUT_MS = 3 * 60 * 1000;
const RECONCILE_INTERVAL_MS = 15 * 1000;
const METRICS_SAMPLE_INTERVAL_MS = 30 * 1000;

const resizeTriggeredOps = new Set();
let isTickRunning = false;
let lastReconcileAt = 0;
let lastMetricsSampleAt = 0;

function formatFullFailureMessage(err) {
  const parts = [err.message];
  if (err.rawDetails) {
    parts.push("--- Technical Details ---");
    parts.push(err.rawDetails);
  }
  if (err.stack) {
    parts.push("--- Stack Trace ---");
    parts.push(err.stack);
  }
  return parts.join("\n");
}

async function processProvisioningOperation(op) {
  if (op.status === "PENDING") {
    const claimed = await prisma.provisioningOperation.updateMany({
      where: { id: op.id, status: "PENDING" },
      data: { status: "SUBMITTING" },
    });
    if (claimed.count === 0) return;

    try {
      const opennebulaVmId = await instantiateVmForUser({
        opennebulaUsername: op.user.opennebulaUsername,
        templateId: op.opennebulaTemplateId,
        vmName: op.requestedName,
        vcpu: op.vcpu,
        cpuCapacity: op.cpuCapacity,
        memoryMb: op.memoryMb,
        sshPublicKey: op.sshPublicKey,
        portalPublicKey: op.portalPublicKey,
      });

      await prisma.provisioningOperation.update({
        where: { id: op.id },
        data: {
          opennebulaVmId,
          status: "PROVISIONING",
        },
      });
    } catch (err) {
      const fullFailureMessage = formatFullFailureMessage(err);
      await prisma.provisioningOperation.update({
        where: { id: op.id },
        data: {
          opennebulaVmId: err.allocatedVmId ?? null,
          status: "FAILED",
          failureCode: err.oneErrorCode
            ? `ONE_${err.oneErrorCode}`
            : "INSTANTIATION_FAILED",
          failureMessage: fullFailureMessage,
          completedAt: new Date(),
        },
      });

      await recordAudit({
        actorUserId: op.userId,
        targetType: "ProvisioningOperation",
        targetId: op.id,
        action: "VM_PROVISIONING_FAILED",
        metadata: { error: err.message, failureCode: err.oneErrorCode ?? null },
      });
    }
    return;
  }

  if (op.status === "PROVISIONING" && op.opennebulaVmId !== null) {
    try {
      const status = await inspectVmState(
        op.user.opennebulaUsername,
        op.opennebulaVmId,
      );

      if (status.outcome === "READY") {
        const targetDiskMb = Math.round(Number(op.rootDiskGb) * 1024);
        const baseDiskMb = Number(op.operatingSystem.baseDiskMb || 512);
        const needsResize =
          targetDiskMb > baseDiskMb &&
          status.currentDisk0Mb > 0 &&
          status.currentDisk0Mb < targetDiskMb;

        if (needsResize && !resizeTriggeredOps.has(op.id)) {
          try {
            resizeTriggeredOps.add(op.id);
            await resizeVmDisk(
              op.user.opennebulaUsername,
              op.opennebulaVmId,
              0,
              targetDiskMb,
            );
            return;
          } catch (resizeErr) {
            resizeTriggeredOps.delete(op.id);
            const fullFailureMessage = formatFullFailureMessage(resizeErr);
            await prisma.provisioningOperation.update({
              where: { id: op.id },
              data: {
                status: "FAILED",
                failureCode: resizeErr.oneErrorCode
                  ? `ONE_${resizeErr.oneErrorCode}`
                  : "DISK_RESIZE_FAILED",
                failureMessage: fullFailureMessage,
                completedAt: new Date(),
              },
            });

            await recordAudit({
              actorUserId: op.userId,
              targetType: "ProvisioningOperation",
              targetId: op.id,
              action: "VM_PROVISIONING_FAILED",
              metadata: {
                opennebulaVmId: op.opennebulaVmId,
                error: resizeErr.message,
              },
            });
            return;
          }
        }

        resizeTriggeredOps.delete(op.id);

        // Promote VM to virtual_machines and wipe the completed provisioning status row
        const [vmRecord] = await prisma.$transaction([
          prisma.virtualMachine.upsert({
            where: { opennebulaVmId: op.opennebulaVmId },
            update: {
              ipAddress: status.ipAddress,
              status: "ACTIVE",
              lcmState: status.lcmLabel || "RUNNING",
              lastSyncedAt: new Date(),
            },
            create: {
              userId: op.userId,
              opennebulaVmId: op.opennebulaVmId,
              name: op.requestedName,
              operatingSystemId: op.operatingSystemId,
              vmOfferingId: op.vmOfferingId,
              vcpu: op.vcpu,
              cpuCapacity: op.cpuCapacity,
              memoryMb: op.memoryMb,
              rootDiskGb: op.rootDiskGb,
              ipAddress: status.ipAddress,
              status: "ACTIVE",
              lcmState: status.lcmLabel || "RUNNING",
              portalPublicKey: op.portalPublicKey,
              encryptedPrivateKey: op.encryptedPrivateKey,
              keyIv: op.keyIv,
              keyAuthTag: op.keyAuthTag,
              keyFingerprint: op.keyFingerprint,
              lastSyncedAt: new Date(),
            },
          }),
          prisma.provisioningOperation.deleteMany({
            where: { id: op.id },
          }),
        ]);

        await recordVmStatusEvent({
          virtualMachineId: vmRecord.id,
          opennebulaVmId: op.opennebulaVmId,
          eventType: "PROVISIONED",
          source: "PORTAL",
          previousStatus: null,
          newStatus: "ACTIVE",
          lcmState: status.lcmLabel || "RUNNING",
          ipAddress: status.ipAddress,
          message: `VM "${op.requestedName}" provisioned (${op.vcpu} vCPU, ${op.memoryMb} MB RAM, ${op.rootDiskGb} GB disk) and reached RUNNING state.`,
        });

        await recordAudit({
          actorUserId: op.userId,
          targetType: "VirtualMachine",
          targetId: String(op.opennebulaVmId),
          action: "VM_READY",
          metadata: {
            operationId: op.id,
            vmName: op.requestedName,
            ipAddress: status.ipAddress,
          },
        });
        return;
      }

      if (status.outcome === "FAILED") {
        resizeTriggeredOps.delete(op.id);
        await prisma.provisioningOperation.update({
          where: { id: op.id },
          data: {
            status: "FAILED",
            failureCode: status.failureCode || "DEPLOYMENT_FAILED",
            failureMessage:
              status.failureMessage ||
              "OpenNebula reported a VM deployment failure.",
            completedAt: new Date(),
          },
        });
        return;
      }

      if (Date.now() - op.createdAt.getTime() > PROVISION_TIMEOUT_MS) {
        resizeTriggeredOps.delete(op.id);
        await prisma.provisioningOperation.update({
          where: { id: op.id },
          data: {
            status: "FAILED",
            failureCode: "PROVISIONING_TIMEOUT",
            failureMessage: status.schedMessage
              ? `Timed out waiting for VM boot: ${status.schedMessage}`
              : "Timed out waiting for OpenNebula to finish booting the VM.",
            completedAt: new Date(),
          },
        });
      }
    } catch (err) {
      console.error(`Worker polling error for op ${op.id}:`, err.message);
    }
  }
}

async function processLifecycleOperation(op) {
  const previousStatus = op.virtualMachine?.status || null;

  if (op.status === "PENDING") {
    const claimed = await prisma.vmLifecycleOperation.updateMany({
      where: { id: op.id, status: "PENDING" },
      data: { status: "SUBMITTING" },
    });
    if (claimed.count === 0) return;

    try {
      await performVmAction(
        op.user.opennebulaUsername,
        op.opennebulaVmId,
        op.action,
      );

      await prisma.vmLifecycleOperation.update({
        where: { id: op.id },
        data: { status: "IN_PROGRESS" },
      });
    } catch (err) {
      const fullFailure = formatFullFailureMessage(err);
      const failureCode = err.oneErrorCode
        ? `ONE_${err.oneErrorCode}`
        : "LIFECYCLE_ACTION_FAILED";

      await prisma.vmLifecycleOperation.update({
        where: { id: op.id },
        data: {
          status: "FAILED",
          failureCode,
          failureMessage: fullFailure,
          completedAt: new Date(),
        },
      });

      await recordVmStatusEvent({
        virtualMachineId: op.virtualMachineId,
        opennebulaVmId: op.opennebulaVmId,
        eventType: "ACTION_FAILED",
        source: "PORTAL",
        action: op.action,
        previousStatus,
        newStatus: previousStatus || "ERROR",
        lcmState: op.virtualMachine?.lcmState || null,
        message: `Failed to submit ${op.action}: ${err.message}`,
        failureCode,
        failureDetails: fullFailure,
      });

      await recordAudit({
        actorUserId: op.userId,
        targetType: "VmLifecycleOperation",
        targetId: op.id,
        action: `VM_${op.action}_FAILED`,
        metadata: { opennebulaVmId: op.opennebulaVmId, error: err.message },
      });
    }
    return;
  }

  if (op.status === "IN_PROGRESS") {
    try {
      const live = await inspectVmState(
        op.user.opennebulaUsername,
        op.opennebulaVmId,
      );

      // 1. TERMINATE: soft-delete VM, wipe private key, wipe ephemeral status rows, keep VmStatusEvent & VmMetricSample
      if (op.action === "TERMINATE") {
        if (live.state === 6 || live.failureCode === "VM_NOT_FOUND") {
          await prisma.$transaction([
            prisma.virtualMachine.update({
              where: { id: op.virtualMachineId },
              data: {
                status: "TERMINATED",
                lcmState: "DONE",
                ipAddress: null,
                terminatedAt: new Date(),
                encryptedPrivateKey: null,
                keyIv: null,
                keyAuthTag: null,
                lastSyncedAt: new Date(),
              },
            }),
            prisma.provisioningOperation.deleteMany({
              where: { opennebulaVmId: op.opennebulaVmId },
            }),
            prisma.vmLifecycleOperation.deleteMany({
              where: { virtualMachineId: op.virtualMachineId },
            }),
          ]);

          await recordVmStatusEvent({
            virtualMachineId: op.virtualMachineId,
            opennebulaVmId: op.opennebulaVmId,
            eventType: "TERMINATED",
            source: "PORTAL",
            action: "TERMINATE",
            previousStatus,
            newStatus: "TERMINATED",
            lcmState: "DONE",
            ipAddress: null,
            message: "VM permanently terminated and resources released.",
          });

          await recordAudit({
            actorUserId: op.userId,
            targetType: "VirtualMachine",
            targetId: String(op.opennebulaVmId),
            action: "VM_TERMINATED",
            metadata: { operationId: op.id },
          });
          return;
        }
      }

      // 2. STOP / FORCE_STOP: completes once OpenNebula reaches UNDEPLOYED (9), POWEROFF (8), or STOPPED (4)
      if (op.action === "STOP" || op.action === "FORCE_STOP") {
        if (live.state === 9 || live.state === 8 || live.state === 4) {
          const nextIp = live.state === 9 ? null : live.ipAddress;
          await prisma.$transaction([
            prisma.vmLifecycleOperation.update({
              where: { id: op.id },
              data: { status: "COMPLETED", completedAt: new Date() },
            }),
            prisma.virtualMachine.update({
              where: { id: op.virtualMachineId },
              data: {
                status: live.dbStatus,
                lcmState: live.stateLabel,
                ipAddress: nextIp,
                lastSyncedAt: new Date(),
              },
            }),
          ]);

          await recordVmStatusEvent({
            virtualMachineId: op.virtualMachineId,
            opennebulaVmId: op.opennebulaVmId,
            eventType: "ACTION_COMPLETED",
            source: "PORTAL",
            action: op.action,
            previousStatus,
            newStatus: live.dbStatus,
            lcmState: live.stateLabel,
            ipAddress: nextIp,
            message:
              op.action === "FORCE_STOP"
                ? "VM force-stopped and compute resources released."
                : "VM stopped gracefully and compute resources released.",
          });

          await recordAudit({
            actorUserId: op.userId,
            targetType: "VirtualMachine",
            targetId: String(op.opennebulaVmId),
            action: `VM_${op.action}_COMPLETED`,
            metadata: { operationId: op.id },
          });
          return;
        }
      }

      // 3. START: completes once VM returns to ACTIVE (3) & RUNNING (3)
      if (op.action === "START") {
        if (live.state === 3 && live.lcmState === 3) {
          await prisma.$transaction([
            prisma.vmLifecycleOperation.update({
              where: { id: op.id },
              data: { status: "COMPLETED", completedAt: new Date() },
            }),
            prisma.virtualMachine.update({
              where: { id: op.virtualMachineId },
              data: {
                status: "ACTIVE",
                lcmState: "RUNNING",
                ipAddress: live.ipAddress,
                lastSyncedAt: new Date(),
              },
            }),
          ]);

          await recordVmStatusEvent({
            virtualMachineId: op.virtualMachineId,
            opennebulaVmId: op.opennebulaVmId,
            eventType: "ACTION_COMPLETED",
            source: "PORTAL",
            action: "START",
            previousStatus,
            newStatus: "ACTIVE",
            lcmState: "RUNNING",
            ipAddress: live.ipAddress,
            message: live.ipAddress
              ? `VM started and is running at ${live.ipAddress}.`
              : "VM started and reached RUNNING state.",
          });

          await recordAudit({
            actorUserId: op.userId,
            targetType: "VirtualMachine",
            targetId: String(op.opennebulaVmId),
            action: "VM_STARTED",
            metadata: { operationId: op.id, ipAddress: live.ipAddress },
          });
          return;
        }
      }

      // 4. REBOOT / FORCE_REBOOT
      if (op.action === "REBOOT" || op.action === "FORCE_REBOOT") {
        const elapsedMs = Date.now() - op.updatedAt.getTime();
        if (elapsedMs >= 3000 && live.state === 3 && live.lcmState === 3) {
          await prisma.$transaction([
            prisma.vmLifecycleOperation.update({
              where: { id: op.id },
              data: { status: "COMPLETED", completedAt: new Date() },
            }),
            prisma.virtualMachine.update({
              where: { id: op.virtualMachineId },
              data: {
                status: "ACTIVE",
                lcmState: "RUNNING",
                ipAddress: live.ipAddress,
                lastSyncedAt: new Date(),
              },
            }),
          ]);

          await recordVmStatusEvent({
            virtualMachineId: op.virtualMachineId,
            opennebulaVmId: op.opennebulaVmId,
            eventType: "ACTION_COMPLETED",
            source: "PORTAL",
            action: op.action,
            previousStatus,
            newStatus: "ACTIVE",
            lcmState: "RUNNING",
            ipAddress: live.ipAddress,
            message:
              op.action === "FORCE_REBOOT"
                ? "VM force-rebooted and returned to RUNNING state."
                : "VM rebooted cleanly and returned to RUNNING state.",
          });

          await recordAudit({
            actorUserId: op.userId,
            targetType: "VirtualMachine",
            targetId: String(op.opennebulaVmId),
            action: `VM_${op.action}_COMPLETED`,
            metadata: { operationId: op.id, ipAddress: live.ipAddress },
          });
          return;
        }
      }

      if (live.outcome === "FAILED" && op.action !== "TERMINATE") {
        const failMsg =
          live.failureMessage || `VM entered error state during ${op.action}.`;
        const nextStatus = live.dbStatus || "ERROR";
        await prisma.$transaction([
          prisma.vmLifecycleOperation.update({
            where: { id: op.id },
            data: {
              status: "FAILED",
              failureCode: live.failureCode || "LIFECYCLE_FAILED",
              failureMessage: failMsg,
              completedAt: new Date(),
            },
          }),
          prisma.virtualMachine.update({
            where: { id: op.virtualMachineId },
            data: {
              status: nextStatus,
              lcmState: live.lcmLabel || live.stateLabel || null,
              lastSyncedAt: new Date(),
            },
          }),
        ]);

        await recordVmStatusEvent({
          virtualMachineId: op.virtualMachineId,
          opennebulaVmId: op.opennebulaVmId,
          eventType: "ACTION_FAILED",
          source: "PORTAL",
          action: op.action,
          previousStatus,
          newStatus: live.dbStatus || "ERROR",
          lcmState: live.lcmLabel || null,
          message: failMsg,
          failureCode: live.failureCode || "LIFECYCLE_FAILED",
          failureDetails: failMsg,
        });
        return;
      }

      if (Date.now() - op.createdAt.getTime() > LIFECYCLE_TIMEOUT_MS) {
        const timeoutMsg = `Timed out waiting for VM #${op.opennebulaVmId} to complete ${op.action}.`;
        await prisma.vmLifecycleOperation.update({
          where: { id: op.id },
          data: {
            status: "FAILED",
            failureCode: "LIFECYCLE_TIMEOUT",
            failureMessage: timeoutMsg,
            completedAt: new Date(),
          },
        });

        await recordVmStatusEvent({
          virtualMachineId: op.virtualMachineId,
          opennebulaVmId: op.opennebulaVmId,
          eventType: "ACTION_FAILED",
          source: "PORTAL",
          action: op.action,
          previousStatus,
          newStatus: previousStatus || "ERROR",
          message: timeoutMsg,
          failureCode: "LIFECYCLE_TIMEOUT",
          failureDetails: timeoutMsg,
        });
      }
    } catch (err) {
      console.error(`Lifecycle polling error for op ${op.id}:`, err.message);
    }
  }
}

async function reconcileExternalVmStates() {
  const dbVms = await prisma.virtualMachine.findMany({
    where: { status: { not: "TERMINATED" } },
    select: {
      id: true,
      opennebulaVmId: true,
      status: true,
      lcmState: true,
      ipAddress: true,
    },
  });
  if (dbVms.length === 0) return;

  const inFlightOps = await prisma.vmLifecycleOperation.findMany({
    where: { status: { in: ["PENDING", "SUBMITTING", "IN_PROGRESS"] } },
    select: { virtualMachineId: true },
  });
  const busyVmIds = new Set(inFlightOps.map((o) => o.virtualMachineId));

  const poolMap = await listAllVmsFromPool();

  for (const vm of dbVms) {
    if (busyVmIds.has(vm.id)) continue;

    const live = poolMap.get(vm.opennebulaVmId);
    if (!live || live.dbStatus === "TERMINATED") {
      await prisma.$transaction([
        prisma.virtualMachine.update({
          where: { id: vm.id },
          data: {
            status: "TERMINATED",
            lcmState: "DONE",
            ipAddress: null,
            terminatedAt: new Date(),
            encryptedPrivateKey: null,
            keyIv: null,
            keyAuthTag: null,
            lastSyncedAt: new Date(),
          },
        }),
        prisma.provisioningOperation.deleteMany({
          where: { opennebulaVmId: vm.opennebulaVmId },
        }),
        prisma.vmLifecycleOperation.deleteMany({
          where: { virtualMachineId: vm.id },
        }),
      ]);

      await recordVmStatusEvent({
        virtualMachineId: vm.id,
        opennebulaVmId: vm.opennebulaVmId,
        eventType: "TERMINATED",
        source: "OPENNEBULA_SYNC",
        previousStatus: vm.status,
        newStatus: "TERMINATED",
        lcmState: "DONE",
        ipAddress: null,
        message: "VM termination detected via OpenNebula state sync.",
      });
      continue;
    }

    const nextLcm = live.state === 3 ? live.lcmLabel : live.stateLabel;
    const nextIp =
      live.dbStatus === "UNDEPLOYED" ? null : live.ipAddress || vm.ipAddress;

    if (
      vm.status !== live.dbStatus ||
      vm.lcmState !== nextLcm ||
      vm.ipAddress !== nextIp
    ) {
      await prisma.virtualMachine.update({
        where: { id: vm.id },
        data: {
          status: live.dbStatus,
          lcmState: nextLcm,
          ipAddress: nextIp,
          lastSyncedAt: new Date(),
        },
      });

      if (vm.status !== live.dbStatus) {
        await recordVmStatusEvent({
          virtualMachineId: vm.id,
          opennebulaVmId: vm.opennebulaVmId,
          eventType: "EXTERNAL_STATE_CHANGE",
          source: "OPENNEBULA_SYNC",
          previousStatus: vm.status,
          newStatus: live.dbStatus,
          lcmState: nextLcm,
          ipAddress: nextIp,
          message: `Runtime state changed from ${vm.status} to ${live.dbStatus} (${nextLcm}) in OpenNebula.`,
          failureCode: live.failureCode || null,
          failureDetails: live.failureMessage || null,
        });
      }
    }
  }
}

async function sampleActiveVmMetrics() {
  const activeVms = await prisma.virtualMachine.findMany({
    where: { status: "ACTIVE" },
    select: {
      id: true,
      opennebulaVmId: true,
      memoryMb: true,
    },
  });
  if (activeVms.length === 0) return;

  const metricsMap = await fetchActiveVmMetrics(activeVms);
  const rows = [];

  for (const vm of activeVms) {
    const sample = metricsMap.get(vm.opennebulaVmId);
    if (!sample) continue;

    rows.push({
      virtualMachineId: vm.id,
      opennebulaVmId: vm.opennebulaVmId,
      sampledAt: sample.sampledAt,
      cpuPercent: sample.cpuPercent,
      memoryUsedMb: sample.memoryUsedMb,
      memoryAllocatedMb: vm.memoryMb || sample.memoryAllocatedMb,
      netRxBytes: sample.netRxBytes,
      netTxBytes: sample.netTxBytes,
      netRxBps: sample.netRxBps,
      netTxBps: sample.netTxBps,
      diskRdBytes: sample.diskRdBytes,
      diskWrBytes: sample.diskWrBytes,
      diskRdBps: sample.diskRdBps,
      diskWrBps: sample.diskWrBps,
      diskRdIops: sample.diskRdIops,
      diskWrIops: sample.diskWrIops,
      rootDiskUsedMb: sample.rootDiskUsedMb,
    });
  }

  if (rows.length > 0) {
    await prisma.vmMetricSample.createMany({
      data: rows,
      skipDuplicates: true,
    });
  }
}

async function sampleHostMetrics() {
  const infra = await getInfrastructureCapacity();
  if (!infra.hosts || infra.hosts.length === 0) return;

  const rows = infra.hosts.map((h) => ({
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
  }));

  await prisma.hostMetricSample.createMany({
    data: rows,
    skipDuplicates: true,
  });
}

export function startProvisioningWorker(intervalMs = 3000) {
  console.log(
    `Provisioning, lifecycle & telemetry worker started (tick=${intervalMs}ms, metrics=${METRICS_SAMPLE_INTERVAL_MS}ms).`,
  );
  setInterval(async () => {
    if (isTickRunning) return;
    isTickRunning = true;
    try {
      await prisma.provisioningOperation.updateMany({
        where: {
          status: "SUBMITTING",
          opennebulaVmId: null,
          updatedAt: { lt: new Date(Date.now() - 30_000) },
        },
        data: { status: "PENDING" },
      });

      await prisma.vmLifecycleOperation.updateMany({
        where: {
          status: "SUBMITTING",
          updatedAt: { lt: new Date(Date.now() - 30_000) },
        },
        data: { status: "PENDING" },
      });

      const activeProvisionOps = await prisma.provisioningOperation.findMany({
        where: { status: { in: ["PENDING", "PROVISIONING"] } },
        orderBy: { createdAt: "asc" },
        take: 10,
        include: {
          user: { select: { opennebulaUsername: true } },
          operatingSystem: { select: { baseDiskMb: true } },
        },
      });

      for (const op of activeProvisionOps) {
        await processProvisioningOperation(op);
      }

      const activeLifecycleOps = await prisma.vmLifecycleOperation.findMany({
        where: { status: { in: ["PENDING", "IN_PROGRESS"] } },
        orderBy: { createdAt: "asc" },
        take: 15,
        include: {
          user: { select: { opennebulaUsername: true } },
          virtualMachine: { select: { status: true, lcmState: true } },
        },
      });

      for (const op of activeLifecycleOps) {
        await processLifecycleOperation(op);
      }

      if (Date.now() - lastReconcileAt >= RECONCILE_INTERVAL_MS) {
        lastReconcileAt = Date.now();
        await reconcileExternalVmStates();
      }

      if (Date.now() - lastMetricsSampleAt >= METRICS_SAMPLE_INTERVAL_MS) {
        lastMetricsSampleAt = Date.now();
        const [vmRes, hostRes] = await Promise.allSettled([
          sampleActiveVmMetrics(),
          sampleHostMetrics(),
        ]);
        if (vmRes.status === "rejected") {
          console.error(
            "VM metrics sampling error:",
            vmRes.reason?.message || vmRes.reason,
          );
        }
        if (hostRes.status === "rejected") {
          console.error(
            "Host metrics sampling error:",
            hostRes.reason?.message || hostRes.reason,
          );
        }
      }
    } catch (err) {
      console.error("Background worker tick failed:", err.message);
    } finally {
      isTickRunning = false;
    }
  }, intervalMs);
}
