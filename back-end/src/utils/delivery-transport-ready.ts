import { MachineProductionStatus, MachineTaskStatus } from '../generated/prisma/enums.js'
import { prisma } from '../lib/prisma.js'

/**
 * `transportReadyAt` = início de «Aguardando transporte»: pallet preparado
 * E máquina de destino em ABASTECER (só então o transporte pode acatar).
 */
export function transportReadyAtForPrepared(
  machineProductionStatus: MachineProductionStatus,
  now: Date,
): Date | null {
  return machineProductionStatus === MachineProductionStatus.ABASTECER ? now : null
}

/**
 * Máquina mudou de status: libera (ABASTECER) ou volta a bloquear (TRABALHANDO)
 * as entregas preparadas ainda não acatadas pelo transporte.
 */
export async function syncDeliveryTransportReadyForMachine(
  machineId: string,
  productionStatus: MachineProductionStatus,
  now: Date = new Date(),
): Promise<void> {
  const openPrepared = {
    machineId,
    status: MachineTaskStatus.CREATED,
    preparedAt: { not: null },
    assignedOperatorId: null,
  }
  if (productionStatus === MachineProductionStatus.ABASTECER) {
    await prisma.deliveryTask.updateMany({
      where: { ...openPrepared, transportReadyAt: null },
      data: { transportReadyAt: now },
    })
    return
  }
  await prisma.deliveryTask.updateMany({
    where: { ...openPrepared, transportReadyAt: { not: null } },
    data: { transportReadyAt: null },
  })
}
