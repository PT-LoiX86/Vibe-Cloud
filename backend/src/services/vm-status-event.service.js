import { prisma } from "../config/prisma.js";

export async function recordVmStatusEvent(
  {
    virtualMachineId,
    opennebulaVmId,
    eventType,
    source = "PORTAL",
    action = null,
    previousStatus = null,
    newStatus,
    lcmState = null,
    ipAddress = null,
    message = null,
    failureCode = null,
    failureDetails = null,
  },
  db = prisma,
) {
  try {
    return await db.vmStatusEvent.create({
      data: {
        virtualMachineId,
        opennebulaVmId: Number(opennebulaVmId),
        eventType,
        source,
        action,
        previousStatus,
        newStatus,
        lcmState,
        ipAddress,
        message,
        failureCode,
        failureDetails,
      },
    });
  } catch (err) {
    console.error("Failed to record VmStatusEvent:", err.message);
    return null;
  }
}
