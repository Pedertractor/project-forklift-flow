import { max, min } from "date-fns";
import {
  IsOperating,
  MachineTaskStatus,
  OperatorMachineSupplyRequestStatus,
  RoleUser,
  TypeMovimentPallet,
} from "../generated/prisma/enums.js";
import { AuthError, UserNotFoundError } from "../errors/domain-errors.js";
import { prisma } from "../lib/prisma.js";
import { userRepository } from "../repositories/user.repository.js";
import { deliveryTaskListInclude } from "../repositories/delivery-task.repository.js";
import { pickupTaskListInclude } from "../repositories/pickup-task.repository.js";
import { operatorMachineSupplyRequestListInclude } from "../repositories/operator-machine-supply-request.repository.js";
import {
  endOfOperationalDay,
  formatOperationalDateLabel,
  operationalPeakSlotIndex,
  parseOperationalIsoDate,
  startOfOperationalDay,
} from "../utils/operational-timezone.js";
import { getOperatorMovimentPalletActiveFlow } from "./operator-moviment-pallet.service.js";
import { buildMachineScopeFilter } from "./operational-dashboard-sector.js";
import {
  collectStageSamples,
  type StageDeliveryRow,
  type StageOpenSupplyRequestRow,
  type StagePickupRow,
  type StageSample,
  type StageSamples,
} from "./operational-dashboard-stages.js";
import { operatorMovimentPalletWsConnectedUserIds } from "../ws/operator-moviment-pallet-ws.hub.js";
import type { AppJwtPayload } from "../types/auth.types.js";

export interface OperationalDashboardWaitMetrics {
  avg_wait_ms: number | null;
  p95_wait_ms: number | null;
  sample_size: number;
}

export interface OperationalDashboardCounts {
  pickups: number;
  deliveries: number;
  total: number;
}

export interface OperationalDashboardPeakSlot {
  slot: string;
  pickups: number;
  deliveries: number;
}

export interface OperationalDashboardMachineRow {
  machine_id: string;
  machine_name: string;
  machine_asset_number: string | null;
  machine_pillar: string | null;
  pickups_total: number;
  deliveries_total: number;
  avg_pickup_wait_ms: number | null;
  avg_delivery_wait_ms: number | null;
  /** Montagem do pallet: aviso (ou registro) → pallet pronto. */
  avg_assembly_ms: number | null;
  /** Pallet pronto → máquina de destino liberada (ABASTECER). */
  avg_awaiting_release_ms: number | null;
  /** Disponível para o transporte → empilhadeirista/transpaleteira acatar. */
  avg_until_accept_ms: number | null;
}

/** Tempos das etapas intermediárias (ver `operational-dashboard-stages.ts`). */
export interface OperationalDashboardStageTimes {
  assembly: OperationalDashboardWaitMetrics;
  awaiting_release: OperationalDashboardWaitMetrics;
  /** Retiradas e entregas juntas. */
  until_accept: OperationalDashboardWaitMetrics;
  until_accept_pickup: OperationalDashboardWaitMetrics;
  until_accept_delivery: OperationalDashboardWaitMetrics;
}

export interface OperationalDashboardSnapshot {
  now: string;
  date: string;
  end_date: string | null;
  sector_id: string | null;
  machine_id: string | null;
  pickup_wait: OperationalDashboardWaitMetrics;
  delivery_wait: OperationalDashboardWaitMetrics;
  /** Tempo médio do operador (aceite -> conclusão) nas retiradas atribuídas. */
  operator_pickup_wait: OperationalDashboardWaitMetrics;
  /** Tempo médio do operador (aceite -> conclusão) nas entregas atribuídas. */
  operator_delivery_wait: OperationalDashboardWaitMetrics;
  stage_times: OperationalDashboardStageTimes;
  counts: OperationalDashboardCounts;
  peak_slots: OperationalDashboardPeakSlot[];
  machines: OperationalDashboardMachineRow[];
}

export interface OperationalDashboardOperatorRow {
  operator_id: string;
  operator_name: string;
  pickups_total: number;
  deliveries_total: number;
  pickups_open: number;
  deliveries_open: number;
  /** Atividades atribuídas ao operador enquanto operava empilhadeira. */
  forklift_total: number;
  /** Atividades atribuídas ao operador enquanto operava transpaleteira. */
  pallet_truck_total: number;
  avg_pickup_duration_ms: number | null;
  avg_delivery_duration_ms: number | null;
}

export interface OperationalDashboardByOperatorSnapshot {
  now: string;
  date: string;
  end_date: string | null;
  sector_id: string | null;
  type_moviment_pallet: TypeMovimentPallet | null;
  machine_id: string | null;
  operators: OperationalDashboardOperatorRow[];
}

type TaskDurationRow = {
  status: MachineTaskStatus;
  createdAt: Date;
  completedAt: Date | null;
};

type MachineMeta = { id: string; name: string; assetNumber: string | null; pillar: string | null };

type PickupRow = TaskDurationRow & StagePickupRow & {
  id: string;
  machineId: string;
  assignedAt: Date | null;
  assignedOperatorId: string | null;
  machine: { id: string; name: string; assetNumber: string | null; pillar: string | null };
};

type DeliveryRow = TaskDurationRow & StageDeliveryRow & {
  id: string;
  machineId: string;
  assignedAt: Date | null;
  assignedOperatorId: string | null;
  preparedAt: Date | null;
  machine: { id: string; name: string; assetNumber: string | null; pillar: string | null };
};

function resolveDashboardRange(options?: {
  date?: string;
  startDate?: string;
  endDate?: string;
}): { rangeStart: Date; rangeEnd: Date; labelStart: string; labelEnd: string } {
  const parsedStart =
    parseOperationalIsoDate(options?.startDate) ??
    parseOperationalIsoDate(options?.date) ??
    new Date();
  const parsedEnd = parseOperationalIsoDate(options?.endDate) ?? parsedStart;

  const rangeStartAnchor = min([parsedStart, parsedEnd]);
  const rangeEndAnchor = max([parsedStart, parsedEnd]);

  return {
    rangeStart: startOfOperationalDay(rangeStartAnchor),
    rangeEnd: endOfOperationalDay(rangeEndAnchor),
    labelStart: formatOperationalDateLabel(rangeStartAnchor),
    labelEnd: formatOperationalDateLabel(rangeEndAnchor),
  };
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index] ?? null;
}

function average(values: number[]): number | null {
  if (values.length === 0) return null;
  return Math.round(
    values.reduce((sum, value) => sum + value, 0) / values.length,
  );
}

/** Duração da tarefa: criação até conclusão; em aberto, até o instante da consulta. */
function taskCycleDurationMs(
  task: TaskDurationRow,
  referenceNow: Date,
): number {
  const start = task.createdAt.getTime();
  if (task.status === MachineTaskStatus.COMPLETED) {
    const end = task.completedAt?.getTime() ?? referenceNow.getTime();
    return Math.max(0, end - start);
  }
  return Math.max(0, referenceNow.getTime() - start);
}

/**
 * Duração da tarefa sob a ótica do operador: do momento em que ele aceitou a
 * atividade (`assignedAt`) até a conclusão; em aberto, até o instante da
 * consulta. Tarefas anteriores ao registro de `assignedAt` usam a criação como
 * início (mesmo comportamento do painel por máquina).
 */
function operatorTaskDurationMs(
  task: TaskDurationRow & { assignedAt: Date | null },
  referenceNow: Date,
): number {
  const start = (task.assignedAt ?? task.createdAt).getTime();
  if (task.status === MachineTaskStatus.COMPLETED) {
    const end = task.completedAt?.getTime() ?? referenceNow.getTime();
    return Math.max(0, end - start);
  }
  return Math.max(0, referenceNow.getTime() - start);
}

const PEAK_SLOT_MINUTES = 30;
const PEAK_SLOTS_PER_DAY = (24 * 60) / PEAK_SLOT_MINUTES;

/**
 * Picos por faixa de 30 min: só entregas/retiradas CONCLUÍDAS, posicionadas
 * no horário da conclusão (`completedAt`). Abertas, canceladas ou sem
 * `completedAt` nunca entram.
 */
function buildPeakSlots(
  completed: CompletedTaskTimes,
): OperationalDashboardPeakSlot[] {
  const slots: OperationalDashboardPeakSlot[] = [];

  for (let index = 0; index < PEAK_SLOTS_PER_DAY; index += 1) {
    const hour = Math.floor((index * PEAK_SLOT_MINUTES) / 60);
    const minute = (index * PEAK_SLOT_MINUTES) % 60;
    const slotLabel = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    slots.push({ slot: slotLabel, pickups: 0, deliveries: 0 });
  }

  for (const completedAt of completed.pickups) {
    const slot = slots[operationalPeakSlotIndex(completedAt)];
    if (slot) slot.pickups += 1;
  }

  for (const completedAt of completed.deliveries) {
    const slot = slots[operationalPeakSlotIndex(completedAt)];
    if (slot) slot.deliveries += 1;
  }

  return slots;
}

type CompletedTaskTimes = { pickups: Date[]; deliveries: Date[] };

/**
 * Horários de conclusão das entregas e retiradas concluídas no período
 * (status COMPLETED e `completedAt` dentro do intervalo). Fonte única dos
 * picos e dos totais de concluídas — os números sempre batem.
 */
async function findCompletedTaskTimes(
  rangeStart: Date,
  rangeEnd: Date,
  machineFilter: ReturnType<typeof buildMachineScopeFilter>,
): Promise<CompletedTaskTimes> {
  const where = {
    status: MachineTaskStatus.COMPLETED,
    completedAt: { gte: rangeStart, lte: rangeEnd },
    ...machineFilter,
  };
  const [pickups, deliveries] = await Promise.all([
    prisma.pickupTask.findMany({ where, select: { completedAt: true } }),
    prisma.deliveryTask.findMany({ where, select: { completedAt: true } }),
  ]);
  const times = (rows: { completedAt: Date | null }[]) =>
    rows.flatMap((row) => (row.completedAt ? [row.completedAt] : []));
  return { pickups: times(pickups), deliveries: times(deliveries) };
}

function buildWaitMetrics(values: number[]): OperationalDashboardWaitMetrics {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    avg_wait_ms: average(sorted),
    p95_wait_ms: percentile(sorted, 95),
    sample_size: sorted.length,
  };
}

type OpenSupplyRequestRow = StageOpenSupplyRequestRow & { machine: MachineMeta };

function averageByMachine(samples: StageSample[]): Map<string, number | null> {
  const grouped = new Map<string, number[]>();
  for (const sample of samples) {
    const list = grouped.get(sample.machineId) ?? [];
    list.push(sample.ms);
    grouped.set(sample.machineId, list);
  }
  return new Map(
    [...grouped.entries()].map(([machineId, values]) => [machineId, average(values)]),
  );
}

function buildMachineRows(
  pickups: PickupRow[],
  deliveries: DeliveryRow[],
  openSupplyRequests: OpenSupplyRequestRow[],
  stages: StageSamples,
  referenceNow: Date,
): OperationalDashboardMachineRow[] {
  const byMachine = new Map<
    string,
    {
      machine_name: string;
      machine_asset_number: string | null;
      machine_pillar: string | null;
      pickupWaits: number[];
      deliveryWaits: number[];
      pickups_total: number;
      deliveries_total: number;
    }
  >();

  const ensureMachine = (machineId: string, machine: MachineMeta) => {
    const existing = byMachine.get(machineId);
    if (existing) return existing;
    const created = {
      machine_name: machine.name,
      machine_asset_number: machine.assetNumber,
      machine_pillar: machine.pillar,
      pickupWaits: [] as number[],
      deliveryWaits: [] as number[],
      pickups_total: 0,
      deliveries_total: 0,
    };
    byMachine.set(machineId, created);
    return created;
  };

  for (const task of pickups) {
    const bucket = ensureMachine(task.machineId, task.machine);
    bucket.pickups_total += 1;
    bucket.pickupWaits.push(taskCycleDurationMs(task, referenceNow));
  }

  for (const task of deliveries) {
    const bucket = ensureMachine(task.machineId, task.machine);
    bucket.deliveries_total += 1;
    bucket.deliveryWaits.push(taskCycleDurationMs(task, referenceNow));
  }

  // Aviso ainda sem pallet: a máquina já está em montagem no período.
  for (const request of openSupplyRequests) {
    ensureMachine(request.machineId, request.machine);
  }

  const assemblyByMachine = averageByMachine(stages.assembly);
  const releaseByMachine = averageByMachine(stages.awaitingRelease);
  const acceptByMachine = averageByMachine([
    ...stages.acceptPickup,
    ...stages.acceptDelivery,
  ]);

  return [...byMachine.entries()]
    .map(([machine_id, row]) => ({
      machine_id,
      machine_name: row.machine_name,
      machine_asset_number: row.machine_asset_number,
      machine_pillar: row.machine_pillar,
      pickups_total: row.pickups_total,
      deliveries_total: row.deliveries_total,
      avg_pickup_wait_ms: average(row.pickupWaits),
      avg_delivery_wait_ms: average(row.deliveryWaits),
      avg_assembly_ms: assemblyByMachine.get(machine_id) ?? null,
      avg_awaiting_release_ms: releaseByMachine.get(machine_id) ?? null,
      avg_until_accept_ms: acceptByMachine.get(machine_id) ?? null,
    }))
    .sort((a, b) => a.machine_name.localeCompare(b.machine_name, "pt-BR"));
}

function stageMetrics(samples: StageSample[]): OperationalDashboardWaitMetrics {
  return buildWaitMetrics(samples.map((sample) => sample.ms));
}

function buildSnapshot(
  pickups: PickupRow[],
  deliveries: DeliveryRow[],
  openSupplyRequests: OpenSupplyRequestRow[],
  completed: CompletedTaskTimes,
  referenceNow: Date,
): Omit<
  OperationalDashboardSnapshot,
  "now" | "date" | "end_date" | "sector_id" | "machine_id"
> {
  const pickupWaits = pickups.map((task) =>
    taskCycleDurationMs(task, referenceNow),
  );

  const deliveryWaits = deliveries.map((task) =>
    taskCycleDurationMs(task, referenceNow),
  );

  const operatorPickupWaits = pickups
    .filter((task) => task.assignedOperatorId)
    .map((task) => operatorTaskDurationMs(task, referenceNow));

  const operatorDeliveryWaits = deliveries
    .filter((task) => task.assignedOperatorId)
    .map((task) => operatorTaskDurationMs(task, referenceNow));

  const pickupTotal = pickups.length;
  const deliveryTotal = deliveries.length;

  const stages = collectStageSamples(
    { deliveries, pickups, openSupplyRequests },
    referenceNow,
  );

  return {
    pickup_wait: buildWaitMetrics(pickupWaits),
    delivery_wait: buildWaitMetrics(deliveryWaits),
    operator_pickup_wait: buildWaitMetrics(operatorPickupWaits),
    operator_delivery_wait: buildWaitMetrics(operatorDeliveryWaits),
    stage_times: {
      assembly: stageMetrics(stages.assembly),
      awaiting_release: stageMetrics(stages.awaitingRelease),
      until_accept: stageMetrics([
        ...stages.acceptPickup,
        ...stages.acceptDelivery,
      ]),
      until_accept_pickup: stageMetrics(stages.acceptPickup),
      until_accept_delivery: stageMetrics(stages.acceptDelivery),
    },
    counts: {
      pickups: pickupTotal,
      deliveries: deliveryTotal,
      total: pickupTotal + deliveryTotal,
    },
    peak_slots: buildPeakSlots(completed),
    machines: buildMachineRows(
      pickups,
      deliveries,
      openSupplyRequests,
      stages,
      referenceNow,
    ),
  };
}

export async function getOperationalDashboardSnapshot(options?: {
  date?: string;
  startDate?: string;
  endDate?: string;
  machineId?: string;
  sectorId?: string | null;
}): Promise<OperationalDashboardSnapshot> {
  const referenceNow = new Date();
  const { rangeStart, rangeEnd, labelStart, labelEnd } =
    resolveDashboardRange(options);
  const machineId =
    typeof options?.machineId === "string" && options.machineId.trim() !== ""
      ? options.machineId.trim()
      : null;
  const sectorId =
    typeof options?.sectorId === "string" && options.sectorId.trim() !== ""
      ? options.sectorId.trim()
      : null;

  const machineFilter = buildMachineScopeFilter({ machineId, sectorId });

  const [pickups, deliveries, openSupplyRequests, completed] = await Promise.all([
    prisma.pickupTask.findMany({
      where: {
        createdAt: { gte: rangeStart, lte: rangeEnd },
        status: { not: MachineTaskStatus.CANCELED },
        ...machineFilter,
      },
      select: {
        id: true,
        machineId: true,
        status: true,
        createdAt: true,
        assignedAt: true,
        assignedOperatorId: true,
        completedAt: true,
        machine: { select: { id: true, name: true, assetNumber: true, pillar: true } },
        linkedSupplyRequest: {
          select: { deliveryTask: { select: { transportReadyAt: true } } },
        },
      },
    }),
    prisma.deliveryTask.findMany({
      where: {
        OR: [
          { createdAt: { gte: rangeStart, lte: rangeEnd } },
          { preparedAt: { gte: rangeStart, lte: rangeEnd } },
        ],
        status: { not: MachineTaskStatus.CANCELED },
        ...machineFilter,
      },
      select: {
        id: true,
        machineId: true,
        status: true,
        createdAt: true,
        assignedAt: true,
        assignedOperatorId: true,
        completedAt: true,
        supplyAcceptedAt: true,
        preparedAt: true,
        transportReadyAt: true,
        operatorSupplyRequest: { select: { createdAt: true } },
        machine: { select: { id: true, name: true, assetNumber: true, pillar: true } },
      },
    }),
    // Avisos do operador da máquina que o abastecedor ainda não transformou em
    // pallet: a montagem já começou a contar.
    prisma.operatorMachineSupplyRequest.findMany({
      where: {
        status: OperatorMachineSupplyRequestStatus.OPEN,
        deliveryTaskId: null,
        createdAt: { gte: rangeStart, lte: rangeEnd },
        ...machineFilter,
      },
      select: {
        machineId: true,
        createdAt: true,
        machine: { select: { id: true, name: true, assetNumber: true, pillar: true } },
      },
    }),
    findCompletedTaskTimes(rangeStart, rangeEnd, machineFilter),
  ]);

  const metrics = buildSnapshot(
    pickups,
    deliveries,
    openSupplyRequests,
    completed,
    referenceNow,
  );

  return {
    now: referenceNow.toISOString(),
    date: labelStart,
    end_date: labelStart === labelEnd ? null : labelEnd,
    sector_id: sectorId,
    machine_id: machineId,
    ...metrics,
  };
}

const openTaskStatuses: MachineTaskStatus[] = [
  MachineTaskStatus.CREATED,
  MachineTaskStatus.ASSIGNED,
  MachineTaskStatus.IN_PROGRESS,
];

function isOpenTaskStatus(status: MachineTaskStatus): boolean {
  return openTaskStatuses.includes(status);
}

function parseTypeMovimentPalletFilter(
  value?: string,
): TypeMovimentPallet | null {
  if (
    value === TypeMovimentPallet.FORKLIFT ||
    value === TypeMovimentPallet.ANY
  ) {
    return value;
  }
  return null;
}

type OperatorTaskRow = TaskDurationRow & {
  assignedAt: Date | null;
  typeMovimentPallet: TypeMovimentPallet;
  operatedWith: IsOperating | null;
  assignedOperatorId: string | null;
  assignedOperator: {
    id: string;
    name: string;
    isOperating: IsOperating | null;
  } | null;
};

/**
 * Determina o equipamento usado numa tarefa. Prioriza `operatedWith`, gravado
 * no momento do aceite (fonte de verdade por tarefa). Para tarefas antigas sem
 * esse registro, faz o fallback pelo modo atual do operador (`isOperating`) e,
 * quando ausente, infere pelo tipo da tarefa (FORKLIFT só pode ter sido feita
 * por empilhadeira).
 */
function resolveTaskEquipment(task: OperatorTaskRow): IsOperating {
  if (task.operatedWith) {
    return task.operatedWith;
  }
  if (task.assignedOperator?.isOperating) {
    return task.assignedOperator.isOperating;
  }
  return task.typeMovimentPallet === TypeMovimentPallet.FORKLIFT
    ? IsOperating.FORKLIFT
    : IsOperating.PALLET_TRUCK;
}

function buildOperatorRows(
  pickups: OperatorTaskRow[],
  deliveries: OperatorTaskRow[],
  referenceNow: Date,
): OperationalDashboardOperatorRow[] {
  const byOperator = new Map<
    string,
    {
      operator_name: string;
      pickups_total: number;
      deliveries_total: number;
      pickups_open: number;
      deliveries_open: number;
      forklift_total: number;
      pallet_truck_total: number;
      pickupDurations: number[];
      deliveryDurations: number[];
    }
  >();

  const ensureOperator = (operatorId: string, operatorName: string) => {
    const existing = byOperator.get(operatorId);
    if (existing) return existing;
    const created = {
      operator_name: operatorName,
      pickups_total: 0,
      deliveries_total: 0,
      pickups_open: 0,
      deliveries_open: 0,
      forklift_total: 0,
      pallet_truck_total: 0,
      pickupDurations: [] as number[],
      deliveryDurations: [] as number[],
    };
    byOperator.set(operatorId, created);
    return created;
  };

  const addEquipmentCount = (
    bucket: { forklift_total: number; pallet_truck_total: number },
    task: OperatorTaskRow,
  ) => {
    if (resolveTaskEquipment(task) === IsOperating.FORKLIFT) {
      bucket.forklift_total += 1;
    } else {
      bucket.pallet_truck_total += 1;
    }
  };

  for (const task of pickups) {
    if (!task.assignedOperatorId || !task.assignedOperator) continue;
    const bucket = ensureOperator(
      task.assignedOperatorId,
      task.assignedOperator.name,
    );
    bucket.pickups_total += 1;
    if (isOpenTaskStatus(task.status)) {
      bucket.pickups_open += 1;
    }
    addEquipmentCount(bucket, task);
    bucket.pickupDurations.push(operatorTaskDurationMs(task, referenceNow));
  }

  for (const task of deliveries) {
    if (!task.assignedOperatorId || !task.assignedOperator) continue;
    const bucket = ensureOperator(
      task.assignedOperatorId,
      task.assignedOperator.name,
    );
    bucket.deliveries_total += 1;
    if (isOpenTaskStatus(task.status)) {
      bucket.deliveries_open += 1;
    }
    addEquipmentCount(bucket, task);
    bucket.deliveryDurations.push(operatorTaskDurationMs(task, referenceNow));
  }

  return [...byOperator.entries()]
    .map(([operator_id, row]) => ({
      operator_id,
      operator_name: row.operator_name,
      pickups_total: row.pickups_total,
      deliveries_total: row.deliveries_total,
      pickups_open: row.pickups_open,
      deliveries_open: row.deliveries_open,
      forklift_total: row.forklift_total,
      pallet_truck_total: row.pallet_truck_total,
      avg_pickup_duration_ms: average(row.pickupDurations),
      avg_delivery_duration_ms: average(row.deliveryDurations),
    }))
    .sort((a, b) => a.operator_name.localeCompare(b.operator_name, "pt-BR"));
}

export async function getOperationalDashboardByOperator(options?: {
  date?: string;
  startDate?: string;
  endDate?: string;
  machineId?: string;
  typeMovimentPallet?: string;
  sectorId?: string | null;
}): Promise<OperationalDashboardByOperatorSnapshot> {
  const referenceNow = new Date();
  const { rangeStart, rangeEnd, labelStart, labelEnd } =
    resolveDashboardRange(options);
  const machineId =
    typeof options?.machineId === "string" && options.machineId.trim() !== ""
      ? options.machineId.trim()
      : null;
  const sectorId =
    typeof options?.sectorId === "string" && options.sectorId.trim() !== ""
      ? options.sectorId.trim()
      : null;
  const typeMovimentPallet = parseTypeMovimentPalletFilter(
    options?.typeMovimentPallet,
  );

  const machineFilter = buildMachineScopeFilter({ machineId, sectorId });
  const typeFilter = typeMovimentPallet ? { typeMovimentPallet } : {};

  const operatorSelect = {
    assignedOperatorId: true,
    assignedOperator: { select: { id: true, name: true, isOperating: true } },
    typeMovimentPallet: true,
    operatedWith: true,
    status: true,
    createdAt: true,
    assignedAt: true,
    completedAt: true,
  } as const;

  const [pickups, deliveries] = await Promise.all([
    prisma.pickupTask.findMany({
      where: {
        createdAt: { gte: rangeStart, lte: rangeEnd },
        status: { not: MachineTaskStatus.CANCELED },
        assignedOperatorId: { not: null },
        ...machineFilter,
        ...typeFilter,
      },
      select: operatorSelect,
    }),
    prisma.deliveryTask.findMany({
      where: {
        OR: [
          { createdAt: { gte: rangeStart, lte: rangeEnd } },
          { preparedAt: { gte: rangeStart, lte: rangeEnd } },
        ],
        status: { not: MachineTaskStatus.CANCELED },
        assignedOperatorId: { not: null },
        ...machineFilter,
        ...typeFilter,
      },
      select: operatorSelect,
    }),
  ]);

  return {
    now: referenceNow.toISOString(),
    date: labelStart,
    end_date: labelStart === labelEnd ? null : labelEnd,
    sector_id: sectorId,
    type_moviment_pallet: typeMovimentPallet,
    machine_id: machineId,
    operators: buildOperatorRows(pickups, deliveries, referenceNow),
  };
}

export async function getOperatorCurrentTrajectoryForDashboard(
  actor: AppJwtPayload,
  operatorUserId: string,
) {
  const trimmedOperatorId = operatorUserId.trim();
  if (!trimmedOperatorId) {
    throw new UserNotFoundError("Operador invalido.");
  }

  const operator =
    await userRepository.findUniqueByIdWithSector(trimmedOperatorId);
  if (!operator) {
    throw new UserNotFoundError("Operador nao encontrado.");
  }

  if (actor.role === RoleUser.LEADER || actor.role === RoleUser.SUPPLY_OPERATOR) {
    const leader = await userRepository.findUniqueByIdWithSector(actor.sub);
    if (!leader?.sectorId) {
      throw new AuthError("Usuario sem setor vinculado.");
    }
    if (operator.sectorId !== leader.sectorId) {
      throw new AuthError("Operador fora do setor do usuario.");
    }
  }

  return getOperatorMovimentPalletActiveFlow(trimmedOperatorId, actor.role);
}

export interface OperationalTvMonitorKpis {
  deliveries_open: number;
  pickups_open: number;
  deliveries_completed: number;
  pickups_completed: number;
  forklifts_operating: number;
  pallet_trucks_operating: number;
  avg_supply_ms: number | null;
  avg_pickup_ms: number | null;
  critical_open: number;
  pallets_at_receiving: number;
  machines_total: number;
}

export interface OperationalTvMonitorSnapshot {
  now: string;
  date: string;
  sector_id: string | null;
  kpis: OperationalTvMonitorKpis;
  peak_slots: OperationalDashboardPeakSlot[];
  /** Mesmos payloads da operação na dobra — linha do tempo idêntica. */
  delivery_tasks: unknown[];
  pickup_tasks: unknown[];
  supply_requests: unknown[];
}

export async function getOperationalTvMonitorSnapshot(options?: {
  sectorId?: string | null;
}): Promise<OperationalTvMonitorSnapshot> {
  const referenceNow = new Date();
  const { rangeStart, rangeEnd, labelStart } = resolveDashboardRange({
    startDate: formatOperationalDateLabel(referenceNow),
    endDate: formatOperationalDateLabel(referenceNow),
  });
  const sectorId =
    typeof options?.sectorId === "string" && options.sectorId.trim() !== ""
      ? options.sectorId.trim()
      : null;
  const machineFilter = buildMachineScopeFilter({ sectorId });
  const sectorUserFilter = sectorId ? { sectorId } : {};
  const connectedUserIds = operatorMovimentPalletWsConnectedUserIds();

  const [
    deliveryTasks,
    pickupTasks,
    supplyRequests,
    deliveriesOpenCount,
    supplyRequestsOpenCount,
    pickupsOpenCount,
    criticalDeliveriesOpen,
    criticalPickupsOpen,
    palletsAtReceiving,
    periodPickups,
    periodDeliveries,
    completedToday,
    forkliftsOperating,
    palletTrucksOperating,
    machinesTotal,
  ] = await Promise.all([
    prisma.deliveryTask.findMany({
      where: {
        AND: [
          machineFilter,
          {
            OR: [
              { status: { in: openTaskStatuses } },
              /**
               * Mantém entregas já concluídas no continuum entrega+retirada /
               * sugestão combinada enquanto a retirada da máquina ainda está aberta.
               */
              {
                status: MachineTaskStatus.COMPLETED,
                OR: [
                  {
                    operatorSupplyRequest: {
                      is: {
                        linkedPickupTask: {
                          status: { in: openTaskStatuses },
                        },
                      },
                    },
                  },
                  {
                    tripSuggestionAsDeliver: {
                      is: {
                        pickupTask: {
                          status: { in: openTaskStatuses },
                        },
                      },
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
      include: deliveryTaskListInclude,
      orderBy: [{ isCritical: "desc" }, { createdAt: "asc" }],
      take: 80,
    }),
    prisma.pickupTask.findMany({
      where: {
        status: { in: openTaskStatuses },
        ...machineFilter,
      },
      include: pickupTaskListInclude,
      orderBy: [{ isCritical: "desc" }, { createdAt: "asc" }],
      take: 60,
    }),
    prisma.operatorMachineSupplyRequest.findMany({
      where: {
        AND: [
          sectorId ? { machine: { sectorId } } : {},
          {
            OR: [
              { status: OperatorMachineSupplyRequestStatus.OPEN },
              {
                status: OperatorMachineSupplyRequestStatus.FULFILLED,
                deliveryTaskId: { not: null },
                OR: [
                  {
                    deliveryTask: {
                      status: { in: openTaskStatuses },
                    },
                  },
                  {
                    deliveryTask: {
                      status: MachineTaskStatus.COMPLETED,
                    },
                    linkedPickupTask: {
                      status: { in: openTaskStatuses },
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
      include: operatorMachineSupplyRequestListInclude,
      orderBy: [{ createdAt: "desc" }],
      take: 80,
    }),
    prisma.deliveryTask.count({
      where: {
        status: { in: openTaskStatuses },
        acceptedBySupply: true,
        ...machineFilter,
      },
    }),
    /**
     * Aviso ao abastecimento ainda sem tarefa de entrega (pallet em montagem):
     * a entrega já foi pedida, só não virou `DeliveryTask`. Ao registrar o
     * pallet o aviso passa a FULFILLED e a entrega entra na contagem acima —
     * sem contar duas vezes.
     */
    prisma.operatorMachineSupplyRequest.count({
      where: {
        status: OperatorMachineSupplyRequestStatus.OPEN,
        ...(sectorId ? { machine: { sectorId } } : {}),
      },
    }),
    prisma.pickupTask.count({
      where: {
        status: { in: openTaskStatuses },
        ...machineFilter,
      },
    }),
    prisma.deliveryTask.count({
      where: {
        status: { in: openTaskStatuses },
        acceptedBySupply: true,
        isCritical: true,
        ...machineFilter,
      },
    }),
    prisma.pickupTask.count({
      where: {
        status: { in: openTaskStatuses },
        isCritical: true,
        ...machineFilter,
      },
    }),
    prisma.deliveryTask.count({
      where: {
        status: {
          in: [MachineTaskStatus.CREATED, MachineTaskStatus.ASSIGNED],
        },
        acceptedBySupply: true,
        preparedAt: { not: null },
        ...machineFilter,
      },
    }),
    prisma.pickupTask.findMany({
      where: {
        createdAt: { gte: rangeStart, lte: rangeEnd },
        status: { not: MachineTaskStatus.CANCELED },
        ...machineFilter,
      },
      select: {
        id: true,
        machineId: true,
        status: true,
        createdAt: true,
        assignedAt: true,
        assignedOperatorId: true,
        completedAt: true,
        machine: {
          select: { id: true, name: true, assetNumber: true, pillar: true },
        },
      },
    }),
    prisma.deliveryTask.findMany({
      where: {
        OR: [
          { createdAt: { gte: rangeStart, lte: rangeEnd } },
          { preparedAt: { gte: rangeStart, lte: rangeEnd } },
        ],
        status: { not: MachineTaskStatus.CANCELED },
        ...machineFilter,
      },
      select: {
        id: true,
        machineId: true,
        status: true,
        createdAt: true,
        assignedAt: true,
        assignedOperatorId: true,
        completedAt: true,
        preparedAt: true,
        machine: {
          select: { id: true, name: true, assetNumber: true, pillar: true },
        },
      },
    }),
    findCompletedTaskTimes(rangeStart, rangeEnd, machineFilter),
    // Frota: só `PALLET_TRANSPORTER` com modo ativo (ADMIN/LEADER não operam)
    // e com WebSocket conectado agora (isOperating sozinho fica "preso" no banco).
    prisma.user.count({
      where: {
        isOperating: IsOperating.FORKLIFT,
        role: RoleUser.PALLET_TRANSPORTER,
        id: { in: connectedUserIds },
        ...sectorUserFilter,
      },
    }),
    prisma.user.count({
      where: {
        isOperating: IsOperating.PALLET_TRUCK,
        role: RoleUser.PALLET_TRANSPORTER,
        id: { in: connectedUserIds },
        ...sectorUserFilter,
      },
    }),
    prisma.machine.count({
      where: sectorId ? { sectorId } : {},
    }),
  ]);

  const deliveryWaits = periodDeliveries.map((task) =>
    taskCycleDurationMs(task, referenceNow),
  );
  const pickupWaits = periodPickups.map((task) =>
    taskCycleDurationMs(task, referenceNow),
  );

  return {
    now: referenceNow.toISOString(),
    date: labelStart,
    sector_id: sectorId,
    kpis: {
      deliveries_open: deliveriesOpenCount + supplyRequestsOpenCount,
      pickups_open: pickupsOpenCount,
      deliveries_completed: completedToday.deliveries.length,
      pickups_completed: completedToday.pickups.length,
      forklifts_operating: forkliftsOperating,
      pallet_trucks_operating: palletTrucksOperating,
      avg_supply_ms: average(deliveryWaits),
      avg_pickup_ms: average(pickupWaits),
      critical_open: criticalDeliveriesOpen + criticalPickupsOpen,
      pallets_at_receiving: palletsAtReceiving,
      machines_total: machinesTotal,
    },
    peak_slots: buildPeakSlots(completedToday),
    delivery_tasks: deliveryTasks,
    pickup_tasks: pickupTasks,
    supply_requests: supplyRequests,
  };
}
