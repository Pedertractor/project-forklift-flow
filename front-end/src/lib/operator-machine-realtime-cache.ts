import type { QueryClient } from '@tanstack/react-query';
import type { MachineTaskStatusValue } from '@/types/machine-task.types';
import type {
  OperatorMovimentWsDeliveryTaskUpdated,
  OperatorMovimentWsMachineProductionStatusUpdated,
  OperatorMovimentWsPickupTaskUpdated,
} from '@/types/operator-moviment-ws.types';
import type {
  MachineListItem,
  MachineProductionStatus,
} from '@/types/machine.types';
import type { OperatorMachineTasksSnapshot } from '@/services/operator-machine-api';

export const OPERATOR_MACHINE_TASKS_QUERY_KEY = [
  'operator-machine',
  'machine-tasks',
] as const;

export const OPERATOR_MACHINE_MY_MACHINE_QUERY_KEY = [
  'operator-machine',
  'my-machine',
] as const;

type MachineTasksCache = OperatorMachineTasksSnapshot;

/**
 * Grava no painel o snapshot que veio na resposta da própria solicitação do
 * operador da máquina: o card aparece na hora, sem esperar outro GET. Antes,
 * cancela buscas em andamento — uma iniciada antes do POST traria a lista sem
 * a solicitação nova e sobrescreveria o snapshot ao terminar.
 */
export async function applyOperatorMachineTasksSnapshot(
  queryClient: QueryClient,
  snapshot: OperatorMachineTasksSnapshot,
): Promise<void> {
  const key = [...OPERATOR_MACHINE_TASKS_QUERY_KEY];
  await queryClient.cancelQueries({ queryKey: key });
  queryClient.setQueryData<MachineTasksCache>(key, snapshot);
}

function patchTaskStatus<
  T extends { id: string; status: MachineTaskStatusValue },
>(tasks: T[], taskId: string, status: MachineTaskStatusValue): T[] {
  let changed = false;
  const next = tasks.map((task) => {
    if (task.id !== taskId || task.status === status) {
      return task;
    }
    changed = true;
    return {
      ...task,
      status,
      statusSince: new Date().toISOString(),
    };
  });
  return changed ? next : tasks;
}

export function patchPickupTaskInMachineTasksCache(
  queryClient: QueryClient,
  event: Pick<OperatorMovimentWsPickupTaskUpdated, 'taskId' | 'status'>,
): boolean {
  let patched = false;
  queryClient.setQueryData<MachineTasksCache>(
    [...OPERATOR_MACHINE_TASKS_QUERY_KEY],
    (prev) => {
      if (!prev) {
        return prev;
      }
      const pickupTasks = patchTaskStatus(
        prev.pickupTasks,
        event.taskId,
        event.status,
      );
      if (pickupTasks === prev.pickupTasks) {
        return prev;
      }
      patched = true;
      return { ...prev, pickupTasks };
    },
    { updatedAt: Date.now() },
  );
  return patched;
}

export function patchDeliveryTaskInMachineTasksCache(
  queryClient: QueryClient,
  event: Pick<OperatorMovimentWsDeliveryTaskUpdated, 'taskId' | 'status'>,
): boolean {
  let patched = false;
  queryClient.setQueryData<MachineTasksCache>(
    [...OPERATOR_MACHINE_TASKS_QUERY_KEY],
    (prev) => {
      if (!prev) {
        return prev;
      }
      const deliveryTasks = patchTaskStatus(
        prev.deliveryTasks,
        event.taskId,
        event.status,
      );
      if (deliveryTasks === prev.deliveryTasks) {
        return prev;
      }
      patched = true;
      return { ...prev, deliveryTasks };
    },
    { updatedAt: Date.now() },
  );
  return patched;
}

/** Máquina vinculada: `my-machine` ou inferida das tarefas já em cache. */
export function resolveBoundMachineIdFromCache(
  queryClient: QueryClient,
): string | null {
  const fromMyMachine = queryClient.getQueryData<{ id: string } | null>([
    ...OPERATOR_MACHINE_MY_MACHINE_QUERY_KEY,
  ]);
  if (fromMyMachine?.id) {
    return fromMyMachine.id;
  }
  const tasks = queryClient.getQueryData<MachineTasksCache>([
    ...OPERATOR_MACHINE_TASKS_QUERY_KEY,
  ]);
  if (!tasks) {
    return null;
  }
  const openPickup = tasks.pickupTasks.find(
    (p) =>
      p.status === 'CREATED' ||
      p.status === 'ASSIGNED' ||
      p.status === 'IN_PROGRESS',
  );
  if (openPickup?.machineId) {
    return openPickup.machineId;
  }
  const openDelivery = tasks.deliveryTasks.find(
    (d) =>
      d.status === 'CREATED' ||
      d.status === 'ASSIGNED' ||
      d.status === 'IN_PROGRESS',
  );
  return openDelivery?.machineId ?? null;
}

export function patchMachineProductionStatusInCache(
  queryClient: QueryClient,
  event: Pick<
    OperatorMovimentWsMachineProductionStatusUpdated,
    'machineId' | 'productionStatus'
  >,
): boolean {
  let patched = false;
  queryClient.setQueryData<MachineListItem | null>(
    [...OPERATOR_MACHINE_MY_MACHINE_QUERY_KEY],
    (prev) => {
      if (!prev || prev.id !== event.machineId) {
        return prev;
      }
      const nextStatus = event.productionStatus as MachineProductionStatus;
      if (prev.productionStatus === nextStatus) {
        return prev;
      }
      patched = true;
      return { ...prev, productionStatus: nextStatus };
    },
    { updatedAt: Date.now() },
  );
  return patched;
}

export function refetchOperatorMyMachine(queryClient: QueryClient): void {
  void queryClient.refetchQueries({
    queryKey: [...OPERATOR_MACHINE_MY_MACHINE_QUERY_KEY],
    type: 'active',
  });
}

export function applyMachineOperatorWsEvent(
  queryClient: QueryClient,
  event:
    | Pick<OperatorMovimentWsPickupTaskUpdated, 'type' | 'taskId' | 'status'>
    | Pick<OperatorMovimentWsDeliveryTaskUpdated, 'type' | 'taskId' | 'status'>,
): boolean {
  if (event.type === 'pickup_task_updated') {
    return patchPickupTaskInMachineTasksCache(queryClient, event);
  }
  if (event.type === 'delivery_task_updated') {
    return patchDeliveryTaskInMachineTasksCache(queryClient, event);
  }
  return false;
}

export function refetchOperatorMachineTasks(queryClient: QueryClient): void {
  void queryClient.refetchQueries({
    queryKey: [...OPERATOR_MACHINE_TASKS_QUERY_KEY],
    type: 'active',
  });
}

export type OperatorMachineCancelTarget =
  | { kind: 'pickup'; id: string }
  | { kind: 'supply'; id: string };

/**
 * Cancelamento pelo operador da máquina aplicado na hora no painel (tarefas e
 * avisos ao abastecimento vivem no mesmo cache, então tudo muda de uma vez),
 * antes da resposta do servidor. Espelha o back-end: a retirada leva junto o
 * aviso (e a entrega) enquanto o pallet não foi montado; o aviso leva a
 * entrega e a retirada amarrada ainda não aceita. Retorna a função que desfaz
 * (erro na API).
 */
export async function applyOperatorMachineCancelToCache(
  queryClient: QueryClient,
  target: OperatorMachineCancelTarget,
): Promise<() => void> {
  const key = [...OPERATOR_MACHINE_TASKS_QUERY_KEY];
  await queryClient.cancelQueries({ queryKey: key });

  const previous = queryClient.getQueryData<MachineTasksCache>(key);
  const rollback = () => {
    queryClient.setQueryData(key, previous);
  };
  if (!previous) {
    return rollback;
  }

  const { pickupTasks, deliveryTasks, supplyRequests } = previous;
  const pickupIds = new Set<string>();
  const deliveryIds = new Set<string>();
  const supplyIds = new Set<string>();

  if (target.kind === 'pickup') {
    pickupIds.add(target.id);
    const pickup = pickupTasks.find((p) => p.id === target.id);
    const supply = pickup?.linkedSupplyRequestId
      ? supplyRequests.find((s) => s.id === pickup.linkedSupplyRequestId)
      : undefined;
    if (supply?.status === 'OPEN') {
      supplyIds.add(supply.id);
    } else if (supply?.status === 'FULFILLED' && supply.deliveryTaskId) {
      const delivery = deliveryTasks.find(
        (d) => d.id === supply.deliveryTaskId,
      );
      if (
        delivery &&
        delivery.status === 'CREATED' &&
        !delivery.preparedAt &&
        !delivery.assignedOperatorId
      ) {
        supplyIds.add(supply.id);
        deliveryIds.add(delivery.id);
      }
    }
  } else {
    supplyIds.add(target.id);
    const supply = supplyRequests.find((s) => s.id === target.id);
    if (supply?.deliveryTaskId) deliveryIds.add(supply.deliveryTaskId);
    for (const p of pickupTasks) {
      if (p.linkedSupplyRequestId === target.id && p.status === 'CREATED') {
        pickupIds.add(p.id);
      }
    }
  }

  const now = new Date().toISOString();
  const cancelTasks = <
    T extends { id: string; status: MachineTaskStatusValue },
  >(
    list: T[],
    ids: Set<string>,
  ): T[] =>
    list.map((t) =>
      ids.has(t.id) ? { ...t, status: 'CANCELED', statusSince: now } : t,
    );

  queryClient.setQueryData<MachineTasksCache>(key, {
    ...previous,
    pickupTasks: cancelTasks(pickupTasks, pickupIds),
    deliveryTasks: cancelTasks(deliveryTasks, deliveryIds),
    supplyRequests: supplyRequests.map((s) =>
      supplyIds.has(s.id) ? { ...s, status: 'CANCELLED' } : s,
    ),
  });

  return rollback;
}
