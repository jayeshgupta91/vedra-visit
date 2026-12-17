/**
 * @file api/queryClient.ts
 * @module web/api
 *
 * The TanStack Query client with Entry Gate defaults: a short stale time, no retries for
 * definite client errors (4xx), and one quiet retry for network/5xx failures.
 */
import { QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from './client';

/** Creates the query client (a function so tests get a fresh, isolated cache). */
export function createQueryClient(): QueryClient {
  return new QueryClient({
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
}
