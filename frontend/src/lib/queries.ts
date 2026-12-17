import { QueryClient, useQuery } from '@tanstack/react-query';
import { ApiError, api } from './api';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => !(err instanceof ApiError && [400, 401, 403, 404, 409].includes(err.status)) && count < 2,
    },
  },
});

export interface SyncStatus {
  configured: boolean;
  healthy?: boolean;
  lastWebhookAt?: string | null;
  lastEventAt?: string | null;
  lastSyncAt?: string | null;
  failed24h?: number;
  [k: string]: unknown;
}

/** Top-bar WooCommerce status. Tolerates the endpoint being unavailable. */
export function useSyncStatus() {
  return useQuery({
    queryKey: ['sync-status'],
    queryFn: () => api<SyncStatus>('/sync/status'),
    refetchInterval: 60_000,
    retry: false,
  });
}

export function useApprovalCount(enabled: boolean) {
  return useQuery({
    queryKey: ['approvals-count'],
    queryFn: () => api<{ count: number }>('/campaigns/approvals/count'),
    enabled,
    refetchInterval: 60_000,
    retry: false,
  });
}

export function useRules() {
  return useQuery({
    queryKey: ['rules'],
    queryFn: () =>
      api<{ reports: { salesStatuses: string[]; refundMode: string; inactiveDays: number; highValueThreshold: number; newCustomerDays: number }; security: { inactivityMinutes: number; minPasswordLength: number } }>('/settings/public/rules'),
    staleTime: 5 * 60_000,
  });
}
