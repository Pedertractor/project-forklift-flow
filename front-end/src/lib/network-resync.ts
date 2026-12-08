import type { QueryClient } from '@tanstack/react-query';
import {
  SUPPLY_MACHINE_STATUS_QUERY_KEY,
  SUPPLY_PENDING_OPERATOR_REQUESTS_QUERY_KEY,
  SUPPLY_PENDING_PREPARATION_QUERY_KEY,
  SUPPLY_REPLENISHMENT_REQUESTS_QUERY_KEY,
} from '@/lib/operator-moviment-ws-invalidation';

/**
 * Invalida e refaz fetch das filas/tarefas em tempo real após reconexão de rede
 * ou WS. As invalidações só marcam como desatualizadas (`refetchType: 'none'`);
 * o `refetchQueries` final busca cada consulta ativa uma única vez.
 */
export async function resyncRealtimeOperatorQueries(
  queryClient: QueryClient,
): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({
      queryKey: ['operator-moviment'],
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: ['operator-machine'],
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: ['machines'],
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: [...SUPPLY_REPLENISHMENT_REQUESTS_QUERY_KEY],
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: [...SUPPLY_PENDING_PREPARATION_QUERY_KEY],
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: [...SUPPLY_PENDING_OPERATOR_REQUESTS_QUERY_KEY],
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: [...SUPPLY_MACHINE_STATUS_QUERY_KEY],
      refetchType: 'none',
    }),
    queryClient.invalidateQueries({
      queryKey: ['sector-transport-operators'],
      refetchType: 'none',
    }),
  ]);
  await queryClient.refetchQueries({ type: 'active' });
}
