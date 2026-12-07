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
 * A virada entre montagem/preparo e «Aguardando transporte» é `transportReadyAt`
 * (pallet pronto E máquina em ABASTECER), não `preparedAt`: se a máquina ainda está
 * em TRABALHANDO, o tempo continua contando na montagem.
 */
function span(start: string | null | undefined, end: string | null | undefined): StepTiming {
  return { start: start ?? null, end: end ?? null };
}

/** Preparo no recebimento → Aguardando transporte → A caminho → Entrega. */
export function deliveryFlowStepTimings(task: DeliveryTaskListItem): StepTiming[] {
  return [
    span(task.supplyAcceptedAt ?? task.createdAt, task.transportReadyAt),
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

/** Aviso → Montagem → Aguardando transporte → A caminho → Entrega. */
export function supplyOnlyFlowStepTimings(
  supply: OperatorMachineSupplyRequestListItem,
  delivery: DeliveryTaskListItem | null,
): StepTiming[] {
  const readyAt =
    delivery?.transportReadyAt ?? supply.deliveryTask?.transportReadyAt ?? null;
  return [
    null,
    span(supply.createdAt, readyAt),
    span(readyAt, delivery?.assignedAt),
    span(delivery?.assignedAt, delivery?.completedAt),
    null,
  ];
}

/** Abastecimento → Preparo → Aguardando → A caminho → Entrega → Aguard. retirada → Retirada → Expedição. */
export function pickupWithReplenishmentFlowStepTimings(
  supply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
  pickup: PickupTaskListItem,
): StepTiming[] {
  const readyAt =
    delivery?.transportReadyAt ?? supply?.deliveryTask?.transportReadyAt ?? null;
  const supplyStart = supply?.createdAt ?? pickup.createdAt;
  const prepareStart =
    delivery?.supplyAcceptedAt ?? delivery?.createdAt ?? supply?.fulfilledAt ?? null;
  return [
    span(supplyStart, prepareStart),
    span(prepareStart, readyAt),
    span(readyAt, delivery?.assignedAt),
    span(delivery?.assignedAt, delivery?.completedAt),
    null,
    span(delivery?.completedAt, pickup.assignedAt),
    span(pickup.assignedAt, pickup.completedAt),
    null,
  ];
}
