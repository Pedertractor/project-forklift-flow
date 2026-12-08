import { MachineTaskStatus } from '../generated/prisma/enums.js'
import { prisma } from '../lib/prisma.js'
import { deliveryTaskRepository } from '../repositories/delivery-task.repository.js'
import {
  pickupTaskRepository,
  unacceptedUnlinkedPickupWhere,
} from '../repositories/pickup-task.repository.js'
import { operatorMachineSupplyRequestRepository } from '../repositories/operator-machine-supply-request.repository.js'
import type { OperatorMachineSupplyRequestListRow } from '../repositories/operator-machine-supply-request.repository.js'
import { movimentPalletTripSuggestionRepository } from '../repositories/moviment-pallet-trip-suggestion.repository.js'
import { bindLinkedPickupToDelivery } from './trip-suggestion-sync.service.js'
import type { PickupLinkNotifyReason } from '../ws/operator-moviment-pallet-ws.hub.js'

/**
 * Vínculo explícito e único entre `PickupTask` e `OperatorMachineSupplyRequest`
 * (continuum "Entrega + Retirada"). Substitui a antiga flag `triggersReplenishment`
 * (reinferida por heurística de status/timestamp em várias camadas — causa raiz de
 * cards duplicados e retiradas re-amarradas incorretamente após o continuum
 * original concluir).
 *
 * Regra única, gravada uma única vez no momento da solicitação:
 * - Retirada + abastecimento na MESMA solicitação → vínculo direto na criação
 *   (ver `operator-machine.service.ts`), sem passar por este módulo.
 * - Retirada solicitada e, depois, abastecimento solicitado ou pallet montado
 *   pelo abastecedor (ou vice-versa) para a mesma máquina, enquanto o
 *   continuum anterior ainda não foi reivindicado por outra retirada →
 *   `linkNewPickupToEligibleSupplyRequest` / `linkNewSupplyRequestToEligiblePickup`
 *   amarram os dois.
 * - A retirada só é amarrada enquanto ninguém do transporte a aceitou
 *   (CREATED, sem operador). Retirada já aceita segue avulsa, e o
 *   abastecimento vira um card próprio.
 * - Retirada nova que entra numa entrega já aceita (ASSIGNED/IN_PROGRESS)
 *   segue para a mesma rota e o empilhadeirista responsável é notificado
 *   (`joined_active_delivery`).
 *
 * Unicidade garantida pelo banco (`PickupTask.linkedSupplyRequestId` é
 * `@unique`): nunca duas retiradas amarram no mesmo aviso.
 */

function isPrismaUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code: string }).code === 'P2002'
  )
}

export type PickupSupplyLinkNotify = {
  reason: PickupLinkNotifyReason
  assignedOperatorId: string
  deliveryTaskId?: string | null
}

export type PickupSupplyLinkResult = {
  linked: boolean
  linkedSupplyRequestId: string | null
  pickupTaskId: string | null
  notify: PickupSupplyLinkNotify | null
}

const NOT_LINKED: PickupSupplyLinkResult = {
  linked: false,
  linkedSupplyRequestId: null,
  pickupTaskId: null,
  notify: null,
}

/**
 * Grava o vínculo retirada → aviso só se a retirada continua sem aceite e sem
 * vínculo no instante da escrita (condição no próprio UPDATE). Se o
 * transporte aceitou a retirada no meio do caminho, não amarra.
 */
async function claimSupplyForUnacceptedPickup(
  pickupTaskId: string,
  supplyId: string,
): Promise<boolean> {
  try {
    const { count } = await prisma.pickupTask.updateMany({
      where: unacceptedUnlinkedPickupWhere({ id: pickupTaskId }),
      data: { linkedSupplyRequestId: supplyId },
    })
    return count === 1
  } catch (error) {
    // Corrida: outra retirada reivindicou este aviso no meio do caminho.
    if (isPrismaUniqueViolation(error)) return false
    throw error
  }
}

async function clearTerminalPickupLinksForSupply(supplyId: string) {
  await prisma.pickupTask.updateMany({
    where: {
      linkedSupplyRequestId: supplyId,
      status: {
        in: [MachineTaskStatus.CANCELED, MachineTaskStatus.COMPLETED],
      },
    },
    data: { linkedSupplyRequestId: null },
  })
}

/**
 * Resolve o aviso para amarrar uma retirada nova:
 * 1) aviso elegível da máquina;
 * 2) aviso da entrega aberta (pronta no recebimento OU já aceita / a caminho);
 * 3) materializa aviso FULFILLED se o abastecedor criou a entrega sem aviso prévio.
 *
 * Não amarra quando já existe retirada aberta vinculada ao continuum
 * "Entrega + Retirada" — a nova retirada segue avulsa em paralelo.
 */
async function resolveSupplyForNewPickupLink(
  machineId: string,
): Promise<OperatorMachineSupplyRequestListRow | null> {
  const linkedContinuumPickup =
    await pickupTaskRepository.findFirstOpenLinkedForMachine(machineId)
  if (linkedContinuumPickup) {
    return null
  }

  const primary =
    await operatorMachineSupplyRequestRepository.findFirstEligibleUnclaimedForMachine(
      machineId,
    )
  if (primary) return primary

  // Preferência: entrega ainda na fila → entrega já aceita pelo transporte
  // (mid-flight: operador solicita retirada enquanto o empilhadeirista está a caminho).
  const deliveryAtReceiving =
    await deliveryTaskRepository.findOpenPreparedForMachine(machineId)
  const deliveryUnassigned =
    deliveryAtReceiving ??
    (await deliveryTaskRepository.findOpenUnassignedDeliveryForMachine(machineId))
  const deliveryInFlight =
    await deliveryTaskRepository.findOpenAssignedForMachine(machineId)
  const delivery = deliveryUnassigned ?? deliveryInFlight

  if (!delivery?.acceptedBySupply) {
    return null
  }

  const byDelivery =
    await operatorMachineSupplyRequestRepository.findEligibleUnclaimedByDeliveryTaskId(
      delivery.id,
    )
  if (byDelivery) return byDelivery

  if (
    delivery.status !== MachineTaskStatus.CREATED &&
    delivery.status !== MachineTaskStatus.ASSIGNED &&
    delivery.status !== MachineTaskStatus.IN_PROGRESS
  ) {
    return null
  }

  return operatorMachineSupplyRequestRepository.ensureFulfilledForOrphanDelivery(
    {
      deliveryTaskId: delivery.id,
      machineId: delivery.machineId,
      requestedById: delivery.requestedById,
    },
  )
}

/**
 * Amarra uma retirada RECÉM-CRIADA a um aviso de abastecimento ainda
 * elegível e sem retirada vinculada (o mais antigo, se houver mais de um
 * continuum em aberto na máquina — normalmente há só um).
 *
 * Se o aviso já tiver uma entrega ASSIGNED/IN_PROGRESS (o transporte já
 * acatou e está a caminho), a retirada entra imediatamente na mesma rota
 * (sugestão ACCEPTED) e o empilhadeirista responsável deve ser notificado.
 */
export async function linkNewPickupToEligibleSupplyRequest(input: {
  machineId: string
  pickupTaskId: string
}): Promise<PickupSupplyLinkResult> {
  const supply = await resolveSupplyForNewPickupLink(input.machineId)
  if (!supply) return NOT_LINKED

  await clearTerminalPickupLinksForSupply(supply.id)

  if (!(await claimSupplyForUnacceptedPickup(input.pickupTaskId, supply.id))) {
    return NOT_LINKED
  }

  if (!supply.deliveryTaskId) {
    return {
      linked: true,
      linkedSupplyRequestId: supply.id,
      pickupTaskId: input.pickupTaskId,
      notify: null,
    }
  }

  const delivery = await prisma.deliveryTask.findUnique({
    where: { id: supply.deliveryTaskId },
    select: {
      id: true,
      status: true,
      assignedOperatorId: true,
      operatedWith: true,
      typeMovimentPallet: true,
      machineId: true,
    },
  })
  if (!delivery) {
    return {
      linked: true,
      linkedSupplyRequestId: supply.id,
      pickupTaskId: input.pickupTaskId,
      notify: null,
    }
  }

  if (delivery.status === MachineTaskStatus.CREATED) {
    await bindLinkedPickupToDelivery({
      machineId: input.machineId,
      deliverTaskId: delivery.id,
      typeMovimentPallet: delivery.typeMovimentPallet,
    })
    return {
      linked: true,
      linkedSupplyRequestId: supply.id,
      pickupTaskId: input.pickupTaskId,
      notify: null,
    }
  }

  if (
    !delivery.assignedOperatorId ||
    (delivery.status !== MachineTaskStatus.ASSIGNED &&
      delivery.status !== MachineTaskStatus.IN_PROGRESS)
  ) {
    return {
      linked: true,
      linkedSupplyRequestId: supply.id,
      pickupTaskId: input.pickupTaskId,
      notify: null,
    }
  }

  // Entrega já acatada pelo transporte: a retirada nova entra na mesma rota
  // e o empilhadeirista responsável é notificado (joined_active_delivery).
  const now = new Date()
  await prisma.pickupTask.update({
    where: { id: input.pickupTaskId },
    data: {
      status: MachineTaskStatus.ASSIGNED,
      assignedOperator: { connect: { id: delivery.assignedOperatorId } },
      assignedAt: now,
      operatedWith: delivery.operatedWith,
      statusSince: now,
    },
  })

  await movimentPalletTripSuggestionRepository.upsertAcceptedPair({
    deliverTaskId: delivery.id,
    pickupTaskId: input.pickupTaskId,
    machineId: input.machineId,
    typeMovimentPallet: delivery.typeMovimentPallet,
    acceptedByUserId: delivery.assignedOperatorId,
    acceptedAt: now,
  })

  return {
    linked: true,
    linkedSupplyRequestId: supply.id,
    pickupTaskId: input.pickupTaskId,
    notify: {
      reason: 'joined_active_delivery',
      assignedOperatorId: delivery.assignedOperatorId,
      deliveryTaskId: delivery.id,
    },
  }
}

/**
 * Amarra um aviso de abastecimento RECÉM-CRIADO à 1ª retirada da máquina
 * ainda não aceita pelo transporte e sem vínculo (mais antiga primeiro).
 *
 * Retirada já acatada (ASSIGNED/IN_PROGRESS) não ganha o aviso: o transporte
 * já está com ela, então retirada e abastecimento seguem em cards separados.
 */
export async function linkNewSupplyRequestToEligiblePickup(input: {
  machineId: string
  supplyRequestId: string
}): Promise<PickupSupplyLinkResult> {
  const pickup = await pickupTaskRepository.findFirstUnacceptedUnlinkedForMachine(
    input.machineId,
  )
  if (!pickup) return NOT_LINKED

  if (!(await claimSupplyForUnacceptedPickup(pickup.id, input.supplyRequestId))) {
    return NOT_LINKED
  }

  return {
    linked: true,
    linkedSupplyRequestId: input.supplyRequestId,
    pickupTaskId: pickup.id,
    notify: null,
  }
}

/**
 * Amarra retirada ainda sem aceite quando já há pallet/entrega elegível
 * (ex.: o abastecedor montou um pallet depois da retirada solicitada).
 * Retirada já aceita pelo transporte nunca é amarrada aqui.
 */
export async function repairUnlinkedPickupLinksForMachine(
  machineId: string,
): Promise<PickupSupplyLinkResult> {
  if (await pickupTaskRepository.findFirstOpenLinkedForMachine(machineId)) {
    return NOT_LINKED
  }

  const pickup = await pickupTaskRepository.findFirstUnacceptedUnlinkedForMachine(
    machineId,
  )
  if (!pickup) return NOT_LINKED
  return linkNewPickupToEligibleSupplyRequest({
    machineId,
    pickupTaskId: pickup.id,
  })
}
