import { API_ENDPOINTS } from '@/constants/API_ENDPOINTS';
import { apiAuthFetch } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { useAuthStore } from '@/store/auth.store';

/** Limpa cache do React Query e sessão persistida (localStorage). */
export function performLogout(): void {
  // Avisa o servidor (encerra WebSockets/presença); o token é lido antes de limpar a sessão.
  if (useAuthStore.getState().token) {
    void apiAuthFetch(API_ENDPOINTS.AUTH.LOGOUT, { method: 'POST' }).catch(() => {});
  }
  queryClient.clear();
  useAuthStore.getState().logout();
}
