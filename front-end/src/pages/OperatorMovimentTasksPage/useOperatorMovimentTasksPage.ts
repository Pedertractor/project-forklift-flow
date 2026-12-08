import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { OPERATOR_MOVIMENT_TASKS_QUEUE_PATH } from '@/constants/operator-moviment-routes';
import { ENV } from '@/constants/env';
import { OPERATOR_MY_TASKS_QUERY_KEY } from '@/lib/operator-moviment-after-accept';
import { toastApiError } from '@/lib/toast-helpers';
import { toast } from '@/lib/toast';
import {
  fetchOperatorMyMovimentPallet,
  fetchOperatorMyTasks,
  postCompleteDeliverTask,
  postCompletePickupTask,
} from '@/services/operator-moviment-pallet-api';
import { useAuthStore } from '@/store/auth.store';
import {
  filterTasksForMyOperator,
  hasCompletableMovimentWorkForOperator,
} from '@/utils/operator-moviment-work';

function useApiReady(): boolean {
  const token = useAuthStore((s) => s.token);
  return Boolean(ENV.API_URL && token);
}

export type CompletingTaskFlow = 'deliver' | 'pickup';

export function useOperatorMovimentTasksPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const apiReady = useApiReady();
  const token = useAuthStore((s) => s.token);
  const userId = useAuthStore((s) => s.user?.id);
  const [completingFlow, setCompletingFlow] =
    useState<CompletingTaskFlow | null>(null);

  const myPalletQuery = useQuery({
    queryKey: ['operator-moviment', 'my-pallet'],
    queryFn: fetchOperatorMyMovimentPallet,
    enabled: apiReady,
  });

  const myTasksQuery = useQuery({
    queryKey: ['operator-moviment', 'my-tasks'],
    queryFn: fetchOperatorMyTasks,
    enabled: apiReady,
    staleTime: 0,
    refetchOnMount: 'always',
  });

  const goToAvailableTasks = useCallback(() => {
    navigate(OPERATOR_MOVIMENT_TASKS_QUEUE_PATH, {
      state: { fromTaskCompletion: true },
      replace: true,
    });
  }, [navigate]);

  /**
   * Libera o botão assim que o POST confirma: marca a tarefa como concluída no
   * cache e decide a navegação com ele. A lista é revalidada em segundo plano
   * (sem cancelar o refetch que o evento WS da conclusão já disparou).
   */
  const handleTaskCompleteSuccess = useCallback(
    (taskId: string, successMessage: string) => {
      const tasks =
        queryClient.setQueryData<
          Awaited<ReturnType<typeof fetchOperatorMyTasks>>
        >([...OPERATOR_MY_TASKS_QUERY_KEY], (prev) =>
          prev?.map((task) =>
            task.id === taskId ? { ...task, status: 'COMPLETED' } : task,
          ),
        ) ?? [];
      void queryClient.invalidateQueries(
        { queryKey: [...OPERATOR_MY_TASKS_QUERY_KEY] },
        { cancelRefetch: false },
      );

      toast.success(successMessage);
      setCompletingFlow(null);
      const operatorId = useAuthStore.getState().user?.id ?? null;
      const mine = filterTasksForMyOperator(tasks, operatorId);
      if (!hasCompletableMovimentWorkForOperator(mine, operatorId)) {
        goToAvailableTasks();
      }
    },
    [goToAvailableTasks, queryClient],
  );

  const completeDeliverMut = useMutation({
    mutationFn: (taskId: string) => postCompleteDeliverTask(taskId),
    onMutate: () => {
      setCompletingFlow('deliver');
    },
    onSuccess: (_data, taskId) => {
      handleTaskCompleteSuccess(taskId, 'Entrega na máquina registrada.');
    },
    onError: (error) => {
      setCompletingFlow(null);
      toastApiError(error);
    },
  });

  const completePickupMut = useMutation({
    mutationFn: (taskId: string) => postCompletePickupTask(taskId),
    onMutate: () => {
      setCompletingFlow('pickup');
    },
    onSuccess: (_data, taskId) => {
      handleTaskCompleteSuccess(taskId, 'Retirada para expedição registrada.');
    },
    onError: (error) => {
      setCompletingFlow(null);
      toastApiError(error);
    },
  });

  const currentPallet = myPalletQuery.data ?? null;
  const tasks = filterTasksForMyOperator(myTasksQuery.data ?? [], userId);

  const tasksLoading =
    myTasksQuery.isLoading || (myTasksQuery.isFetching && tasks.length === 0);

  const busy =
    completeDeliverMut.isPending ||
    completePickupMut.isPending ||
    completingFlow !== null;

  useEffect(() => {
    if (!apiReady || tasksLoading || busy || myTasksQuery.isError) {
      return;
    }
    if (hasCompletableMovimentWorkForOperator(tasks, userId)) {
      return;
    }
    goToAvailableTasks();
  }, [
    apiReady,
    tasksLoading,
    busy,
    myTasksQuery.isError,
    tasks,
    userId,
    goToAvailableTasks,
  ]);

  const completingOverlayMessage =
    completingFlow === 'deliver'
      ? 'Registrando entrega…'
      : completingFlow === 'pickup'
        ? 'Registrando retirada…'
        : null;

  return {
    apiReady,
    token,
    userId: userId ?? null,
    currentPallet,
    myPalletQuery,
    myTasksQuery,
    tasks,
    tasksLoading,
    completingOverlayMessage,
    completeDeliverMut,
    completePickupMut,
    busy,
  };
}

export type OperatorMovimentTasksPageViewModel = ReturnType<
  typeof useOperatorMovimentTasksPage
>;
