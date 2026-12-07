import type { FlowStepStatus } from '@/components/activity/HorizontalActivityStepper';
import type {
  DeliveryTaskListItem,
  MachineTaskStatusValue,
  PickupTaskListItem,
} from '@/types/machine-task.types';
import type { OperatorMachineSupplyRequestListItem } from '@/types/operator-machine.types';

const OPEN_STATUSES = new Set<MachineTaskStatusValue>([
  'CREATED',
  'ASSIGNED',
  'IN_PROGRESS',
]);

const ACCEPTED_BY_TRANSPORT_STATUSES = new Set<MachineTaskStatusValue>([
  'ASSIGNED',
  'IN_PROGRESS',
]);

const TERMINAL_PICKUP_STATUSES = new Set<MachineTaskStatusValue>([
  'COMPLETED',
  'CANCELED',
]);

/** Três etapas exibidas ao operador da máquina (alinhadas à lista de solicitações). */
export const PICKUP_FLOW_STEPS = [
  { key: 'awaiting', title: 'Aguardando transporte' },
  { key: 'removing', title: 'Retirada em curso' },
  { key: 'done', title: 'Entregue na expedição' },
] as const;

/** Entrega à máquina (visão do operador). */
export const DELIVERY_FLOW_STEPS = [
  { key: 'supply', title: 'Preparo no recebimento' },
  { key: 'release', title: 'Aguardando liberação' },
  { key: 'awaiting', title: 'Aguardando transporte' },
  { key: 'on-the-way', title: 'A caminho...' },
  { key: 'delivering', title: 'Entrega na máquina' },
] as const;

export type PickupFlowPhase = 'AWAITING' | 'IN_PROGRESS' | 'DONE' | 'IDLE';
export type DeliveryFlowPhase =
  | 'SUPPLY'
  | 'AWAITING'
  | 'IN_PROGRESS'
  | 'DONE'
  | 'IDLE';

/**
 * Retirada aberta mais recente — mesma referência para lista e linha do tempo.
 * Evita o stepper acompanhar um pedido antigo enquanto a lista mostra outro.
 */
export function pickupTaskDrivingMachineUi(
  pickupTasks: PickupTaskListItem[],
): PickupTaskListItem | null {
  const open = pickupTasks.filter((p) => OPEN_STATUSES.has(p.status));
  if (!open.length) return null;
  return open.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  )[0];
}

/** Entrega aberta mais recente aceita pelo abastecimento. */
export function deliveryTaskDrivingMachineUi(
  deliveryTasks: DeliveryTaskListItem[],
): DeliveryTaskListItem | null {
  const open = deliveryTasks.filter(
    (d) => OPEN_STATUSES.has(d.status) && d.acceptedBySupply,
  );
  if (!open.length) return null;
  return open.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  )[0];
}

/**
 * Pallet pronto no recebimento, mas a máquina de destino ainda está em
 * TRABALHANDO: o transporte não pode acatar. Etapa «Aguardando liberação» até
 * `transportReadyAt` (máquina em ABASTECER); só então começa «Aguardando
 * transporte».
 */
export function isPreparedAwaitingMachineRelease(
  task: { status: string; preparedAt: string | null; transportReadyAt?: string | null } | null | undefined,
): boolean {
  return Boolean(
    task && task.status === 'CREATED' && task.preparedAt && !task.transportReadyAt,
  );
}

export const AWAITING_MACHINE_RELEASE_HEADLINE =
  'Pallet pronto no recebimento';

/** Entrega aceita pelo abastecimento, pallet pronto no recebimento, aguardando transporte. */
export function hasPalletAtReceiving(
  deliveryTasks: DeliveryTaskListItem[],
): boolean {
  return deliveryTasks.some(
    (t) => t.status === 'CREATED' && t.acceptedBySupply && t.preparedAt != null,
  );
}

/**
 * Existe um pallet a caminho da máquina: qualquer entrega em aberto
 * (registrada, em preparo, aguardando transporte ou em rota).
 */
export function hasIncomingDelivery(
  deliveryTasks: DeliveryTaskListItem[],
): boolean {
  return deliveryTasks.some((t) => OPEN_STATUSES.has(t.status));
}

/** Pallet pronto no recebimento para a mesma máquina da retirada (sugestão entrega + retirada). */
export function hasPalletAtReceivingForMachine(
  deliveryTasks: DeliveryTaskListItem[],
  machineId: string,
): boolean {
  return deliveryTasks.some(
    (t) =>
      t.machineId === machineId &&
      t.status === 'CREATED' &&
      t.acceptedBySupply &&
      t.preparedAt != null,
  );
}

/**
 * Retirada em CREATED pode ser cancelada pelo operador da máquina.
 *
 * - Retirada avulsa: sempre cancelável enquanto CREATED (pallet no recebimento
 *   de outro continuum não a bloqueia).
 * - Retirada amarrada (entrega + retirada): bloqueada só quando o pallet
 *   vinculado a esse continuum já está pronto no recebimento.
 */
export function canCancelPickupRequest(
  pickup: PickupTaskListItem,
  deliveryTasks: DeliveryTaskListItem[],
  supplyRequests: OperatorMachineSupplyRequestListItem[] = [],
): boolean {
  if (pickup.status !== 'CREATED') return false;

  if (!pickup.linkedSupplyRequestId) {
    return true;
  }

  const supply = findSupplyForPickup(pickup, supplyRequests);
  const deliveryId = supply?.deliveryTaskId ?? null;
  if (!deliveryId) {
    // Aviso ainda OPEN / sem entrega: cancelável.
    return true;
  }

  // Retirada + abastecimento: só cancela enquanto o abastecimento não montou o pallet.
  const linkedDelivery =
    deliveryTasks.find((d) => d.id === deliveryId) ?? supply?.deliveryTask ?? null;
  if (
    linkedDelivery &&
    linkedDelivery.status !== 'CANCELED' &&
    linkedDelivery.preparedAt != null
  ) {
    return false;
  }

  return true;
}

/**
 * Aviso ao abastecimento pode ser cancelado pelo operador da máquina enquanto o
 * abastecimento não montou o pallet: aviso OPEN, ou entrega registrada ainda
 * sem `preparedAt` e sem transporte.
 */
export function canCancelSupplyRequest(
  supply: OperatorMachineSupplyRequestListItem,
  delivery: DeliveryTaskListItem | null,
): boolean {
  if (supply.status === 'OPEN') return true;
  if (supply.status !== 'FULFILLED') return false;
  const effective = delivery ?? supply.deliveryTask ?? null;
  if (!effective) return false;
  return (
    effective.status === 'CREATED' &&
    effective.preparedAt == null &&
    !(delivery?.assignedOperatorId ?? null)
  );
}

export const PALLET_AT_RECEIVING_SUPPLY_BLOCKED_MESSAGE =
  'Há pallet destinado a esta máquina. Nova solicitação de abastecimento só após a entrega.';

export const PICKUP_WITH_REPLENISHMENT_BLOCKED_MESSAGE =
  'Já há um pallet a caminho desta máquina. Conclua a entrega antes de pedir retirada com novo abastecimento.';

export const PICKUP_WITH_REPLENISHMENT_BLOCKED_BY_OPEN_SUPPLY_MESSAGE =
  'Já existe uma solicitação de abastecimento em aberto para esta máquina. Solicite apenas a retirada — ela será amarrada automaticamente.';

export function canRequestPickup(
  _deliveryTasks: DeliveryTaskListItem[],
  _pickupTasks: PickupTaskListItem[],
): boolean {
  // Sempre permitido: retiradas avulsas em paralelo coexistem com o continuum
  // "Entrega + Retirada" já em andamento na mesma máquina.
  return true;
}

/**
 * Retirada + aviso ao abastecimento pedidos juntos ("Entrega + Retirada").
 *
 * Só cria par genuinamente novo: bloqueada se já houver pallet/entrega a
 * caminho OU um aviso de abastecimento já em aberto para a máquina — nesses
 * casos o operador deve pedir apenas a retirada avulsa
 * (`requestPickupOnly`), que o back-end amarra automaticamente ao aviso já
 * aberto. Evita um 2º caminho de UI fazendo a mesma coisa implicitamente.
 */
export function canRequestPickupWithReplenishment(
  openSupply: OperatorMachineSupplyRequestListItem | null,
  deliveryTasks: DeliveryTaskListItem[],
): boolean {
  if (hasIncomingDelivery(deliveryTasks)) return false;
  if (hasOpenOperatorSupply(openSupply)) return false;
  return true;
}

export function pickupBlockedReason(
  _deliveryTasks: DeliveryTaskListItem[],
  _pickupTasks: PickupTaskListItem[],
): string | null {
  return null;
}

export function hasOpenPickup(pickupTasks: PickupTaskListItem[]): boolean {
  return pickupTasks.some((p) => OPEN_STATUSES.has(p.status));
}

/** Linha do tempo só para a retirada mais recente, após o transporte aceitar. */
export function shouldShowPickupTimeline(
  pickupTasks: PickupTaskListItem[],
): boolean {
  const task = pickupTaskDrivingMachineUi(pickupTasks);
  return Boolean(task && ACCEPTED_BY_TRANSPORT_STATUSES.has(task.status));
}

export function hasOpenDeliveryInProgress(
  deliveryTasks: DeliveryTaskListItem[],
): boolean {
  return deliveryTasks.some(
    (t) =>
      OPEN_STATUSES.has(t.status) && t.acceptedBySupply && t.preparedAt != null,
  );
}

/**
 * Fase visual = três status do operador da máquina.
 * ASSIGNED (transporte aceitou) já é «Retirada em curso», não «Aguardando transporte».
 */
export function derivePickupFlowPhaseFromTask(
  task: PickupTaskListItem | null,
): PickupFlowPhase {
  if (!task) return 'IDLE';
  if (task.status === 'COMPLETED') return 'DONE';
  if (task.status === 'ASSIGNED' || task.status === 'IN_PROGRESS') {
    return 'IN_PROGRESS';
  }
  if (task.status === 'CREATED') return 'AWAITING';
  return 'IDLE';
}

/** Círculos do stepper = mesmo significado que `machinePickupStatusLabel`. */
export function pickupFlowStepStatusesFromTask(
  task: PickupTaskListItem | null,
): FlowStepStatus[] {
  if (!task) return ['pending', 'pending', 'pending'];
  switch (task.status) {
    case 'COMPLETED':
      return ['done', 'done', 'done'];
    case 'ASSIGNED':
    case 'IN_PROGRESS':
      return ['done', 'active', 'pending'];
    case 'CREATED':
      return ['active', 'pending', 'pending'];
    default:
      return ['pending', 'pending', 'pending'];
  }
}

export function deriveAcceptedPickupFlowPhase(
  pickupTasks: PickupTaskListItem[],
): PickupFlowPhase {
  return derivePickupFlowPhaseFromTask(pickupTaskDrivingMachineUi(pickupTasks));
}

export function pickupFlowStepStatuses(
  phase: PickupFlowPhase,
): FlowStepStatus[] {
  switch (phase) {
    case 'AWAITING':
      return ['active', 'pending', 'pending'];
    case 'IN_PROGRESS':
      return ['done', 'active', 'pending'];
    case 'DONE':
      return ['done', 'done', 'done'];
    default:
      return ['pending', 'pending', 'pending'];
  }
}

export function deriveDeliveryFlowPhaseFromTask(
  task: DeliveryTaskListItem | null,
): DeliveryFlowPhase {
  if (!task) return 'IDLE';
  if (task.status === 'COMPLETED') return 'DONE';
  if (task.status === 'ASSIGNED' || task.status === 'IN_PROGRESS') {
    return 'IN_PROGRESS';
  }
  if (task.preparedAt) return 'AWAITING';
  if (task.acceptedBySupply) return 'SUPPLY';
  return 'IDLE';
}

export function deliveryFlowStepStatusesFromTask(
  task: DeliveryTaskListItem | null,
): FlowStepStatus[] {
  const pending5: FlowStepStatus[] = [
    'pending',
    'pending',
    'pending',
    'pending',
    'pending',
  ];
  if (!task) return pending5;
  if (task.status === 'COMPLETED') {
    return ['done', 'done', 'done', 'done', 'done'];
  }
  if (task.status === 'ASSIGNED' || task.status === 'IN_PROGRESS') {
    return ['done', 'done', 'done', 'active', 'pending'];
  }
  if (isPreparedAwaitingMachineRelease(task)) {
    return ['done', 'active', 'pending', 'pending', 'pending'];
  }
  if (task.preparedAt) return ['done', 'done', 'active', 'pending', 'pending'];
  if (task.acceptedBySupply) {
    return ['active', 'pending', 'pending', 'pending', 'pending'];
  }
  return pending5;
}

export function deliveryFlowHeadline(
  phase: DeliveryFlowPhase,
  task?: DeliveryTaskListItem | null,
): string {
  if (!task) return 'Acompanhe a entrega do prisma à máquina.';
  if (!task.acceptedBySupply || phase === 'SUPPLY') {
    return 'Aguardando o abastecimento registrar e preparar o pallet.';
  }
  if (isPreparedAwaitingMachineRelease(task)) {
    return AWAITING_MACHINE_RELEASE_HEADLINE;
  }
  if (task.preparedAt && task.status === 'CREATED') {
    return 'Pallet pronto — aguardando o transporte buscar no recebimento.';
  }
  if (phase === 'IN_PROGRESS') {
    return 'O transporte está levando o pallet até a máquina.';
  }
  if (phase === 'DONE') return 'Prisma entregue na máquina.';
  return 'Acompanhe a entrega do prisma à máquina.';
}

export function pickupFlowHeadline(
  phase: PickupFlowPhase,
  task?: PickupTaskListItem | null,
): string {
  const status = task?.status;
  if (status === 'CREATED' || phase === 'AWAITING') {
    return 'Aguardando o transporte aceitar a retirada.';
  }
  if (
    status === 'ASSIGNED' ||
    status === 'IN_PROGRESS' ||
    phase === 'IN_PROGRESS'
  ) {
    return 'O transporte aceitou — retirada em curso até a expedição.';
  }
  if (status === 'COMPLETED' || phase === 'DONE') {
    return 'Pallet entregue na expedição.';
  }
  return 'Acompanhe a retirada mais recente solicitada.';
}

export function hasOpenOperatorSupply(
  openSupply: OperatorMachineSupplyRequestListItem | null,
): boolean {
  return openSupply?.status === 'OPEN';
}

export function canRequestSupply(
  openSupply: OperatorMachineSupplyRequestListItem | null,
  deliveryTasks: DeliveryTaskListItem[] = [],
): boolean {
  // Qualquer entrega em aberto (recebimento / preparo / em rota) bloqueia
  // novo abastecimento até COMPLETED na máquina.
  if (hasIncomingDelivery(deliveryTasks)) return false;
  return !hasOpenOperatorSupply(openSupply);
}

export function canOpenServiceRequestDialog(
  canPickup: boolean,
  openSupply: OperatorMachineSupplyRequestListItem | null,
  deliveryTasks: DeliveryTaskListItem[] = [],
): boolean {
  if (hasIncomingDelivery(deliveryTasks)) {
    return canPickup;
  }
  return canPickup || canRequestSupply(openSupply, deliveryTasks);
}

export function shouldShowSupplyPanel(
  openSupply: OperatorMachineSupplyRequestListItem | null,
): boolean {
  return hasOpenOperatorSupply(openSupply);
}

export function supplyFlowHeadline(
  openSupply: OperatorMachineSupplyRequestListItem | null,
): string {
  if (openSupply?.status === 'OPEN') {
    return 'Aguardando o abastecimento montar o próximo pallet.';
  }
  return '';
}

/** Aviso ao abastecimento (somente abastecimento). */
export const SUPPLY_ONLY_FLOW_STEPS = [
  { key: 'notice', title: 'Aviso ao abastecimento' },
  { key: 'assembly', title: 'Montagem do pallet' },
  { key: 'release', title: 'Aguardando liberação' },
  { key: 'awaiting', title: 'Aguardando transporte' },
  { key: 'on-the-way', title: 'A caminho...' },
  { key: 'delivery', title: 'Entrega na máquina' },
] as const;

/** Próximo prisma vinculado a retirada + abastecimento. */
export const NEXT_PALLET_FLOW_STEPS = [
  { key: 'supply', title: 'Aguardando abastecimento' },
  { key: 'prepare', title: 'Preparo do pallet no recebimento' },
  { key: 'release', title: 'Aguardando liberação' },
  { key: 'awaiting', title: 'Aguardando transporte' },
  { key: 'on-the-way', title: 'A caminho...' },
  { key: 'deliver', title: 'Entrega na máquina' },
] as const;

/** Retirada + abastecimento: próximo prisma e depois retirada. */
/**
 * «Montagem do pallet» até o pallet ficar pronto (`preparedAt`); «Aguardando
 * liberação» enquanto a máquina ainda está em TRABALHANDO;
 * «Aguardando transporte» a partir de `transportReadyAt` (máquina em ABASTECER).
 */
export const PICKUP_WITH_REPLENISHMENT_FLOW_STEPS = [
  { key: 'supply', title: 'Montagem do pallet' },
  { key: 'release', title: 'Aguardando liberação' },
  { key: 'awaiting-deliver', title: 'Aguardando transporte' },
  { key: 'on-the-way', title: 'A caminho...' },
  { key: 'deliver', title: 'Entrega na máquina' },
  { key: 'removing', title: 'Retirada em curso' },
  { key: 'done', title: 'Entregue na expedição' },
] as const;

/** Mesmas chaves de `PICKUP_WITH_REPLENISHMENT_FLOW_STEPS`, títulos curtos (monitor TV). */
export const PICKUP_WITH_REPLENISHMENT_FLOW_STEPS_TV = [
  { key: 'supply', title: 'Montagem do pallet' },
  { key: 'release', title: 'Aguard. liberação' },
  { key: 'awaiting-deliver', title: 'Aguardando transporte' },
  { key: 'on-the-way', title: 'A caminho' },
  { key: 'deliver', title: 'Entrega' },
  { key: 'removing', title: 'Retirada' },
  { key: 'done', title: 'Expedição' },
] as const;

type ReplenishmentDeliveryStatuses = [
  FlowStepStatus,
  FlowStepStatus,
  FlowStepStatus,
  FlowStepStatus,
  FlowStepStatus,
  FlowStepStatus,
];

/** Abastecimento → preparo → liberação → aguardando → a caminho → entrega na máquina. */
function replenishmentDeliveryPhaseStatuses(
  openSupply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
): ReplenishmentDeliveryStatuses {
  const p: FlowStepStatus = 'pending';
  const d: FlowStepStatus = 'done';
  const a: FlowStepStatus = 'active';
  if (!delivery || (openSupply?.status === 'OPEN' && !delivery)) {
    return [a, p, p, p, p, p];
  }
  if (delivery.status === 'COMPLETED') return [d, d, d, d, d, d];
  if (delivery.status === 'ASSIGNED' || delivery.status === 'IN_PROGRESS') {
    return [d, d, d, d, a, p];
  }
  if (isPreparedAwaitingMachineRelease(delivery)) return [d, d, a, p, p, p];
  if (delivery.preparedAt && delivery.status === 'CREATED') {
    return [d, d, d, a, p, p];
  }
  if (delivery.acceptedBySupply) return [d, a, p, p, p, p];
  return [a, p, p, p, p, p];
}

function supplyOnlyPhaseStatuses(
  supply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
): FlowStepStatus[] {
  if (!supply || supply.status !== 'OPEN') {
    if (!delivery) {
      return ['pending', 'pending', 'pending', 'pending', 'pending', 'pending'];
    }
    const [, prepare, release, awaiting, onTheWay, deliver] =
      replenishmentDeliveryPhaseStatuses(null, delivery);
    return ['done', prepare, release, awaiting, onTheWay, deliver];
  }
  if (!delivery) {
    return ['done', 'active', 'pending', 'pending', 'pending', 'pending'];
  }
  const [, prepare, release, awaiting, onTheWay, deliver] =
    replenishmentDeliveryPhaseStatuses(supply, delivery);
  return ['done', prepare, release, awaiting, onTheWay, deliver];
}

/**
 * Etapa atualmente ativa (1-based) do fluxo único de retirada + abastecimento.
 *
 * O fluxo é SEQUENCIAL: primeiro a entrega do próximo pallet (etapas 1–5) e
 * depois a retirada do pallet atual (etapas 6–7). Na solicitação em conjunto o
 * mesmo transporte já faz a retirada logo após a entrega, então não há etapa
 * «Aguardando retirada».
 *
 * 1 Montagem do pallet · 2 Aguardando liberação (pallet pronto, máquina em
 * TRABALHANDO) · 3 Aguardando transporte (máquina em ABASTECER) · 4 A caminho... ·
 * 5 Entrega na máquina · 6 Retirada em curso · 7 Expedição
 */
export function replenishmentPickupActiveStep(
  openSupply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
  pickup: PickupTaskListItem,
): number {
  /** Lista aberta pode omitir a entrega; nested no aviso cobre status persistido. */
  const nested = openSupply?.deliveryTask;
  const effectiveStatus = delivery?.status ?? nested?.status ?? null;
  const effectiveReadyAt =
    delivery?.transportReadyAt ?? nested?.transportReadyAt ?? null;
  const effectivePreparedAt =
    delivery?.preparedAt ?? nested?.preparedAt ?? null;

  if (effectiveStatus !== 'COMPLETED') {
    if (effectiveStatus === 'ASSIGNED' || effectiveStatus === 'IN_PROGRESS') {
      return 4;
    }
    // Pallet pronto E máquina em ABASTECER → transporte pode acatar.
    if (effectiveStatus === 'CREATED' && effectiveReadyAt) return 3;
    // Pallet pronto, máquina ainda em TRABALHANDO → aguardando liberação.
    if (effectiveStatus === 'CREATED' && effectivePreparedAt) return 2;
    // Sem entrega ou em montagem.
    return 1;
  }

  // Entrega concluída: a retirada já está em curso até a expedição.
  if (pickup.status === 'COMPLETED') return 8;
  return 6;
}

export function pickupWithReplenishmentFlowStepStatuses(
  openSupply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
  pickup: PickupTaskListItem,
): FlowStepStatus[] {
  const active = replenishmentPickupActiveStep(openSupply, delivery, pickup);
  return PICKUP_WITH_REPLENISHMENT_FLOW_STEPS.map((_, index) => {
    const step = index + 1;
    if (step < active) return 'done';
    if (step === active) return 'active';
    return 'pending';
  });
}

export function pickupWithReplenishmentFlowHeadline(
  openSupply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
  pickup: PickupTaskListItem,
): string {
  const statuses = pickupWithReplenishmentFlowStepStatuses(
    openSupply,
    delivery,
    pickup,
  );
  if (statuses[0] === 'active') {
    const effective = delivery ?? openSupply?.deliveryTask ?? null;
    if (effective?.acceptedBySupply) {
      return 'O abastecimento registrou a entrega — pallet em preparo no recebimento.';
    }
  }
  const activeIdx = statuses.findIndex((s) => s === 'active');
  if (activeIdx < 0) {
    if (statuses.every((s) => s === 'done')) {
      return 'Pallet entregue na expedição.';
    }
    return 'Acompanhe o fluxo de retirada com reposição do prisma.';
  }

  const messages = [
    'Aguardando o abastecimento montar o próximo pallet.',
    AWAITING_MACHINE_RELEASE_HEADLINE,
    'Pallet pronto — aguardando o transporte buscar no recebimento.',
    'O transporte está a caminho da máquina com o próximo pallet.',
    'Pallet entregue na máquina.',
    'Próximo pallet entregue — retirada em curso até a expedição.',
    'Pallet entregue na expedição.',
  ];
  return messages[activeIdx] ?? messages[0];
}

/**
 * Aviso de abastecimento explicitamente amarrado a esta retirada
 * (`pickup.linkedSupplyRequestId`). Sem heurística por máquina/data — é a
 * mesma FK gravada no banco pelo `pickup-supply-link.service.ts` no back-end.
 * `null` = retirada avulsa, sem nenhum vínculo.
 */
export function findSupplyForPickup(
  pickup: PickupTaskListItem,
  supplyRequests: OperatorMachineSupplyRequestListItem[],
): OperatorMachineSupplyRequestListItem | null {
  if (!pickup.linkedSupplyRequestId) return null;
  return (
    supplyRequests.find((s) => s.id === pickup.linkedSupplyRequestId) ?? null
  );
}

/**
 * Entrega do próximo prisma vinculada à retirada + abastecimento desta
 * retirada específica, via `supply.deliveryTaskId` (FK gravada quando o
 * abastecedor cria a entrega). Identifica a entrega correta em qualquer
 * status — inclusive COMPLETED.
 */
export function findDeliveryForPickup(
  pickup: PickupTaskListItem,
  supplyRequests: OperatorMachineSupplyRequestListItem[],
  deliveryTasks: DeliveryTaskListItem[],
): DeliveryTaskListItem | null {
  const supply = findSupplyForPickup(pickup, supplyRequests);
  if (!supply?.deliveryTaskId) return null;
  return deliveryTasks.find((d) => d.id === supply.deliveryTaskId) ?? null;
}

/**
 * Aviso de abastecimento que originou esta entrega (`supply.deliveryTaskId`
 * apontando para ela) — usado para decidir se a entrega já aparece dentro de
 * um card "Entrega + Retirada" ou de "Aviso ao abastecimento", e não deve
 * virar card avulso de "Entrega à máquina".
 */
export function findSupplyForDeliveryTask(
  delivery: DeliveryTaskListItem,
  supplyRequests: OperatorMachineSupplyRequestListItem[],
): OperatorMachineSupplyRequestListItem | null {
  return (
    supplyRequests.find((s) => s.deliveryTaskId === delivery.id) ?? null
  );
}

/**
 * Retirada ativa (não concluída/cancelada) amarrada a este aviso de
 * abastecimento via `linkedSupplyRequestId`. Existindo, o aviso (e a entrega
 * ligada a ele) deixam de virar card avulso — passam a ser exibidos dentro do
 * único card "Entrega + Retirada" desta retirada.
 */
export function findActiveLinkedPickupForSupply(
  supply: OperatorMachineSupplyRequestListItem,
  pickupTasks: PickupTaskListItem[],
): PickupTaskListItem | null {
  return (
    pickupTasks.find(
      (p) =>
        p.linkedSupplyRequestId === supply.id &&
        !TERMINAL_PICKUP_STATUSES.has(p.status),
    ) ?? null
  );
}

export function supplyOnlyFlowStepStatuses(
  supply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
): FlowStepStatus[] {
  return supplyOnlyPhaseStatuses(supply, delivery);
}

export function supplyOnlyFlowHeadline(
  supply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
): string {
  if (supply?.status === 'OPEN' && !delivery) {
    return 'Aguardando o abastecimento montar o próximo pallet.';
  }
  if (!delivery) {
    return 'Acompanhe o aviso ao abastecimento para a próxima entrega.';
  }
  if (delivery.status === 'COMPLETED') {
    return 'Próximo pallet entregue na máquina.';
  }
  if (delivery.status === 'ASSIGNED' || delivery.status === 'IN_PROGRESS') {
    return 'O transporte está levando o próximo pallet até a máquina.';
  }
  if (!delivery.preparedAt) {
    return 'O abastecimento registrou a entrega — pallet em preparo no recebimento.';
  }
  if (isPreparedAwaitingMachineRelease(delivery)) {
    return AWAITING_MACHINE_RELEASE_HEADLINE;
  }
  return 'Pallet pronto — aguardando o transporte buscar no recebimento.';
}

export function nextPalletFlowStepStatuses(
  openSupply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
): FlowStepStatus[] {
  return [...replenishmentDeliveryPhaseStatuses(openSupply, delivery)];
}

export function nextPalletFlowHeadline(
  openSupply: OperatorMachineSupplyRequestListItem | null,
  delivery: DeliveryTaskListItem | null,
): string {
  if (openSupply?.status === 'OPEN' && !delivery) {
    return 'Próximo prisma: aguardando o abastecimento montar o pallet.';
  }
  if (!delivery) {
    return 'Próximo prisma: aguardando registro do abastecimento.';
  }
  if (delivery.status === 'COMPLETED') {
    return 'Próximo prisma atendido — entrega na máquina concluída.';
  }
  if (delivery.status === 'ASSIGNED' || delivery.status === 'IN_PROGRESS') {
    return 'Próximo prisma a caminho — transporte indo à máquina.';
  }
  if (!delivery.preparedAt) {
    return 'Próximo prisma em preparo no recebimento.';
  }
  if (isPreparedAwaitingMachineRelease(delivery)) {
    return 'Próximo prisma pronto — aguardando a máquina passar para «Abastecer».';
  }
  return 'Próximo prisma pronto — aguardando o transporte.';
}

export function findOpenReplenishmentDelivery(
  deliveryTasks: DeliveryTaskListItem[],
  machineId: string,
): DeliveryTaskListItem | null {
  const open = deliveryTasks.filter(
    (d) => d.machineId === machineId && OPEN_STATUSES.has(d.status),
  );
  if (!open.length) return null;
  return open.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  )[0];
}

/**
 * Entrega vinculada ao aviso de abastecimento (somente abastecimento).
 * Preferência pelo `deliveryTaskId` após o abastecedor cumprir o aviso.
 */
export function findDeliveryForSupplyRequest(
  deliveryTasks: DeliveryTaskListItem[],
  supply: OperatorMachineSupplyRequestListItem,
): DeliveryTaskListItem | null {
  if (supply.deliveryTaskId) {
    return (
      deliveryTasks.find((d) => d.id === supply.deliveryTaskId) ?? null
    );
  }
  if (supply.status === 'OPEN') {
    return findOpenReplenishmentDelivery(deliveryTasks, supply.machineId);
  }
  return null;
}

/** Existe retirada aberta explicitamente amarrada a um aviso de abastecimento. */
export function hasOpenPickupWithReplenishment(
  pickupTasks: PickupTaskListItem[],
): boolean {
  return pickupTasks.some(
    (p) => p.linkedSupplyRequestId != null && OPEN_STATUSES.has(p.status),
  );
}

/**
 * Retirada vinculada ao fluxo de reposição (entrega + retirada).
 *
 * Único critério: `linkedSupplyRequestId` explícito, gravado no banco pelo
 * `pickup-supply-link.service.ts` no momento da solicitação. Sem heurística
 * por máquina/data — cada retirada carrega seu próprio vínculo (ou nenhum),
 * então nunca há ambiguidade entre retiradas irmãs da mesma máquina.
 */
export function isPickupLinkedToReplenishmentFlow(
  pickup: PickupTaskListItem,
): boolean {
  return pickup.linkedSupplyRequestId != null;
}

export function hasPickupLinkedToReplenishmentFlow(
  pickupTasks: PickupTaskListItem[],
): boolean {
  return pickupTasks.some((pickup) => isPickupLinkedToReplenishmentFlow(pickup));
}
