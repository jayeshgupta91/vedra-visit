/**
 * @file app/Providers.tsx
 * @module web/app
 *
 * All context providers in one place, in dependency order: labels (language) → branding →
 * theme (needs both) → TanStack Query → auth (needs the query client) → config sync + live stream
 * (need auth). The snapshot they load lives in an external store (config/snapshotStore.ts), so the
 * label and theme providers above them can read it. Used by the real app and by tests, so both run
 * the same stack.
 */
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { AuthProvider } from '@/auth/AuthProvider';
import { LiveMount } from './LiveMount';
import { LabelProvider } from '@/i18n/LabelProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';

/**
 * @param props.queryClient - The TanStack Query client (a fresh one per test).
 * @param props.children - The router / page.
 */
export function Providers({
  queryClient,
  children,
}: {
  queryClient: QueryClient;
  children: ReactNode;
}) {
  return (
    <LabelProvider>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <LiveMount />
            {children}
          </AuthProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </LabelProvider>
  );
}
