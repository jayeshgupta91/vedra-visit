/**
 * @file api/orgAdmin.ts
 * @module web/api
 *
 * TanStack Query hooks for the organisation set-up screens (contract:
 * packages/shared/src/contracts/org-admin.ts, ADR-027):
 *   - sites & gates (`org.manage`): the admin tree and create / edit / activate / deactivate;
 *   - roles & permissions (`user.manage`): the role list, the permission catalogue and role CRUD;
 *   - the employee CSV import (`org.manage`): a dry run and the real run.
 *
 * Cache hygiene: a site or gate change also refreshes the pickers other screens read (the guard's
 * gate selector `['gates']` and the site pickers `['admin','sites']`); a role change refreshes the
 * staff role select (`GET /admin/roles`, key `['admin','roles']`) and the staff list. The import
 * carries PINs in its body, so its mutation uses `gcTime: 0` (the body is dropped from memory as
 * soon as no component observes it) and the PINs are never put in a query key or logged.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type {
  CreateGate,
  CreateRole,
  CreateSite,
  EmployeeImportRequest,
  EmployeeImportResult,
  GateAdmin,
  PermissionInfo,
  RoleAdmin,
  RoleAdminListResponse,
  SiteAdmin,
  SiteTreeResponse,
  UpdateGate,
  UpdateRole,
  UpdateSite,
} from '@entrygate/shared';
import { apiRequest } from './client';
import { unwrapList } from './visits';

const SITES_KEY = ['admin', 'sites'] as const;
const ROLES_KEY = ['admin', 'roles'] as const;

/** After any site or gate change: the admin tree, the site pickers and the guard's gate selector. */
function refreshSites(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: SITES_KEY });
  void qc.invalidateQueries({ queryKey: ['gates'] });
}

/** After any role change: the role list, the staff role select and the staff list (role names). */
function refreshRoles(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ROLES_KEY });
  void qc.invalidateQueries({ queryKey: ['admin', 'users'] });
}

/* ----------------------------------------------------------------------- sites & gates -- */

/** Every site with its gates, inactive ones included (`GET /admin/sites/tree`). */
export function useSiteTree(enabled = true) {
  return useQuery({
    enabled,
    queryKey: [...SITES_KEY, 'tree'],
    queryFn: ({ signal }) => apiRequest<SiteTreeResponse>('/admin/sites/tree', { signal }),
    select: (data) => data.items,
  });
}

/** Creates a site (`POST /admin/sites`). */
export function useCreateSite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateSite) =>
      apiRequest<SiteAdmin>('/admin/sites', { method: 'POST', body }),
    onSuccess: () => refreshSites(qc),
  });
}

/** Updates a site's name, address and timezone (`PUT /admin/sites/:id`; the code is fixed). */
export function useUpdateSite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateSite }) =>
      apiRequest<SiteAdmin>(`/admin/sites/${id}`, { method: 'PUT', body }),
    onSuccess: () => refreshSites(qc),
  });
}

/** Activates or deactivates a site (`POST /admin/sites/:id/status`). */
export function useSetSiteActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest<SiteAdmin>(`/admin/sites/${id}/status`, { method: 'POST', body: { isActive } }),
    onSuccess: () => refreshSites(qc),
  });
}

/** Adds a gate to a site (`POST /admin/sites/:siteId/gates`). */
export function useCreateGate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ siteId, body }: { siteId: string; body: CreateGate }) =>
      apiRequest<GateAdmin>(`/admin/sites/${siteId}/gates`, { method: 'POST', body }),
    onSuccess: () => refreshSites(qc),
  });
}

/** Renames a gate (`PUT /admin/gates/:id`; the code is fixed). */
export function useUpdateGate() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateGate }) =>
      apiRequest<GateAdmin>(`/admin/gates/${id}`, { method: 'PUT', body }),
    onSuccess: () => refreshSites(qc),
  });
}

/** Activates or deactivates a gate (`POST /admin/gates/:id/status`). */
export function useSetGateActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest<GateAdmin>(`/admin/gates/${id}/status`, { method: 'POST', body: { isActive } }),
    onSuccess: () => refreshSites(qc),
  });
}

/* ------------------------------------------------------------------ roles & permissions -- */

/** Every role including system ones, with permissions and user counts (`GET /admin/roles/all`). */
export function useRoleList(enabled = true) {
  return useQuery({
    enabled,
    queryKey: [...ROLES_KEY, 'all'],
    queryFn: async ({ signal }) =>
      unwrapList(await apiRequest<RoleAdminListResponse>('/admin/roles/all', { signal })),
  });
}

/** The permission catalogue (`GET /admin/permissions`); it only changes with a release. */
export function usePermissionCatalogue() {
  return useQuery({
    queryKey: [...ROLES_KEY, 'permissions'],
    queryFn: ({ signal }) => apiRequest<PermissionInfo[]>('/admin/permissions', { signal }),
    staleTime: 60 * 60_000,
  });
}

/** Creates a custom role (`POST /admin/roles`). */
export function useCreateRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateRole) =>
      apiRequest<RoleAdmin>('/admin/roles', { method: 'POST', body }),
    onSuccess: () => refreshRoles(qc),
  });
}

/** Updates a role's name, description and permissions (`PUT /admin/roles/:id`). */
export function useUpdateRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateRole }) =>
      apiRequest<RoleAdmin>(`/admin/roles/${id}`, { method: 'PUT', body }),
    onSuccess: () => refreshRoles(qc),
  });
}

/** Deletes a custom role that nobody has (`DELETE /admin/roles/:id`, 204). */
export function useDeleteRole() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/admin/roles/${id}`, { method: 'DELETE' }),
    onSuccess: () => refreshRoles(qc),
  });
}

/* ------------------------------------------------------------------- employee CSV import -- */

/**
 * Validates (`dryRun: true`) or applies (`dryRun: false`) an employee import
 * (`POST /admin/employees/import`). After a real run it refreshes the employee lists, the staff
 * list (new PIN logins) and the guard's host picker.
 */
export function useImportEmployees() {
  const qc = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (body: EmployeeImportRequest) =>
      // A large import can take close to a minute on a slow server (ADR-027), so it gets a longer
      // time limit than ordinary calls; the proxy allows 180 s for this route.
      apiRequest<EmployeeImportResult>('/admin/employees/import', {
        method: 'POST',
        body,
        timeoutMs: 150_000,
      }),
    onSuccess: (result) => {
      if (!result.applied) return;
      void qc.invalidateQueries({ queryKey: ['admin', 'employees'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'users'] });
      void qc.invalidateQueries({ queryKey: ['employees'] });
      // Roles' user counts include HOST logins created by the import.
      void qc.invalidateQueries({ queryKey: ROLES_KEY });
    },
  });
}
