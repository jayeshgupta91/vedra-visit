/**
 * @file api/queryClient.ts
 * @module web/api
 *
 * The TanStack Query client with Entry Gate defaults: a short stale time, no retries for
 * definite client errors (4xx) or for an offline device, and one quiet retry for timeouts,
 * network and 5xx failures.
 *
 * `networkMode: 'always'`: TanStack's default pauses queries and mutations while the browser is
 * offline, which shows a spinner forever and leaves a check-in "pending" with no message. With
 * 'always' the call runs, `apiRequest` fails at once with `OFFLINE` (nothing is sent), and the
 * screen shows the connection message. Queries refetch by themselves when the connection returns
 * (`refetchOnReconnect`, on by default).
 */
import { MutationCache, QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from './client';

/**
 * Retry policy for queries. Client errors (4xx) and an offline device are final; timeouts,
 * transport failures and 5xx get one more try.
 *
 * @param failureCount - Failures so far for this query.
 * @param error - The last error.
 * @returns True to try again.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiRequestError && error.code === 'OFFLINE') return false;
  if (error instanceof ApiRequestError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 1;
}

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
        networkMode: 'always',
        retry: (failureCount, error) => shouldRetry(failureCount, error),
      },
      // Mutations are never retried: a repeated check-in or visit create could double-book.
      mutations: { retry: false, networkMode: 'always' },
    },
  });
  return client;
}
