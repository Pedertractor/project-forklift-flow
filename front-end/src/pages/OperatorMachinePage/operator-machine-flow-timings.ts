import type { StepTiming } from '@/components/activity/HorizontalActivityStepper';
import type {
  DeliveryTaskListItem,
  PickupTaskListItem,
} from '@/types/machine-task.types';
import type { OperatorMachineSupplyRequestListItem } from '@/types/operator-machine.types';

/**
 * Início/fim de cada etapa das linhas do tempo (`operator-machine-flow`), a partir
 * dos horários gravados nas tarefas. `null` = etapa sem cronômetro (evento
 * pontual, como «Aviso» ou «Entrega na máquina»).
 *
 * Montagem vai até `preparedAt`; «Aguardando liberação» de `preparedAt` até
 * `transportReadyAt` (máquina em ABASTECER); daí «Aguardando transporte».
 */
function span(start: string | null | undefined, end: string | null | undefined): StepTiming {
  return { start: start ?? null, end: end ?? null };
}

/** Preparo → Aguardando liberação → Aguardando transporte → A caminho → Entrega. */
export function deliveryFlowStepTimings(task: DeliveryTaskListItem): StepTiming[] {
  return [
    span(task.supplyAcceptedAt ?? task.createdAt, task.preparedAt),
    span(task.preparedAt, task.transportReadyAt),
    span(task.transportReadyAt, task.assignedAt),
    span(task.assignedAt, task.completedAt),
    null,
  ];
}

/** Aguardando transporte → Retirada em curso → Expedição. */
export function pickupFlowStepTimings(task: PickupTaskListItem): StepTiming[] {
  return [
    span(task.createdAt, task.assignedAt),
    span(task.assignedAt, task.completedAt),
    null,
  ];
}

/** Aviso → Montagem → Aguardando liberação → Aguardando transporte → A caminho → Entrega. */
export function supplyOnlyFlowStepTimings(
  supply: OperatorMachineSupplyRequestListItem,
  delivery: DeliveryTaskListItem | null,
): StepTiming[] {
  const preparedAt = delivery?.preparedAt ?? supply.deliveryTask?.preparedAt ?? null;
  const readyAt =
    delivery?.transportReadyAt ?? supply.deliveryTask?.transportReadyAt ?? null;
  return [
    null,
    span(supply.createdAt, preparedAt),
    span(preparedAt, readyAt),
    span(readyAt, delivery?.assignedAt),
    span(delivery?.assignedAt, delivery?.completedAt),
    null,
  ];
}

/**
 * Montagem → Aguardando liberação → Aguardando transporte → A caminho → Entrega →
 * Retirada (logo após a entrega) → Expedição.
 */
export function pickupWithReplenishmentFlowStepTimings(
  supply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
  pickup: PickupTaskListItem,
): StepTiming[] {
  const preparedAt = delivery?.preparedAt ?? supply?.deliveryTask?.preparedAt ?? null;
  const readyAt =
    delivery?.transportReadyAt ?? supply?.deliveryTask?.transportReadyAt ?? null;
  return [
    span(supply?.createdAt ?? pickup.createdAt, preparedAt),
    span(preparedAt, readyAt),
    span(readyAt, delivery?.assignedAt),
    span(delivery?.assignedAt, delivery?.completedAt),
    null,
    span(delivery?.completedAt, pickup.completedAt),
    null,
  ];
}
