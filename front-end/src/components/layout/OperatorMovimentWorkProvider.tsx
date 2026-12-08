import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  OPERATOR_MOVIMENT_MY_TASKS_PATH,
  OPERATOR_MOVIMENT_TASKS_QUEUE_LEGACY_PATH,
  OPERATOR_MOVIMENT_TASKS_QUEUE_PATH,
} from '@/constants/operator-moviment-routes';
import { ENV } from '@/constants/env';
import { resyncRealtimeOperatorQueries } from '@/lib/network-resync';
import { OPERATOR_MY_TASKS_QUERY_KEY } from '@/lib/operator-moviment-after-accept';
import {
  parseOperatorMovimentWsMessage,
  resolveOperatorMovimentWsUrl,
  wsEventMatchesMachineOperator,
  wsEventMatchesMovimentOperator,
  wsEventMatchesSubscriber,
} from '@/lib/operator-moviment-ws';
import {
  OPERATOR_REPLENISHMENT_QUEUE_QUERY_KEY,
  OPERATOR_TRIP_SUGGESTIONS_QUERY_KEY,
  SUPPLY_PENDING_OPERATOR_REQUESTS_QUERY_KEY,
  SUPPLY_PENDING_PREPARATION_QUERY_KEY,
  SUPPLY_REPLENISHMENT_REQUESTS_QUERY_KEY,
  SUPPLY_MACHINE_STATUS_QUERY_KEY,
  shouldInvalidateMyMovimentTasks,
  shouldInvalidateReplenishmentQueue,
  shouldInvalidateSupplyReplenishmentPage,
  shouldInvalidateTripSuggestions,
  shouldInvalidateMachineToolings,
  WS_INVALIDATE_DEBOUNCE_MS,
} from '@/lib/operator-moviment-ws-invalidation';
import { toast } from '@/lib/toast';
import {
  fetchOperatorMyMovimentPallet,
  fetchOperatorMyTasks,
  fetchOperatorTripSuggestions,
} from '@/services/operator-moviment-pallet-api';
import { useLoopingAlertSound } from '@/hooks/useLoopingAlertSound';
import { fetchOperatorMyMachine } from '@/services/operator-machine-api';
import {
  applyMachineOperatorWsEvent,
  OPERATOR_MACHINE_MY_MACHINE_QUERY_KEY,
  patchMachineProductionStatusInCache,
  refetchOperatorMyMachine,
  refetchOperatorMachineTasks,
  resolveBoundMachineIdFromCache,
} from '@/lib/operator-machine-realtime-cache';
import { hasRecentOperatorMachineInitiatedChange } from '@/lib/operator-machine-self-unbind';
import { useAuthStore } from '@/store/auth.store';
import {
  MACHINE_DOMAIN_ROLES,
  MOVIMENT_OPERATOR_ROLES,
  OPERATOR_MACHINE_ROLES,
  SUPERVISION_ROLES,
  hasAdminPrivileges,
  type AppRole,
} from '@/types/role.types';
import type { IsOperatingMode } from '@/types/operator-moviment-pallet.types';
import type { OperatorMovimentWsEvent } from '@/types/operator-moviment-ws.types';
import { countOpenMovimentTasksForOperator } from '@/utils/operator-moviment-work';
import { replenishmentMovimentTypesForOperatingMode } from '@/utils/operator-moviment-role';

function isMovimentOperatorRole(role: string | undefined): boolean {
  return (
    role !== undefined &&
    (MOVIMENT_OPERATOR_ROLES as readonly AppRole[]).includes(role as AppRole)
  );
}

function isMachineOperatorRole(role: string | undefined): boolean {
  return (
    role !== undefined &&
    (OPERATOR_MACHINE_ROLES as readonly AppRole[]).includes(role as AppRole)
  );
}

function isSupplyReplenishmentRole(role: string | undefined): boolean {
  return (
    role !== undefined &&
    (MACHINE_DOMAIN_ROLES as readonly AppRole[]).includes(role as AppRole)
  );
}

function isMachineCadastroRole(role: string | undefined): boolean {
  if (!role) {
    return false;
  }
  const r = role as AppRole;
  return (
    (MACHINE_DOMAIN_ROLES as readonly AppRole[]).includes(r) ||
    (SUPERVISION_ROLES as readonly AppRole[]).includes(r)
  );
}

export interface OperatorMovimentWorkContextValue {
  enabled: boolean;
  incompleteTaskCount: number;
  isLoadingTasks: boolean;
  wsConnected: boolean;
  refetchMyTasks: () => Promise<void>;
  invalidateOperatorQueues: () => Promise<void>;
}

const defaultValue: OperatorMovimentWorkContextValue = {
  enabled: false,
  incompleteTaskCount: 0,
  isLoadingTasks: false,
  wsConnected: false,
  refetchMyTasks: async () => {},
  invalidateOperatorQueues: async () => {},
};

const OperatorMovimentWorkContext =
  createContext<OperatorMovimentWorkContextValue>(defaultValue);

export function useOperatorMovimentWork(): OperatorMovimentWorkContextValue {
  return useContext(OperatorMovimentWorkContext);
}

const WS_RECONNECT_MS = 5_000;

export function OperatorMovimentWorkProvider({
  children,
}: {
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const token = useAuthStore((s) => s.token);
  const syncSessionFromProfile = useAuthStore((s) => s.syncSessionFromProfile);
  const location = useLocation();
  const navigate = useNavigate();
  const wsRef = useRef<WebSocket | null>(null);
  const forceWsReconnectRef = useRef<(() => void) | null>(null);
  const shouldResyncAfterWsOpenRef = useRef(false);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tripSuggestionsInvalidateTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const replenishmentQueueInvalidateTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const supplyReplenishmentInvalidateTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const myTasksInvalidateTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const machineCadastroInvalidateTimerRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);
  const isMovimentOperator = isMovimentOperatorRole(user?.role);
  const isMachineOperator = isMachineOperatorRole(user?.role);
  const isMachineCadastro = isMachineCadastroRole(user?.role);
  const isSupplyReplenishment = isSupplyReplenishmentRole(user?.role);
  /** ADMIN/SUPERADMIN recebem eventos de todos os setores. */
  const wsSectorId = hasAdminPrivileges(user?.role)
    ? undefined
    : user?.sectorId;
  const realtimeEnabled = Boolean(
    ENV.API_URL &&
      token &&
      (isMovimentOperator ||
        isMachineOperator ||
        isMachineCadastro ||
        isSupplyReplenishment),
  );
  const myPalletQuery = useQuery({
    queryKey: ['operator-moviment', 'my-pallet'],
    queryFn: fetchOperatorMyMovimentPallet,
    enabled: realtimeEnabled && isMovimentOperator,
    staleTime: 0,
  });

  const operatingMode =
    user?.isOperating ??
    (myPalletQuery.data?.type as IsOperatingMode | undefined) ??
    null;

  const allowedMovimentTypes = useMemo(
    () => replenishmentMovimentTypesForOperatingMode(operatingMode),
    [operatingMode],
  );

  useEffect(() => {
    const palletType = myPalletQuery.data?.type as IsOperatingMode | undefined;
    if (!palletType || !user || user.isOperating != null) {
      return;
    }
    syncSessionFromProfile(
      { ...user, isOperating: palletType },
      useAuthStore.getState().requiresPasswordChange,
    );
  }, [myPalletQuery.data?.type, syncSessionFromProfile, user]);

  const myMachineQuery = useQuery({
    queryKey: [...OPERATOR_MACHINE_MY_MACHINE_QUERY_KEY],
    queryFn: fetchOperatorMyMachine,
    enabled: realtimeEnabled && isMachineOperator,
    staleTime: 0,
    refetchOnWindowFocus: true,
  });

  const myTasksQuery = useQuery({
    queryKey: ['operator-moviment', 'my-tasks'],
    queryFn: fetchOperatorMyTasks,
    enabled:
      realtimeEnabled && isMovimentOperator && Boolean(operatingMode),
    staleTime: 0,
    refetchInterval: realtimeEnabled && isMovimentOperator ? 45_000 : false,
    refetchOnWindowFocus: true,
  });

  const incompleteTaskCount = useMemo(
    () =>
      countOpenMovimentTasksForOperator(myTasksQuery.data ?? [], user?.id),
    [myTasksQuery.data, user?.id],
  );

  /** Operador livre (sem tarefa em aberto) com modo de operação definido. */
  const isFreeMovimentOperator =
    realtimeEnabled &&
    isMovimentOperator &&
    Boolean(operatingMode) &&
    myTasksQuery.isSuccess &&
    incompleteTaskCount === 0;

  // Mesma chave da fila: o WS já invalida quando chega solicitação nova.
  const tripSuggestionsQuery = useQuery({
    queryKey: [...OPERATOR_TRIP_SUGGESTIONS_QUERY_KEY],
    queryFn: fetchOperatorTripSuggestions,
    enabled: isFreeMovimentOperator,
    staleTime: 0,
    refetchInterval: isFreeMovimentOperator ? 30_000 : false,
  });

  const acceptableRequestCount = isFreeMovimentOperator
    ? (tripSuggestionsQuery.data?.suggestions.length ?? 0) +
      (tripSuggestionsQuery.data?.standalonePickupTasks.length ?? 0) +
      (tripSuggestionsQuery.data?.standaloneDeliverTasks.length ?? 0)
    : 0;

  // Som de nova solicitação repetindo até o operador aceitar uma atividade
  // (ou até a fila esvaziar, ex.: outro operador aceitou).
  useLoopingAlertSound(
    '/fork-nova-solicitacao.mp3',
    acceptableRequestCount > 0,
  );

  const refreshRealtimeData = useCallback(async () => {
    await resyncRealtimeOperatorQueries(queryClient);
  }, [queryClient]);

  const invalidateOperatorQueues = refreshRealtimeData;

  const scheduleDebouncedInvalidate = useCallback(
    (
      timerRef: MutableRefObject<ReturnType<typeof setTimeout> | null>,
      queryKey: readonly unknown[],
    ) => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void queryClient.invalidateQueries({ queryKey });
      }, WS_INVALIDATE_DEBOUNCE_MS);
    },
    [queryClient],
  );

  const invalidateSupplyReplenishmentPage = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: [...SUPPLY_REPLENISHMENT_REQUESTS_QUERY_KEY],
    });
    void queryClient.invalidateQueries({
      queryKey: [...SUPPLY_PENDING_PREPARATION_QUERY_KEY],
    });
    void queryClient.invalidateQueries({
      queryKey: [...SUPPLY_PENDING_OPERATOR_REQUESTS_QUERY_KEY],
    });
    void queryClient.invalidateQueries({
      queryKey: [...SUPPLY_MACHINE_STATUS_QUERY_KEY],
    });
    void queryClient.invalidateQueries({
      queryKey: ['sector-transport-operators'],
    });
    void queryClient.invalidateQueries({
      queryKey: ['operational-dashboard-tv-monitor'],
    });
  }, [queryClient]);

  const scheduleSupplyReplenishmentInvalidate = useCallback(() => {
    if (supplyReplenishmentInvalidateTimerRef.current) {
      clearTimeout(supplyReplenishmentInvalidateTimerRef.current);
    }
    supplyReplenishmentInvalidateTimerRef.current = setTimeout(() => {
      supplyReplenishmentInvalidateTimerRef.current = null;
      invalidateSupplyReplenishmentPage();
    }, WS_INVALIDATE_DEBOUNCE_MS);
  }, [invalidateSupplyReplenishmentPage]);

  const refetchMyTasks = useCallback(async () => {
    await queryClient.invalidateQueries({
      queryKey: ['operator-moviment', 'my-tasks'],
    });
  }, [queryClient]);

  const resolveBoundMachineId = useCallback((): string | null => {
    return (
      myMachineQuery.data?.id ??
      resolveBoundMachineIdFromCache(queryClient)
    );
  }, [myMachineQuery.data?.id, queryClient]);

  const handleWsEvent = useCallback(
    (event: OperatorMovimentWsEvent) => {
      const boundMachineId = resolveBoundMachineId();
      if (
        !wsEventMatchesSubscriber(event, {
          sectorId: wsSectorId,
          userId: user?.id,
          boundMachineId,
          operatorSectorId: wsSectorId,
          allowedMovimentTypes,
          isMovimentOperator,
          isMachineOperator,
          isMachineCadastro,
          isSupplyReplenishment,
        })
      ) {
        return;
      }

      if (
        event.type === 'machine_production_status_updated' &&
        isMachineOperator &&
        'machineId' in event &&
        'productionStatus' in event &&
        wsEventMatchesMachineOperator(
          event,
          user?.id,
          boundMachineId,
          wsSectorId,
        )
      ) {
        patchMachineProductionStatusInCache(queryClient, event);
        void queryClient.invalidateQueries({
          queryKey: [...OPERATOR_MACHINE_MY_MACHINE_QUERY_KEY],
        });
        refetchOperatorMyMachine(queryClient);
      }

      if (
        isSupplyReplenishment &&
        shouldInvalidateSupplyReplenishmentPage(event)
      ) {
        scheduleSupplyReplenishmentInvalidate();
        if (
          event.type === 'operator_supply_request_created' &&
          user?.role === 'SUPPLY_OPERATOR'
        ) {
          toast.success('Nova solicitação de reposição na dobra.');
        }
      }

      if (
        isSupplyReplenishment &&
        (event.type === 'pickup_task_updated' ||
          event.type === 'trip_suggestions_updated')
      ) {
        // Mesmo lote com debounce (inclui o monitor TV): a rajada de eventos de
        // uma ação vira um único refetch, não um por evento.
        scheduleSupplyReplenishmentInvalidate();
      }

      if (shouldInvalidateMachineToolings(event) && 'machineId' in event) {
        void queryClient.invalidateQueries({
          queryKey: ['machines', event.machineId, 'toolings'],
        });
        void queryClient.invalidateQueries({
          queryKey: ['operator-machine', 'toolings'],
        });
      }

      const movimentSectorMatch =
        isMovimentOperator &&
        wsEventMatchesMovimentOperator(
          event,
          wsSectorId,
          allowedMovimentTypes,
        );

      if (movimentSectorMatch) {
        if (
          event.type === 'pickup_task_updated' &&
          'reason' in event &&
          event.assignedOperatorId &&
          event.assignedOperatorId === user?.id
        ) {
          const machineLabel =
            typeof event.machineName === 'string' && event.machineName.trim()
              ? event.machineName.trim()
              : 'a máquina';
          if (event.reason === 'joined_active_delivery') {
            toast.success(
              `O operador da máquina solicitou retirada em conjunto (${machineLabel}).`,
              { id: `pickup-joined-${event.taskId}` },
            );
          }
        }

        if (shouldInvalidateTripSuggestions(event)) {
          scheduleDebouncedInvalidate(
            tripSuggestionsInvalidateTimerRef,
            OPERATOR_TRIP_SUGGESTIONS_QUERY_KEY,
          );
        }
        if (shouldInvalidateReplenishmentQueue(event)) {
          scheduleDebouncedInvalidate(
            replenishmentQueueInvalidateTimerRef,
            OPERATOR_REPLENISHMENT_QUEUE_QUERY_KEY,
          );
        }
        if (shouldInvalidateMyMovimentTasks(event)) {
          // Uma ação gera 2–3 eventos em rajada: agrupa num único refetch.
          // `my-pallet` (equipamento vinculado) não muda com eventos de tarefa.
          scheduleDebouncedInvalidate(
            myTasksInvalidateTimerRef,
            OPERATOR_MY_TASKS_QUERY_KEY,
          );
        }
      } else if (isMachineOperator) {
        if (
          (event.type === 'pickup_task_updated' ||
            event.type === 'delivery_task_updated') &&
          'taskId' in event &&
          'status' in event
        ) {
          const patched = applyMachineOperatorWsEvent(queryClient, event);
          // O evento traz só o status; no aceite (ASSIGNED) busca o restante —
          // quem aceitou e com qual equipamento — para o card do solicitante.
          if (!patched || event.status === 'ASSIGNED') {
            refetchOperatorMachineTasks(queryClient);
          }
        } else if (event.type === 'machine_operator_updated') {
          void queryClient.invalidateQueries({ queryKey: ['operator-machine'] });
          refetchOperatorMachineTasks(queryClient);
        }
      } else if (isMachineCadastro) {
        // Só eventos de máquina (operador vinculado, status, ferramental) chegam
        // aqui: atualiza as telas de máquina, não todas as consultas abertas.
        // Status das máquinas e monitor TV já vêm no lote do abastecimento
        // (todo perfil de cadastro também é de abastecimento).
        if (machineCadastroInvalidateTimerRef.current) {
          clearTimeout(machineCadastroInvalidateTimerRef.current);
        }
        machineCadastroInvalidateTimerRef.current = setTimeout(() => {
          machineCadastroInvalidateTimerRef.current = null;
          void queryClient.invalidateQueries({ queryKey: ['machines'] });
          void queryClient.invalidateQueries({ queryKey: ['operator-machine'] });
        }, WS_INVALIDATE_DEBOUNCE_MS);
      }

      if (
        event.type === 'machine_operator_updated' &&
        isMachineOperator &&
        'affectedUserId' in event &&
        event.affectedUserId === user?.id &&
        event.operatorUserId === null &&
        user?.id &&
        !hasRecentOperatorMachineInitiatedChange(user.id)
      ) {
        toast.success(
          'Um gestor desvinculou você desta máquina. Selecione outra máquina para continuar.',
          { id: `manager-unbind-${user.id}` },
        );
      }
    },
    [
      allowedMovimentTypes,
      isMachineCadastro,
      isMachineOperator,
      isMovimentOperator,
      isSupplyReplenishment,
      queryClient,
      scheduleDebouncedInvalidate,
      scheduleSupplyReplenishmentInvalidate,
      resolveBoundMachineId,
      user?.id,
      user?.role,
      wsSectorId,
    ],
  );

  const [wsConnected, setWsConnected] = useState(false);

  useEffect(() => {
    if (!realtimeEnabled || !token) {
      return;
    }

    const resolvedWsUrl = resolveOperatorMovimentWsUrl(token);
    if (!resolvedWsUrl) {
      return;
    }
    const wsUrl: string = resolvedWsUrl;

    let cancelled = false;

    function scheduleReconnect() {
      if (cancelled || reconnectTimerRef.current) {
        return;
      }
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        connect();
      }, WS_RECONNECT_MS);
    }

    function connect() {
      if (cancelled) {
        return;
      }
      const socket = new WebSocket(wsUrl);
      wsRef.current = socket;

      socket.onopen = () => {
        if (!cancelled) {
          setWsConnected(true);
          if (shouldResyncAfterWsOpenRef.current) {
            shouldResyncAfterWsOpenRef.current = false;
            void resyncRealtimeOperatorQueries(queryClient);
          }
        }
      };

      socket.onmessage = (messageEvent) => {
        const parsed = parseOperatorMovimentWsMessage(
          String(messageEvent.data),
        );
        if (parsed) {
          handleWsEvent(parsed);
        }
      };

      socket.onclose = () => {
        setWsConnected(false);
        shouldResyncAfterWsOpenRef.current = true;
        wsRef.current = null;
        if (!cancelled) {
          scheduleReconnect();
        }
      };

      socket.onerror = () => {
        socket.close();
      };
    }

    function forceReconnect() {
      if (cancelled) {
        return;
      }
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      const current = wsRef.current;
      if (current) {
        current.onclose = null;
        current.onerror = null;
        current.close();
        wsRef.current = null;
      }
      shouldResyncAfterWsOpenRef.current = true;
      connect();
    }

    forceWsReconnectRef.current = forceReconnect;
    connect();

    return () => {
      cancelled = true;
      forceWsReconnectRef.current = null;
      setWsConnected(false);
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (tripSuggestionsInvalidateTimerRef.current) {
        clearTimeout(tripSuggestionsInvalidateTimerRef.current);
        tripSuggestionsInvalidateTimerRef.current = null;
      }
      if (replenishmentQueueInvalidateTimerRef.current) {
        clearTimeout(replenishmentQueueInvalidateTimerRef.current);
        replenishmentQueueInvalidateTimerRef.current = null;
      }
      if (supplyReplenishmentInvalidateTimerRef.current) {
        clearTimeout(supplyReplenishmentInvalidateTimerRef.current);
        supplyReplenishmentInvalidateTimerRef.current = null;
      }
      if (myTasksInvalidateTimerRef.current) {
        clearTimeout(myTasksInvalidateTimerRef.current);
        myTasksInvalidateTimerRef.current = null;
      }
      if (machineCadastroInvalidateTimerRef.current) {
        clearTimeout(machineCadastroInvalidateTimerRef.current);
        machineCadastroInvalidateTimerRef.current = null;
      }
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [realtimeEnabled, token, handleWsEvent, queryClient]);

  useEffect(() => {
    if (!realtimeEnabled) {
      return;
    }

    const onOnline = () => {
      shouldResyncAfterWsOpenRef.current = true;
      void resyncRealtimeOperatorQueries(queryClient);
      forceWsReconnectRef.current?.();
    };

    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [realtimeEnabled, queryClient]);

  useEffect(() => {
    if (!realtimeEnabled || !isMovimentOperator || !myTasksQuery.isSuccess) {
      return;
    }
    if (incompleteTaskCount === 0) {
      return;
    }
    const onTasksQueue =
      location.pathname === OPERATOR_MOVIMENT_TASKS_QUEUE_PATH ||
      location.pathname === OPERATOR_MOVIMENT_TASKS_QUEUE_LEGACY_PATH;
    if (!onTasksQueue) {
      return;
    }
    const fromTaskCompletion = Boolean(
      (location.state as { fromTaskCompletion?: boolean } | null)
        ?.fromTaskCompletion,
    );
    if (fromTaskCompletion) {
      return;
    }
    navigate(OPERATOR_MOVIMENT_MY_TASKS_PATH, { replace: true });
  }, [
    realtimeEnabled,
    isMovimentOperator,
    incompleteTaskCount,
    location.pathname,
    location.state,
    myTasksQuery.isSuccess,
    navigate,
  ]);

  const value = useMemo<OperatorMovimentWorkContextValue>(
    () => ({
      enabled:
        realtimeEnabled && (isMovimentOperator || isMachineOperator),
      incompleteTaskCount,
      isLoadingTasks: myTasksQuery.isLoading,
      wsConnected,
      refetchMyTasks,
      invalidateOperatorQueues,
    }),
    [
      realtimeEnabled,
      isMovimentOperator,
      isMachineOperator,
      incompleteTaskCount,
      invalidateOperatorQueues,
      myTasksQuery.isLoading,
      refetchMyTasks,
      wsConnected,
    ],
  );

  return (
    <OperatorMovimentWorkContext.Provider value={value}>
      {children}
    </OperatorMovimentWorkContext.Provider>
  );
}
