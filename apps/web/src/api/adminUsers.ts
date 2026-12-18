/**
 * @file api/adminUsers.ts
 * @module web/api
 *
 * TanStack Query hooks for the admin Users screen (contract:
 * packages/shared/src/contracts/admin-users.ts, ADR-041): ONE list of people who can sign in
 * (`user.manage`), plus the role and site pickers the form needs.
 *
 * Secrets: passwords travel only in mutation bodies. Every mutation that carries one uses
 * `gcTime: 0`, so TanStack Query drops the mutation (and its `variables`) as soon as no component
 * observes it; the server never returns them and they are never put in a query key or a log.
 * User changes also invalidate the guard's host picker (`['employees']`), because turning
 * "Receives visitors" on or off, or renaming a host, changes who the gate offers.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  AdminUser,
  AdminUserListResponse,
  AdminUserQuery,
  CreateAdminUser,
  ResetPassword,
  RoleOption,
  SiteOption,
  UpdateAdminUser,
} from '@entrygate/shared';
import { apiRequest } from './client';
import { qs, unwrapList } from './visits';

const USERS_KEY = ['admin', 'users'] as const;

/* ------------------------------------------------------------------------ pickers -- */

/** Roles an admin may assign (`GET /admin/roles`; HOST included, SUPER_ADMIN never). */
export function useAdminRoles() {
  return useQuery({
    queryKey: ['admin', 'roles'],
    queryFn: async ({ signal }) =>
      unwrapList(
        await apiRequest<RoleOption[] | { items: RoleOption[] }>('/admin/roles', { signal }),
      ),
    staleTime: 5 * 60_000,
  });
}

/** Sites for the multi-select (`GET /admin/sites`). */
export function useAdminSites() {
  return useQuery({
    queryKey: ['admin', 'sites'],
    queryFn: async ({ signal }) =>
      unwrapList(
        await apiRequest<SiteOption[] | { items: SiteOption[] }>('/admin/sites', { signal }),
      ),
    staleTime: 5 * 60_000,
  });
}

/* ---------------------------------------------------------------------------- users -- */

/** Users, filtered on the server (`GET /admin/users`). */
export function useAdminUsers(filters: AdminUserQuery, enabled = true) {
  return useQuery({
    queryKey: [...USERS_KEY, filters],
    queryFn: ({ signal }) =>
      apiRequest<AdminUserListResponse>(
        `/admin/users${qs({
          search: filters.search,
          roleId: filters.roleId,
          active: filters.active,
          receivesVisitors: filters.receivesVisitors,
        })}`,
        { signal },
      ),
    select: (data) => data.items,
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** After any user change: refresh the admin list and the guard's host picker. */
function useRefreshUsers() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: USERS_KEY });
    void qc.invalidateQueries({ queryKey: ['employees'] });
  };
}

/** Creates a user; the body may carry a password (never returned). */
export function useCreateAdminUser() {
  const refresh = useRefreshUsers();
  return useMutation({
    gcTime: 0,
    mutationFn: (body: CreateAdminUser) =>
      apiRequest<AdminUser>('/admin/users', { method: 'POST', body }),
    onSuccess: refresh,
  });
}

/** Updates profile, role, sites and host details (`PUT /admin/users/:id`; no secrets). */
export function useUpdateAdminUser() {
  const refresh = useRefreshUsers();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateAdminUser }) =>
      apiRequest<AdminUser>(`/admin/users/${id}`, { method: 'PUT', body }),
    onSuccess: refresh,
  });
}

/** Sets a new password (`POST /admin/users/:id/password`, 204). Revokes the user's sessions. */
export function useResetUserPassword() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: ({ id, body }: { id: string; body: ResetPassword }) =>
      apiRequest<void>(`/admin/users/${id}/password`, { method: 'POST', body }),
    // The list shows "no password yet" until the first password is set.
    onSuccess: () => void qc.invalidateQueries({ queryKey: USERS_KEY }),
  });
}

/** Activates or deactivates a user (`POST /admin/users/:id/status`). */
export function useSetUserActive() {
  const refresh = useRefreshUsers();
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest<AdminUser>(`/admin/users/${id}/status`, { method: 'POST', body: { isActive } }),
    onSuccess: refresh,
  });
}

/** Clears the failed-login lockout (`POST /admin/users/:id/unlock`, 204). */
export function useUnlockUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/admin/users/${id}/unlock`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: USERS_KEY }),
  });
}
