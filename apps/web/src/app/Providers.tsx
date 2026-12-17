/**
 * @file app/Providers.tsx
 * @module web/app
 *
 * All context providers in one place, in dependency order: labels (language) → branding →
 * theme (needs both) → TanStack Query → config → auth (needs the query client). Used by the real
 * app and by tests, so both run the same stack.
 */
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { AuthProvider } from '@/auth/AuthProvider';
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
  // TODO(step-2): wrap in the real ConfigProvider (config snapshot + branding + label overrides).
  return (
    <LabelProvider>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>{children}</AuthProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </LabelProvider>
  );
}
