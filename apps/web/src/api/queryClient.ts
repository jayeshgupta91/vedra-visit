/**
 * @file api/queryClient.ts
 * @module web/api
 *
 * The TanStack Query client with Entry Gate defaults: a short stale time, no retries for
 * definite client errors (4xx), and one quiet retry for network/5xx failures.
 */
import { MutationCache, QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from './client';

/** Creates the query client (a function so tests get a fresh, isolated cache). */
export function createQueryClient(): QueryClient {
  const client: QueryClient = new QueryClient({
    // A check-in refused with GATE_INACTIVE means the gate list on this device is stale: refetch it
    // so the gate selector drops the closed gate and falls back to an active one.
    mutationCache: new MutationCache({
      onError: (error) => {
        if (error instanceof ApiRequestError && error.code === 'GATE_INACTIVE') {
          void client.invalidateQueries({ queryKey: ['gates'] });
        }
      },
    }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        retry: (failureCount, error) => {
          if (error instanceof ApiRequestError && error.status >= 400 && error.status < 500) {
            return false;
          }
          return failureCount < 1;
        },
      },
      mutations: { retry: false },
    },
  });
  return client;
}
