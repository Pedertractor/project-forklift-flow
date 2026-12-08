import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { OPERATOR_MACHINE_TASKS_QUERY_KEY } from '@/lib/operator-machine-realtime-cache';
import { useCallback, useMemo, useState } from 'react';
import { toast } from '@/lib/toast';
import { toastApiError } from '@/lib/toast-helpers';
import { useAuthenticatedApiReady } from '@/hooks/useAuthenticatedApiReady';
import { resolveDashboardQueryDates } from '@/pages/DashboardPage/dashboard-date-utils';
import {
  createReplenishmentRequest,
  cancelReplenishmentRequest,
  fetchPendingPreparationRequests,
  fetchReplenishmentRequests,
  updateReplenishmentRequest,
} from '@/services/machine-replenishment-requests-api';
import {
  fetchMachines,
  createMachineTooling,
  deleteMachineTooling,
  fetchMachineToolings,
  updateMachineTooling,
} from '@/services/machines-api';
import { fetchMovimentPallets } from '@/services/moviment-pallets-api';
import { useAuthStore } from '@/store/auth.store';
import { hasAdminPrivileges } from '@/types/role.types';
import { buildEquipmentColumnStats } from './replenishment-equipment-status';
import type { MachineListItem } from '@/types/machine.types';
import type { ReplenishmentMovimentType } from '@/types/replenishment-moviment.types';
import type {
  PriorityLevelValue,
  ReplenishmentRequestListItem,
  RequestStatusValue,
} from '@/types/replenishment-request.types';
import { isOpenReplenishmentRequest } from '@/utils/replenishment-request-status';

function useApiReady(): boolean {
  return useAuthenticatedApiReady();
}

/** Ainda não aceita pelo transporte (inclui pallet já pronto no recebimento). */
const BEFORE_TRANSPORT_STATUSES = new Set<RequestStatusValue>([
  'CREATED',
  'AWAITING_PREPARATION',
  'PALLET_READY',
]);

function canCancelRequest(row: ReplenishmentRequestListItem): boolean {
  return BEFORE_TRANSPORT_STATUSES.has(row.status);
}

function canEditRequest(row: ReplenishmentRequestListItem): boolean {
  return BEFORE_TRANSPORT_STATUSES.has(row.status);
}

const QUEUE_STATUSES_FOR_TRANSPORT = new Set([
  'PALLET_READY',
  'IN_PROGRESS',
  'CREATED',
]);

function isWithinHistoryDateRange(
  iso: string,
  startDate: string,
  endDate: string,
): boolean {
  const timestamp = new Date(iso).getTime();
  const start = new Date(`${startDate}T00:00:00`).getTime();
  const end = new Date(`${endDate}T23:59:59.999`).getTime();
  return timestamp >= start && timestamp <= end;
}

export function useReplenishmentRequestsPage() {
  const queryClient = useQueryClient();
  const apiReady = useApiReady();
  const token = useAuthStore((s) => s.token);
  const user = useAuthStore((s) => s.user);

  const isAdmin = hasAdminPrivileges(user?.role);
  const machinesScopeKey = isAdmin ? 'all' : (user?.sectorId ?? '');

  const machinesQuery = useQuery({
    queryKey: ['machines', machinesScopeKey],
    queryFn: () =>
      fetchMachines({
        ...(isAdmin ? {} : { sectorId: user?.sectorId ?? undefined }),
      }),
    enabled: apiReady,
  });

  const machinesForSelect: MachineListItem[] = machinesQuery.data ?? [];

  const [statusFilter, setStatusFilter] = useState('');
  const [onlyMySector, setOnlyMySector] = useState(!isAdmin);

  const listQuery = useQuery({
    queryKey: ['machine-replenishment-requests', statusFilter],
    queryFn: () =>
      fetchReplenishmentRequests({
        ...(statusFilter.trim() !== '' ? { status: statusFilter } : {}),
      }),
    enabled: apiReady,
  });

  const hasSector = isAdmin || Boolean(user?.sectorId);

  const pendingPreparationQuery = useQuery({
    queryKey: ['replenishment', 'pending-preparation'],
    queryFn: fetchPendingPreparationRequests,
    enabled: apiReady && hasSector,
  });

  const pendingPreparationCount = useMemo(() => {
    const data = pendingPreparationQuery.data;
    if (!data) {
      return 0;
    }
    return data.operatorSupplyRequests.length;
  }, [pendingPreparationQuery.data]);

  const visibleRequests = useMemo(() => {
    const rows = listQuery.data ?? [];
    if (onlyMySector && user?.sectorId) {
      return rows.filter((r) => r.destination.sector.id === user.sectorId);
    }
    return rows;
  }, [listQuery.data, onlyMySector, user?.sectorId]);

  const openRequests = useMemo(
    () => visibleRequests.filter(isOpenReplenishmentRequest),
    [visibleRequests],
  );

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyDates, setHistoryDates] = useState<Date[]>([]);

  const historyRequests = useMemo(() => {
    const sorted = [...visibleRequests].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
    if (historyDates.length === 0) {
      return sorted;
    }
    const { startDate, endDate } = resolveDashboardQueryDates(historyDates);
    return sorted.filter((row) =>
      isWithinHistoryDateRange(row.createdAt, startDate, endDate),
    );
  }, [visibleRequests, historyDates]);

  const closeHistory = useCallback(() => {
    setHistoryOpen(false);
    setHistoryDates([]);
  }, []);

  // Abastecedor/líder: sempre o próprio setor.
  // Admin: todos, ou só o setor se «apenas meu setor» estiver marcado.
  const equipmentSectorId = isAdmin
    ? onlyMySector && user?.sectorId
      ? user.sectorId
      : undefined
    : (user?.sectorId ?? undefined);

  const equipmentQuery = useQuery({
    queryKey: [
      'sector-transport-operators',
      'replenishment-sidebar',
      equipmentSectorId ?? 'all',
    ],
    queryFn: () =>
      fetchMovimentPallets({
        ...(equipmentSectorId ? { sectorId: equipmentSectorId } : {}),
        includeTaskAvailability: true,
      }),
    enabled: apiReady && (isAdmin || Boolean(user?.sectorId)),
    refetchInterval: 15_000,
  });

  const sectorEquipment = equipmentQuery.data ?? [];

  const forklifts = useMemo(
    () => sectorEquipment.filter((p) => p.type === 'FORKLIFT'),
    [sectorEquipment],
  );

  const palletTrucks = useMemo(
    () => sectorEquipment.filter((p) => p.type === 'PALLET_TRUCK'),
    [sectorEquipment],
  );

  const queueByType = useMemo(() => {
    let forklift = 0;
    let palletTruck = 0;
    for (const row of openRequests) {
      if (!QUEUE_STATUSES_FOR_TRANSPORT.has(row.status)) continue;
      if (
        row.typeMovimentPallet === 'FORKLIFT' ||
        row.typeMovimentPallet === 'ANY'
      ) {
        forklift += 1;
      }
      if (row.typeMovimentPallet === 'ANY') {
        palletTruck += 1;
      }
    }
    return { forklift, palletTruck };
  }, [openRequests]);

  const forkliftStats = useMemo(
    () => buildEquipmentColumnStats(forklifts, queueByType.forklift),
    [forklifts, queueByType.forklift],
  );

  const palletTruckStats = useMemo(
    () => buildEquipmentColumnStats(palletTrucks, queueByType.palletTruck),
    [palletTrucks, queueByType.palletTruck],
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [editRow, setEditRow] = useState<ReplenishmentRequestListItem | null>(
    null,
  );
  const [cancelRow, setCancelRow] =
    useState<ReplenishmentRequestListItem | null>(null);
  const [detailRow, setDetailRow] =
    useState<ReplenishmentRequestListItem | null>(null);

  const [destinationId, setDestinationId] = useState('');
  const [movementCube, setMovementCube] = useState('');
  const [typeMovimentPallet, setTypeMovimentPallet] =
    useState<ReplenishmentMovimentType>('FORKLIFT');
  const [priorityLevel, setPriorityLevel] =
    useState<PriorityLevelValue>('NORMAL');
  const [isCritical, setIsCritical] = useState(false);

  const toolingsQuery = useQuery({
    queryKey: ['machines', destinationId, 'toolings'],
    queryFn: () => fetchMachineToolings(destinationId),
    enabled: apiReady && createOpen && destinationId.trim() !== '',
  });

  const invalidateToolings = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: ['machines', destinationId, 'toolings'],
    });
  }, [destinationId, queryClient]);

  const createToolingMut = useMutation({
    mutationFn: (name: string) => createMachineTooling(destinationId, name),
    onSuccess: () => {
      invalidateToolings();
      toast.success('Ferramental cadastrado.');
    },
    onError: toastApiError,
  });

  const updateToolingMut = useMutation({
    mutationFn: ({ toolingId, name }: { toolingId: string; name: string }) =>
      updateMachineTooling(destinationId, toolingId, name),
    onSuccess: () => {
      invalidateToolings();
      toast.success('Ferramental atualizado.');
    },
    onError: toastApiError,
  });

  const deleteToolingMut = useMutation({
    mutationFn: (toolingId: string) =>
      deleteMachineTooling(destinationId, toolingId),
    onSuccess: () => {
      invalidateToolings();
      toast.success('Ferramental removido.');
    },
    onError: toastApiError,
  });

  const resetForm = useCallback(() => {
    setDestinationId('');
    setMovementCube('');
    setTypeMovimentPallet('FORKLIFT');
    setPriorityLevel('NORMAL');
    setIsCritical(false);
  }, []);

  const openCreate = () => {
    resetForm();
    if (machinesForSelect.length === 1) {
      setDestinationId(machinesForSelect[0].id);
    }
    setCreateOpen(true);
  };

  const openEdit = (row: ReplenishmentRequestListItem) => {
    setDestinationId(row.destinationId);
    setMovementCube(row.movementCube);
    setTypeMovimentPallet(row.typeMovimentPallet);
    setPriorityLevel(row.priorityLevel);
    setIsCritical(
      row.priorityLevel === 'VERY_HIGH' || row.priorityLevel === 'HIGH',
    );
    setEditRow(row);
  };

  const createMut = useMutation({
    mutationFn: async () => {
      if (!destinationId.trim()) {
        throw new Error('Selecione a máquina de destino.');
      }
      const cube = movementCube.trim();
      if (!cube) {
        throw new Error('Informe o código do prisma / pallet.');
      }
      return createReplenishmentRequest({
        destinationId: destinationId.trim(),
        movementCube: cube,
        typeMovimentPallet: typeMovimentPallet,
        isCritical,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['machine-replenishment-requests'],
      });
      void queryClient.invalidateQueries({
        queryKey: ['replenishment', 'pending-preparation'],
      });
      void queryClient.invalidateQueries({
        queryKey: [...OPERATOR_MACHINE_TASKS_QUERY_KEY],
      });
      void queryClient.invalidateQueries({
        queryKey: ['sector-transport-operators'],
      });
      setCreateOpen(false);
      resetForm();
      toast.success('Solicitação criada.');
    },
    onError: toastApiError,
  });

  const updateMut = useMutation({
    mutationFn: async () => {
      if (!editRow) {
        throw new Error('Sem registro.');
      }
      const cube = movementCube.trim();
      if (!cube) {
        throw new Error('Informe o código do prisma / pallet.');
      }
      if (!destinationId.trim()) {
        throw new Error('Selecione a máquina de destino.');
      }
      return updateReplenishmentRequest(editRow.id, {
        destinationId: destinationId.trim(),
        movementCube: cube,
        typeMovimentPallet: typeMovimentPallet,
        priorityLevel: isCritical ? 'VERY_HIGH' : 'NORMAL',
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['machine-replenishment-requests'],
      });
      void queryClient.invalidateQueries({
        queryKey: ['replenishment', 'pending-preparation'],
      });
      void queryClient.invalidateQueries({
        queryKey: [...OPERATOR_MACHINE_TASKS_QUERY_KEY],
      });
      setEditRow(null);
      resetForm();
      toast.success('Solicitação atualizada.');
    },
    onError: toastApiError,
  });

  const cancelMut = useMutation({
    mutationFn: async (id: string) => cancelReplenishmentRequest(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ['machine-replenishment-requests'],
      });
      void queryClient.invalidateQueries({
        queryKey: ['replenishment', 'pending-preparation'],
      });
      void queryClient.invalidateQueries({
        queryKey: [...OPERATOR_MACHINE_TASKS_QUERY_KEY],
      });
      setCancelRow(null);
      toast.success('Solicitação cancelada.');
    },
    onError: toastApiError,
  });

  const busy =
    createMut.isPending ||
    updateMut.isPending ||
    cancelMut.isPending ||
    createToolingMut.isPending ||
    updateToolingMut.isPending ||
    deleteToolingMut.isPending;
  const createError =
    createMut.error instanceof Error ? createMut.error.message : null;
  const updateError =
    updateMut.error instanceof Error ? updateMut.error.message : null;

  const machinesEmpty =
    apiReady && machinesQuery.isSuccess && machinesForSelect.length === 0;

  return {
    apiReady,
    token,
    user,
    statusFilter,
    setStatusFilter,
    onlyMySector,
    setOnlyMySector,
    listQuery,
    pendingPreparationCount,
    visibleRequests,
    openRequests,
    historyOpen,
    setHistoryOpen,
    closeHistory,
    historyDates,
    setHistoryDates,
    historyRequests,
    forklifts,
    palletTrucks,
    forkliftStats,
    palletTruckStats,
    equipmentQuery,
    machinesQuery,
    machinesForSelect,
    machinesEmpty,
    createOpen,
    setCreateOpen,
    editRow,
    setEditRow,
    cancelRow,
    setCancelRow,
    detailRow,
    setDetailRow,
    destinationId,
    setDestinationId,
    movementCube,
    setMovementCube,
    typeMovimentPallet,
    setTypeMovimentPallet,
    priorityLevel,
    setPriorityLevel,
    isCritical,
    setIsCritical,
    toolings: toolingsQuery.data ?? [],
    toolingsLoading: toolingsQuery.isLoading,
    createTooling: async (name: string) => {
      await createToolingMut.mutateAsync(name);
    },
    createToolingPending: createToolingMut.isPending,
    updateTooling: async (toolingId: string, name: string) => {
      await updateToolingMut.mutateAsync({ toolingId, name });
    },
    updateToolingPendingId: updateToolingMut.isPending
      ? (updateToolingMut.variables?.toolingId ?? null)
      : null,
    deleteTooling: async (toolingId: string) => {
      await deleteToolingMut.mutateAsync(toolingId);
    },
    deleteToolingPendingId: deleteToolingMut.isPending
      ? (deleteToolingMut.variables ?? null)
      : null,
    openCreate,
    openEdit,
    createMut,
    updateMut,
    cancelMut,
    busy,
    createError,
    updateError,
    canCancelRequest,
    canEditRequest,
  };
}

export type ReplenishmentRequestsPageViewModel = ReturnType<
  typeof useReplenishmentRequestsPage
>;
