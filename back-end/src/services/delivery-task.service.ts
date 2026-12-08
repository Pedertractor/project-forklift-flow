import type { Prisma } from '../generated/prisma/client.js'
import { transportReadyAtForPrepared } from '../utils/delivery-transport-ready.js'
import { operatorMovimentPalletWsConnectedUserIds } from '../ws/operator-moviment-pallet-ws.hub.js'
import {
  IsOperating,
  MachineTaskStatus,
  MovimentPalletTripSuggestionStatus,
  OperatorMachineSupplyRequestStatus,
  TypeMovimentPallet,
} from '../generated/prisma/enums.js'
import { pickupTaskRepository } from '../repositories/pickup-task.repository.js'
import {
  DeliveryTaskCannotBeCanceledBySupplyError,
  DeliveryTaskNotEditableError,
  DeliveryTaskNotFoundError,
  MachineNotFoundError,
  OperatorWithoutSectorError,
} from '../errors/domain-errors.js'
import {
  deliveryTaskListInclude,
  deliveryTaskRepository,
} from '../repositories/delivery-task.repository.js'
import { operatorMachineSupplyRequestRepository } from '../repositories/operator-machine-supply-request.repository.js'
import { machineRepository } from '../repositories/machine.repository.js'
import { userRepository } from '../repositories/user.repository.js'
import { prisma } from '../lib/prisma.js'
import { isAdminOrSuperAdmin } from '../utils/role-user.js'
import {
  bindLinkedPickupToDelivery,
  syncTripSuggestionPairForMachine,
} from './trip-suggestion-sync.service.js'
import {
  operatorMovimentPalletWsBroadcastDeliveryTaskCreated,
  operatorMovimentPalletWsBroadcastOperatorSupplyRequestCanceled,
  operatorMovimentPalletWsBroadcastQueueUpdated,
  operatorMovimentPalletWsBroadcastTripSuggestionsUpdated,
  operatorMovimentPalletWsNotifyDeliveryTaskChange,
  operatorMovimentPalletWsNotifyPickupTaskChange,
} from '../ws/operator-moviment-pallet-ws.hub.js'

export type CreateDeliveryTaskInput = {
  requestedById: string
  machineId: string
  movementCube: string
  typeMovimentPallet: TypeMovimentPallet
  isCritical?: boolean
  /** Supply aceita e marca pronto na criacao. */
  markReady?: boolean
  operatorSupplyRequestId?: string | undefined
}

async function requireMachineExists(machineId: string) {
  const m = await machineRepository.findUniqueById(machineId)
  if (!m) {
    throw new MachineNotFoundError()
  }
  return m
}

export async function createDeliveryTask(input: CreateDeliveryTaskInput) {
  const machine = await requireMachineExists(input.machineId)
  const now = new Date()
  const markReady = input.markReady === true

  const data: Prisma.DeliveryTaskCreateInput = {
    movementCube: input.movementCube.trim(),
    typeMovimentPallet: input.typeMovimentPallet,
    isCritical: input.isCritical ?? false,
    status: MachineTaskStatus.CREATED,
    statusSince: now,
    acceptedBySupply: true,
    supplyAcceptedAt: now,
    preparedAt: markReady ? now : null,
    transportReadyAt: markReady
      ? transportReadyAtForPrepared(machine.productionStatus, now)
      : null,
    requestedBy: { connect: { id: input.requestedById } },
    machine: { connect: { id: input.machineId } },
  }

  const row = await prisma.$transaction(async (tx) => {
    const task = await deliveryTaskRepository.createWithClient(tx, data)

    await operatorMachineSupplyRequestRepository.fulfillOpenForMachine(
      input.machineId,
      task.id,
      tx,
    )

    if (input.operatorSupplyRequestId) {
      await tx.operatorMachineSupplyRequest.updateMany({
        where: {
          id: input.operatorSupplyRequestId,
          status: OperatorMachineSupplyRequestStatus.OPEN,
        },
        data: {
          status: OperatorMachineSupplyRequestStatus.FULFILLED,
          fulfilledAt: now,
          deliveryTaskId: task.id,
        },
      })
    }

    return task
  })

  // Amarra à retirada explicitamente vinculada ao aviso desta entrega (se houver).
  const bound = await bindLinkedPickupToDelivery({
    machineId: machine.id,
    deliverTaskId: row.id,
    typeMovimentPallet: row.typeMovimentPallet,
  })

  if (machine.sectorId) {
    operatorMovimentPalletWsBroadcastDeliveryTaskCreated(
      machine.sectorId,
      row.typeMovimentPallet,
    )
    if (bound.synced || row.preparedAt) {
      operatorMovimentPalletWsBroadcastQueueUpdated(
        machine.sectorId,
        row.typeMovimentPallet,
      )
      operatorMovimentPalletWsBroadcastTripSuggestionsUpdated(
        machine.sectorId,
        row.typeMovimentPallet,
      )
    }
  }

  return row
}

export async function listPendingSupplyRequestsForUser(userId: string) {
  const user = await userRepository.findUniqueByIdWithSector(userId)
  if (!user) {
    throw new OperatorWithoutSectorError(
      'Usuario sem setor vinculado; necessario para listar solicitacoes.',
    )
  }

  const crossSector = isAdminOrSuperAdmin(user.role)
  if (crossSector) {
    const operatorSupplyRequests =
      await operatorMachineSupplyRequestRepository.findManyOpenAll()
    return { operatorSupplyRequests }
  }

  if (!user.sectorId) {
    throw new OperatorWithoutSectorError(
      'Usuario sem setor vinculado; necessario para listar solicitacoes.',
    )
  }

  const operatorSupplyRequests =
    await operatorMachineSupplyRequestRepository.findManyOpenForSector(
      user.sectorId,
    )

  return { operatorSupplyRequests }
}

export type UpdateDeliveryTaskInput = {
  machineId?: string
  movementCube?: string
  typeMovimentPallet?: TypeMovimentPallet
  isCritical?: boolean
}

export async function updateDeliveryTask(
  taskId: string,
  input: UpdateDeliveryTaskInput,
) {
  const current = await deliveryTaskRepository.findById(taskId)
  if (!current) {
    throw new DeliveryTaskNotFoundError()
  }

  if (
    current.status !== MachineTaskStatus.CREATED ||
    current.assignedOperatorId != null
  ) {
    throw new DeliveryTaskNotEditableError()
  }

  const data: Prisma.DeliveryTaskUpdateInput = {}

  if (input.machineId !== undefined) {
    const machineId = input.machineId.trim()
    if (machineId === '') {
      throw new Error('Informe machineId.')
    }
    await requireMachineExists(machineId)
    data.machine = { connect: { id: machineId } }
  }

  if (input.movementCube !== undefined) {
    const cube = input.movementCube.trim()
    if (cube === '') {
      throw new Error('Informe movementCube (prisma).')
    }
    data.movementCube = cube
  }

  if (input.typeMovimentPallet !== undefined) {
    data.typeMovimentPallet = input.typeMovimentPallet
  }

  if (input.isCritical !== undefined) {
    data.isCritical = input.isCritical
  }

  const updated = await deliveryTaskRepository.update(taskId, data)
  const refreshed = await deliveryTaskRepository.findById(taskId)

  if (refreshed) {
    operatorMovimentPalletWsNotifyDeliveryTaskChange(refreshed)
  }

  const sectorId = updated.machine.sectorId
  if (sectorId) {
    operatorMovimentPalletWsBroadcastQueueUpdated(
      sectorId,
      updated.typeMovimentPallet,
    )
    operatorMovimentPalletWsBroadcastTripSuggestionsUpdated(
      sectorId,
      updated.typeMovimentPallet,
    )
  }

  return updated
}

export async function markDeliveryTaskPrepared(taskId: string) {
  const current = await deliveryTaskRepository.findById(taskId)
  if (!current) {
    throw new DeliveryTaskNotFoundError()
  }

  if (!current.acceptedBySupply) {
    throw new Error('Tarefa de entrega ainda nao foi aceita pelo abastecimento.')
  }

  const now = new Date()
  const updated = await deliveryTaskRepository.update(taskId, {
    preparedAt: now,
    statusSince: now,
    transportReadyAt: current.machine
      ? transportReadyAtForPrepared(current.machine.productionStatus, now)
      : null,
  })

  const refreshed = await deliveryTaskRepository.findById(taskId)
  if (refreshed) {
    operatorMovimentPalletWsNotifyDeliveryTaskChange(refreshed)
  }

  await bindLinkedPickupToDelivery({
    machineId: current.machineId,
    deliverTaskId: updated.id,
    typeMovimentPallet: updated.typeMovimentPallet,
  })
  await syncTripSuggestionPairForMachine(current.machineId)

  const sectorId = current.machine.sectorId
  if (sectorId) {
    operatorMovimentPalletWsBroadcastQueueUpdated(
      sectorId,
      updated.typeMovimentPallet,
    )
    operatorMovimentPalletWsBroadcastTripSuggestionsUpdated(
      sectorId,
      updated.typeMovimentPallet,
    )
  }

  return updated
}

/**
 * Abastecedor cancela um pallet que ele montou (ex.: preencheu errado),
 * enquanto o transporte ainda não aceitou a entrega (CREATED, sem operador) —
 * mesmo já pronto no recebimento. Cancela também o pedido de abastecimento do
 * operador da máquina atendido por esta entrega; se esse pedido tinha uma
 * retirada amarrada (ainda não aceita), ela perde o vínculo e segue avulsa.
 */
export async function cancelDeliveryTaskBySupply(taskId: string) {
  const current = await deliveryTaskRepository.findById(taskId)
  if (!current) {
    throw new DeliveryTaskNotFoundError()
  }

  const now = new Date()
  const { canceled, releasedPickupIds } = await prisma.$transaction(
    async (tx) => {
      // Condição no próprio UPDATE: um aceite concorrente do transporte vence.
      const { count } = await tx.deliveryTask.updateMany({
        where: {
          id: taskId,
          status: MachineTaskStatus.CREATED,
          assignedOperatorId: null,
        },
        data: { status: MachineTaskStatus.CANCELED, statusSince: now },
      })
      if (count !== 1) {
        const latest = await tx.deliveryTask.findUnique({
          where: { id: taskId },
          select: { status: true },
        })
        throw new DeliveryTaskCannotBeCanceledBySupplyError(
          latest?.status === MachineTaskStatus.CANCELED
            ? 'Esta entrega ja foi cancelada.'
            : latest?.status === MachineTaskStatus.COMPLETED
              ? 'Esta entrega ja foi concluida; nao e possivel cancelar.'
              : undefined,
        )
      }

      await tx.movimentPalletTripSuggestion.updateMany({
        where: {
          deliverTaskId: taskId,
          status: MovimentPalletTripSuggestionStatus.OPEN,
        },
        data: { status: MovimentPalletTripSuggestionStatus.EXPIRED },
      })

      const supplies = await tx.operatorMachineSupplyRequest.findMany({
        where: {
          deliveryTaskId: taskId,
          status: {
            in: [
              OperatorMachineSupplyRequestStatus.OPEN,
              OperatorMachineSupplyRequestStatus.FULFILLED,
            ],
          },
        },
        select: { id: true },
      })
      const supplyIds = supplies.map((s) => s.id)

      const releasable = await tx.pickupTask.findMany({
        where: {
          linkedSupplyRequestId: { in: supplyIds },
          status: {
            in: [
              MachineTaskStatus.CREATED,
              MachineTaskStatus.ASSIGNED,
              MachineTaskStatus.IN_PROGRESS,
            ],
          },
        },
        select: { id: true },
      })
      const releasedPickupIds = releasable.map((p) => p.id)
      if (releasedPickupIds.length > 0) {
        await tx.pickupTask.updateMany({
          where: { id: { in: releasedPickupIds } },
          data: { linkedSupplyRequestId: null },
        })
      }

      if (supplyIds.length > 0) {
        await tx.operatorMachineSupplyRequest.updateMany({
          where: { id: { in: supplyIds } },
          data: { status: OperatorMachineSupplyRequestStatus.CANCELLED },
        })
      }

      const canceled = await tx.deliveryTask.findUniqueOrThrow({
        where: { id: taskId },
        include: deliveryTaskListInclude,
      })
      return { canceled, releasedPickupIds }
    },
  )

  operatorMovimentPalletWsNotifyDeliveryTaskChange(canceled)

  for (const pickupId of releasedPickupIds) {
    const pickup = await pickupTaskRepository.findById(pickupId)
    if (pickup?.machine) {
      operatorMovimentPalletWsNotifyPickupTaskChange({
        id: pickup.id,
        status: pickup.status,
        typeMovimentPallet: pickup.typeMovimentPallet,
        machine: pickup.machine,
      })
    }
  }

  const sectorId = current.machine.sectorId
  if (sectorId) {
    operatorMovimentPalletWsBroadcastOperatorSupplyRequestCanceled(
      sectorId,
      current.machineId,
    )
    operatorMovimentPalletWsBroadcastQueueUpdated(
      sectorId,
      canceled.typeMovimentPallet,
    )
    operatorMovimentPalletWsBroadcastTripSuggestionsUpdated(
      sectorId,
      canceled.typeMovimentPallet,
    )
  }

  return canceled
}

export async function getDeliveryTaskById(id: string) {
  const row = await deliveryTaskRepository.findById(id)
  if (!row) {
    throw new DeliveryTaskNotFoundError()
  }
  return row
}

export type SectorTransportOperatorListItem = {
  id: string
  code: string
  type: IsOperating
  operatorId: string
  sectorId: string | null
  createdAt: string
  updatedAt: string
  operator: {
    id: string
    name: string
    card: string
    unit: string
    role: string
  }
  sector: { id: string; typeSector: string } | null
  _count: { movimentPalletTasks: number }
  incompleteAssignedTaskCount: number
}

async function countIncompleteAssignedTasksForOperator(
  operatorUserId: string,
): Promise<number> {
  const [deliveryCount, pickupCount] = await Promise.all([
    deliveryTaskRepository.countIncompleteAssignedToOperator(operatorUserId),
    pickupTaskRepository.countIncompleteAssignedToOperator(operatorUserId),
  ])
  return deliveryCount + pickupCount
}

/** Operadores com modo de operação ativo (painel «Meios de locomoção»). */
export async function listSectorTransportOperators(filters?: {
  sectorId?: string
}) {
  const allOperators = filters?.sectorId
    ? await userRepository.findManyOperatingTransportInSector(filters.sectorId)
    : await userRepository.findManyOperatingTransport()
  // `isOperating` fica "preso" no banco: só lista quem está conectado agora.
  const connectedUserIds = new Set(operatorMovimentPalletWsConnectedUserIds())
  const operators = allOperators.filter((user) => connectedUserIds.has(user.id))

  return Promise.all(
    operators.map(async (user) => {
      const operatingMode = user.isOperating as IsOperating
      const incompleteAssignedTaskCount =
        await countIncompleteAssignedTasksForOperator(user.id)

      return {
        id: user.id,
        code: user.name,
        type: operatingMode,
        operatorId: user.id,
        sectorId: user.sectorId,
        createdAt: user.createdAt.toISOString(),
        updatedAt: user.updatedAt.toISOString(),
        operator: {
          id: user.id,
          name: user.name,
          card: user.card,
          unit: user.unit,
          role: user.role,
        },
        sector: user.sector,
        _count: { movimentPalletTasks: incompleteAssignedTaskCount },
        incompleteAssignedTaskCount,
      } satisfies SectorTransportOperatorListItem
    }),
  )
}

export async function listDeliveryTasks(filters?: {
  machineId?: string
  sectorId?: string
}) {
  if (filters?.machineId) {
    return deliveryTaskRepository.findManyForMachine(filters.machineId)
  }
  return prisma.deliveryTask.findMany({
    include: {
      machine: {
        select: {
          id: true,
          name: true,
          userId: true,
          sectorId: true,
          typeMachine: { select: { id: true, name: true } },
          sector: { select: { id: true, typeSector: true } },
        },
      },
      requestedBy: {
        select: {
          id: true,
          name: true,
          employeeId: true,
          card: true,
          unit: true,
          role: true,
        },
      },
      assignedOperator: {
        select: { id: true, name: true, isOperating: true },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  })
}
