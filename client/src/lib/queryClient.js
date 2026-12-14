import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30 * 1000, // 30s reuse on rapid navigation without showing long-stale financial data
      gcTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        const status = error?.response?.status;
        if (status === 401 || status === 403 || status === 404 || status === 400) {
          return false;
        }
        return failureCount < 1;
      },
    },
    mutations: {
      retry: false,
    },
  },
});

/**
 * Invalidate all cached financial queries affected by raw material, component,
 * product, or client-price changes.
 */
export function invalidateCostCascade(qc = queryClient) {
  qc.invalidateQueries({ queryKey: ['raw-materials'] });
  qc.invalidateQueries({ queryKey: ['price-history'] });
  qc.invalidateQueries({ queryKey: ['components'] });
  qc.invalidateQueries({ queryKey: ['products'] });
  qc.invalidateQueries({ queryKey: ['client-prices'] });
  qc.invalidateQueries({ queryKey: ['dashboard'] });
  qc.invalidateQueries({ queryKey: ['reports'] });
  qc.invalidateQueries({ queryKey: ['audit-logs'] });
}

/**
 * Invalidate queries affected when a sale is recorded or client is updated.
 */
export function invalidateSalesCascade(qc = queryClient) {
  qc.invalidateQueries({ queryKey: ['sales'] });
  qc.invalidateQueries({ queryKey: ['clients'] });
  qc.invalidateQueries({ queryKey: ['dashboard'] });
  qc.invalidateQueries({ queryKey: ['reports'] });
  qc.invalidateQueries({ queryKey: ['audit-logs'] });
}
