import { MachineTaskStatus } from "../generated/prisma/enums.js";

/**
 * Tempos das etapas intermediárias do fluxo (micro tarefas), com as mesmas
 * fronteiras das linhas do tempo da operação na dobra
 * (`front-end/.../operator-machine-flow-timings.ts`):
 *
 * - Montagem do pallet: aviso do operador da máquina (ou registro da entrega
 *   pelo abastecedor, quando não houve aviso) → pallet pronto (`preparedAt`).
 * - Aguardando liberação: pallet pronto → máquina de destino em ABASTECER
 *   (`transportReadyAt`).
 * - Até o transporte acatar: atividade disponível para o empilhadeirista /
 *   transpaleteira → aceite (`assignedAt`). Entrega fica disponível em
 *   `transportReadyAt`; retirada, na criação — ou, se vinculada a um
 *   abastecimento, quando a entrega do par é liberada (só então o par aparece
 *   na fila do transporte).
 *
 * Etapa em andamento conta até o instante da consulta (mesmo critério dos
 * demais tempos do painel). Etapa sem horário registrado é ignorada, nunca
 * contada como zero.
 */

const openStatuses: MachineTaskStatus[] = [
  MachineTaskStatus.CREATED,
  MachineTaskStatus.ASSIGNED,
  MachineTaskStatus.IN_PROGRESS,
];

function isOpen(status: MachineTaskStatus): boolean {
  return openStatuses.includes(status);
}

export type StageDeliveryRow = {
  machineId: string;
  status: MachineTaskStatus;
  createdAt: Date;
  supplyAcceptedAt: Date | null;
  preparedAt: Date | null;
  transportReadyAt: Date | null;
  assignedAt: Date | null;
  /** Aviso do operador da máquina atendido por esta entrega, se houver. */
  operatorSupplyRequest: { createdAt: Date } | null;
};

export type StagePickupRow = {
  machineId: string;
  status: MachineTaskStatus;
  createdAt: Date;
  assignedAt: Date | null;
  /** Abastecimento vinculado (par entrega + retirada), se houver. */
  linkedSupplyRequest: {
    deliveryTask: { transportReadyAt: Date | null } | null;
  } | null;
};

/** Aviso do operador da máquina ainda sem pallet registrado pelo abastecedor. */
export type StageOpenSupplyRequestRow = {
  machineId: string;
  createdAt: Date;
};

export type StageSample = { machineId: string; ms: number };

export type StageSamples = {
  assembly: StageSample[];
  awaitingRelease: StageSample[];
  acceptPickup: StageSample[];
  acceptDelivery: StageSample[];
};

function spanMs(start: Date, end: Date): number {
  return Math.max(0, end.getTime() - start.getTime());
}

/** Montagem: aviso (ou registro da entrega) → pallet pronto. */
function deliveryAssemblyMs(
  task: StageDeliveryRow,
  referenceNow: Date,
): number | null {
  const requestedAt = task.operatorSupplyRequest?.createdAt ?? null;
  const registeredAt = task.supplyAcceptedAt ?? task.createdAt;
  const start = requestedAt ?? registeredAt;

  if (task.preparedAt) {
    // Registrado já pronto e sem aviso: a montagem aconteceu fora do sistema.
    if (!requestedAt && task.preparedAt.getTime() <= registeredAt.getTime()) {
      return null;
    }
    return spanMs(start, task.preparedAt);
  }
  return isOpen(task.status) ? spanMs(start, referenceNow) : null;
}

/** Aguardando liberação: pallet pronto → máquina de destino em ABASTECER. */
function deliveryAwaitingReleaseMs(
  task: StageDeliveryRow,
  referenceNow: Date,
): number | null {
  if (!task.preparedAt) return null;
  if (task.transportReadyAt) return spanMs(task.preparedAt, task.transportReadyAt);
  // Ainda sem liberação: só conta se o pallet segue esperando a máquina.
  if (task.status === MachineTaskStatus.CREATED && !task.assignedAt) {
    return spanMs(task.preparedAt, referenceNow);
  }
  return null;
}

/** Até acatar: liberada para o transporte → aceite. */
function deliveryAcceptMs(
  task: StageDeliveryRow,
  referenceNow: Date,
): number | null {
  if (!task.transportReadyAt) return null;
  if (task.assignedAt) return spanMs(task.transportReadyAt, task.assignedAt);
  return isOpen(task.status) ? spanMs(task.transportReadyAt, referenceNow) : null;
}

/**
 * Até acatar a retirada. Retirada vinculada só entra na fila do transporte
 * junto com a entrega do par, quando esta é liberada.
 */
function pickupAcceptMs(
  task: StagePickupRow,
  referenceNow: Date,
): number | null {
  let availableAt = task.createdAt;
  if (task.linkedSupplyRequest) {
    const releasedAt =
      task.linkedSupplyRequest.deliveryTask?.transportReadyAt ?? null;
    if (releasedAt) {
      if (releasedAt.getTime() > availableAt.getTime()) availableAt = releasedAt;
    } else if (!task.assignedAt) {
      // Par ainda não liberado: a retirada não está na fila do transporte.
      return null;
    }
  }
  if (task.assignedAt) return spanMs(availableAt, task.assignedAt);
  return isOpen(task.status) ? spanMs(availableAt, referenceNow) : null;
}

export function collectStageSamples(
  input: {
    deliveries: StageDeliveryRow[];
    pickups: StagePickupRow[];
    openSupplyRequests: StageOpenSupplyRequestRow[];
  },
  referenceNow: Date,
): StageSamples {
  const samples: StageSamples = {
    assembly: [],
    awaitingRelease: [],
    acceptPickup: [],
    acceptDelivery: [],
  };
  const push = (list: StageSample[], machineId: string, ms: number | null) => {
    if (ms != null) list.push({ machineId, ms });
  };

  for (const task of input.deliveries) {
    push(samples.assembly, task.machineId, deliveryAssemblyMs(task, referenceNow));
    push(
      samples.awaitingRelease,
      task.machineId,
      deliveryAwaitingReleaseMs(task, referenceNow),
    );
    push(samples.acceptDelivery, task.machineId, deliveryAcceptMs(task, referenceNow));
  }

  for (const request of input.openSupplyRequests) {
    push(samples.assembly, request.machineId, spanMs(request.createdAt, referenceNow));
  }

  for (const task of input.pickups) {
    push(samples.acceptPickup, task.machineId, pickupAcceptMs(task, referenceNow));
  }

  return samples;
}
