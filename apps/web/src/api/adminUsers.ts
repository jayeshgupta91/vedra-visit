/**
 * @file api/adminUsers.ts
 * @module web/api
 *
 * TanStack Query hooks for the people-admin screens (contract:
 * packages/shared/src/contracts/admin-users.ts, ADR-025): staff logins (`user.manage`) and
 * employees / hosts (`org.manage`), plus the role and site pickers both forms need.
 *
 * Secrets: passwords and PINs travel only in mutation bodies. Every mutation that carries one uses
 * `gcTime: 0`, so TanStack Query drops the mutation (and its `variables`) as soon as no component
 * observes it; the server never returns them and they are never put in a query key or a log.
 * Employee changes also invalidate the guard's host picker (`['employees']`), so a deactivated or
 * renamed host shows up correctly at the gate within one refetch.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateEmployee,
  CreateStaffUser,
  EmployeeAdmin,
  EmployeeAdminListResponse,
  EmployeeAdminQuery,
  ResetPassword,
  ResetPin,
  RoleOption,
  SiteOption,
  StaffUser,
  StaffUserListResponse,
  StaffUserQuery,
  UpdateEmployee,
  UpdateStaffUser,
} from '@entrygate/shared';
import { apiRequest } from './client';
import { qs, unwrapList } from './visits';

const USERS_KEY = ['admin', 'users'] as const;
const EMPLOYEES_KEY = ['admin', 'employees'] as const;

/* ------------------------------------------------------------------------ pickers -- */

/** Roles an admin may assign to a staff login (`GET /admin/roles`). */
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

/** Sites for the multi-select and site filter (`GET /admin/sites`). */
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

/* ---------------------------------------------------------------------- staff users -- */

/** Staff logins, filtered on the server (`GET /admin/users`). */
export function useStaffUsers(filters: StaffUserQuery, enabled = true) {
  return useQuery({
    queryKey: [...USERS_KEY, filters],
    queryFn: ({ signal }) =>
      apiRequest<StaffUserListResponse>(
        `/admin/users${qs({ search: filters.search, roleId: filters.roleId, active: filters.active })}`,
        { signal },
      ),
    select: (data) => data.items,
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** Creates a staff login; the body may carry a password and/or PIN (never returned). */
export function useCreateStaffUser() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (body: CreateStaffUser) =>
      apiRequest<StaffUser>('/admin/users', { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: USERS_KEY }),
  });
}

/** Updates profile, role and sites (`PUT /admin/users/:id`; no secrets). */
export function useUpdateStaffUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateStaffUser }) =>
      apiRequest<StaffUser>(`/admin/users/${id}`, { method: 'PUT', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: USERS_KEY }),
  });
}

/** Sets a new password (`POST /admin/users/:id/password`, 204). Revokes the user's sessions. */
export function useResetStaffPassword() {
  return useMutation({
    gcTime: 0,
    mutationFn: ({ id, body }: { id: string; body: ResetPassword }) =>
      apiRequest<void>(`/admin/users/${id}/password`, { method: 'POST', body }),
  });
}

/** Sets a new PIN for a staff login that has an employee code (`POST /admin/users/:id/pin`). */
export function useResetStaffPin() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: ({ id, body }: { id: string; body: ResetPin }) =>
      apiRequest<void>(`/admin/users/${id}/pin`, { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: USERS_KEY }),
  });
}

/** Activates or deactivates a staff login (`POST /admin/users/:id/status`). */
export function useSetStaffActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest<StaffUser>(`/admin/users/${id}/status`, { method: 'POST', body: { isActive } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: USERS_KEY }),
  });
}

/** Clears the failed-login lockout (`POST /admin/users/:id/unlock`, 204). */
export function useUnlockStaffUser() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/admin/users/${id}/unlock`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: USERS_KEY }),
  });
}

/* ----------------------------------------------------------------------- employees -- */

/** Employees (hosts), filtered on the server (`GET /admin/employees`). */
export function useAdminEmployees(filters: EmployeeAdminQuery, enabled = true) {
  return useQuery({
    queryKey: [...EMPLOYEES_KEY, filters],
    queryFn: ({ signal }) =>
      apiRequest<EmployeeAdminListResponse>(
        `/admin/employees${qs({ search: filters.search, siteId: filters.siteId, active: filters.active })}`,
        { signal },
      ),
    select: (data) => data.items,
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** After any employee change: refresh both admin lists and the guard's host picker. */
function useRefreshEmployees() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: EMPLOYEES_KEY });
    void qc.invalidateQueries({ queryKey: USERS_KEY });
    void qc.invalidateQueries({ queryKey: ['employees'] });
  };
}

/** Creates an employee; with a `pin` the HOST login is created too (never returned). */
export function useCreateEmployee() {
  const refresh = useRefreshEmployees();
  return useMutation({
    gcTime: 0,
    mutationFn: (body: CreateEmployee) =>
      apiRequest<EmployeeAdmin>('/admin/employees', { method: 'POST', body }),
    onSuccess: refresh,
  });
}

/** Updates an employee (`PUT /admin/employees/:id`; the code cannot change). */
export function useUpdateEmployee() {
  const refresh = useRefreshEmployees();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateEmployee }) =>
      apiRequest<EmployeeAdmin>(`/admin/employees/${id}`, { method: 'PUT', body }),
    onSuccess: refresh,
  });
}

/** Sets or resets an employee's PIN; creates the HOST login when missing. */
export function useResetEmployeePin() {
  const refresh = useRefreshEmployees();
  return useMutation({
    gcTime: 0,
    mutationFn: ({ id, body }: { id: string; body: ResetPin }) =>
      apiRequest<void>(`/admin/employees/${id}/pin`, { method: 'POST', body }),
    onSuccess: refresh,
  });
}

/** Activates or deactivates an employee (`POST /admin/employees/:id/status`). */
export function useSetEmployeeActive() {
  const refresh = useRefreshEmployees();
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest<EmployeeAdmin>(`/admin/employees/${id}/status`, {
        method: 'POST',
        body: { isActive },
      }),
    onSuccess: refresh,
  });
}
