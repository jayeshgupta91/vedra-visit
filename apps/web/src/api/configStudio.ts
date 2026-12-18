/**
 * @file api/configStudio.ts
 * @module web/api
 *
 * TanStack Query hooks of Config Studio (permission `config.manage` for every route here; the
 * contracts are in packages/shared/src/contracts/config.ts, flows.ts, badges.ts, lookups.ts,
 * labels.ts, rules.ts, SYSTEM_DESIGN §8.3). Every query key starts with `['studio']`, the root the
 * live stream refreshes on `config.changed` (live/LiveSync.tsx), so an open studio screen shows a
 * change an admin made elsewhere within seconds. Every successful write also refreshes the config
 * snapshot and the guard-facing lists it can change (`useAfterConfigWrite`).
 *
 * Only Config Studio imports this file, so it lives in the lazy admin chunks, never in the guard
 * route's first download.
 */
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  BadgeTemplate,
  BadgeTemplateUpsert,
  CheckinFlow,
  ConfigAdminItem,
  ConfigAdminList,
  ConfigHistoryEntity,
  ConfigHistoryPage,
  ConfigRollbackResultSchema,
  ConfigScopeType,
  CreateCheckinFlow,
  CreateLookupItem,
  CreateLookupList,
  FlowDefinition,
  FlowVersionItem,
  FormAdmin,
  FormDefinition,
  FormVersionItem,
  LabelOverride,
  LookupList,
  RuleTestRequest,
  RuleTestResponse,
  SetLabel,
  UpdateLookupItem,
  UpdateLookupList,
} from '@entrygate/shared';
import type { z } from 'zod';
import { apiRequest } from './client';
import { qs } from './visits';
import { SNAPSHOT_QUERY_KEY, STUDIO_QUERY_KEY } from '@/config/queryKeys';

const STUDIO = STUDIO_QUERY_KEY;

/**
 * Returns a function that refreshes everything a configuration write can change: the studio
 * screens, the snapshot, and the lists the guard check-in reads. Call it from `onSuccess`.
 */
export function useAfterConfigWrite(): () => void {
  const qc = useQueryClient();
  return () => {
    for (const queryKey of [
      STUDIO,
      SNAPSHOT_QUERY_KEY,
      ['visitor-types'],
      ['admin-visitor-types'],
      ['checkin-flow'],
      ['badge-template'],
    ] as const) {
      void qc.invalidateQueries({ queryKey });
    }
  };
}

/* ------------------------------------------------------------------------------ settings -- */

/** The scope whose effective values the settings page shows. */
export interface SettingsScope {
  scopeType: ConfigScopeType;
  /** Absent for TENANT. */
  scopeId?: string;
}

/** Every registry key with its effective value for a scope, and all overrides (`GET /admin/config`). */
export function useAdminConfig(scope: SettingsScope) {
  const params = {
    siteId: scope.scopeType === 'SITE' ? scope.scopeId : undefined,
    gateId: scope.scopeType === 'GATE' ? scope.scopeId : undefined,
    visitorTypeId: scope.scopeType === 'VISITOR_TYPE' ? scope.scopeId : undefined,
    roleId: scope.scopeType === 'ROLE' ? scope.scopeId : undefined,
  };
  return useQuery({
    queryKey: [...STUDIO, 'config', scope],
    queryFn: ({ signal }) => apiRequest<ConfigAdminList>(`/admin/config${qs(params)}`, { signal }),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
}

/** Sets an override (`PUT /admin/config/:key`). Rejects with 409 CONFIG_UNCHANGED when equal. */
export function useSetConfig() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({
      key,
      scope,
      value,
      reason,
    }: {
      key: string;
      scope: SettingsScope;
      value: unknown;
      reason?: string;
    }) =>
      apiRequest<ConfigAdminItem>(`/admin/config/${key}`, {
        method: 'PUT',
        body: { ...scope, value, ...(reason ? { reason } : {}) },
      }),
    onSuccess: after,
  });
}

/** Removes an override so the value is inherited again (`POST /admin/config/:key/reset`). */
export function useResetConfig() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ key, scope, reason }: { key: string; scope: SettingsScope; reason?: string }) =>
      apiRequest<ConfigAdminItem>(`/admin/config/${key}/reset`, {
        method: 'POST',
        body: { ...scope, ...(reason ? { reason } : {}) },
      }),
    onSuccess: after,
  });
}

/* ------------------------------------------------------------------------------- history -- */

/** Filters of the history list. */
export interface HistoryFilters {
  entity?: ConfigHistoryEntity;
  key?: string;
}

/** Config history, newest first, with "Load more" paging (`GET /admin/config/history`). */
export function useConfigHistory(filters: HistoryFilters) {
  return useInfiniteQuery({
    queryKey: [...STUDIO, 'history', filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      apiRequest<ConfigHistoryPage>(
        `/admin/config/history${qs({ ...filters, cursor: pageParam, limit: 30 })}`,
        { signal },
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 0,
  });
}

/** Restores the state a history row recorded (`POST /admin/config/rollback`, reason ≥ 5 characters). */
export function useRollback() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (body: { historyId: string; reason: string }) =>
      apiRequest<z.infer<typeof ConfigRollbackResultSchema>>('/admin/config/rollback', {
        method: 'POST',
        body,
      }),
    onSuccess: after,
  });
}

/* ---------------------------------------------------------------------------------- rules -- */

/** Validates and evaluates a rule on sample data (`POST /admin/rules/test`; nothing is stored). */
export function useRuleTest() {
  return useMutation({
    mutationFn: (body: Pick<RuleTestRequest, 'rule' | 'context' | 'formKeys' | 'data'>) =>
      apiRequest<RuleTestResponse>('/admin/rules/test', { method: 'POST', body }),
  });
}

/* ---------------------------------------------------------------------------------- forms -- */

/** A visitor type's published form and its draft (`GET /admin/forms/:visitorTypeId`). */
export function useFormAdmin(visitorTypeId: string) {
  return useQuery({
    queryKey: [...STUDIO, 'form', visitorTypeId],
    queryFn: ({ signal }) => apiRequest<FormAdmin>(`/admin/forms/${visitorTypeId}`, { signal }),
    staleTime: 0,
  });
}

/** Saves the form draft (`PUT …/draft`). 409 FORM_UNCHANGED when equal to the published version. */
export function useSaveFormDraft(visitorTypeId: string) {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (definition: FormDefinition) =>
      apiRequest<FormAdmin>(`/admin/forms/${visitorTypeId}/draft`, {
        method: 'PUT',
        body: { definition },
      }),
    onSuccess: after,
  });
}

/** Throws the form draft away (`DELETE …/draft`). */
export function useDiscardFormDraft(visitorTypeId: string) {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: () =>
      apiRequest<FormAdmin>(`/admin/forms/${visitorTypeId}/draft`, { method: 'DELETE' }),
    onSuccess: after,
  });
}

/** Publishes the draft as the next immutable form version (`POST …/publish`). */
export function usePublishFormDraft(visitorTypeId: string) {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: () =>
      apiRequest<FormAdmin>(`/admin/forms/${visitorTypeId}/publish`, { method: 'POST' }),
    onSuccess: after,
  });
}

/** Every version of a form, newest first (`GET …/versions`); enabled when the drawer opens. */
export function useFormVersions(visitorTypeId: string, enabled: boolean) {
  return useQuery({
    queryKey: [...STUDIO, 'form-versions', visitorTypeId],
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ items: FormVersionItem[] }>(`/admin/forms/${visitorTypeId}/versions`, {
          signal,
        })
      ).items,
    enabled,
    staleTime: 0,
  });
}

/* ---------------------------------------------------------------------------------- flows -- */

/** All check-in flows, inactive ones too (`GET /admin/checkin-flows`). */
export function useFlows() {
  return useQuery({
    queryKey: [...STUDIO, 'flows'],
    queryFn: async ({ signal }) =>
      (await apiRequest<{ items: CheckinFlow[] }>('/admin/checkin-flows', { signal })).items,
    staleTime: 0,
  });
}

/** Creates an active, published v1 flow for a scope (409 FLOW_SCOPE_TAKEN when another is active). */
export function useCreateFlow() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (body: CreateCheckinFlow) =>
      apiRequest<CheckinFlow>('/admin/checkin-flows', { method: 'POST', body }),
    onSuccess: after,
  });
}

/** Saves a flow draft (`PUT …/:id/draft`). */
export function useSaveFlowDraft() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({
      id,
      name,
      definition,
    }: {
      id: string;
      name?: string;
      definition: FlowDefinition;
    }) =>
      apiRequest<CheckinFlow>(`/admin/checkin-flows/${id}/draft`, {
        method: 'PUT',
        body: { ...(name ? { name } : {}), definition },
      }),
    onSuccess: after,
  });
}

/** Throws a flow draft away (`DELETE …/:id/draft`). */
export function useDiscardFlowDraft() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<CheckinFlow>(`/admin/checkin-flows/${id}/draft`, { method: 'DELETE' }),
    onSuccess: after,
  });
}

/** Publishes a flow draft as version + 1 (`POST …/:id/publish`). */
export function usePublishFlow() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<CheckinFlow>(`/admin/checkin-flows/${id}/publish`, { method: 'POST' }),
    onSuccess: after,
  });
}

/** Activates or deactivates a flow (activation re-checks the scope: 409 FLOW_SCOPE_TAKEN). */
export function useSetFlowStatus() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest<CheckinFlow>(`/admin/checkin-flows/${id}/status`, {
        method: 'POST',
        body: { isActive },
      }),
    onSuccess: after,
  });
}

/** Published versions of a flow, newest first. */
export function useFlowVersions(id: string, enabled: boolean) {
  return useQuery({
    queryKey: [...STUDIO, 'flow-versions', id],
    queryFn: async ({ signal }) =>
      (
        await apiRequest<{ items: FlowVersionItem[] }>(`/admin/checkin-flows/${id}/versions`, {
          signal,
        })
      ).items,
    enabled,
    staleTime: 0,
  });
}

/* --------------------------------------------------------------------------------- badges -- */

/** All badge templates (`GET /admin/badge-templates`). */
export function useBadgeTemplates() {
  return useQuery({
    queryKey: [...STUDIO, 'badges'],
    queryFn: async ({ signal }) =>
      (await apiRequest<{ items: BadgeTemplate[] }>('/admin/badge-templates', { signal })).items,
    staleTime: 0,
  });
}

/** Creates (no id) or saves (id, version + 1) a badge template. */
export function useSaveBadgeTemplate() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: BadgeTemplateUpsert }) =>
      apiRequest<BadgeTemplate>(id ? `/admin/badge-templates/${id}` : '/admin/badge-templates', {
        method: id ? 'PUT' : 'POST',
        body,
      }),
    onSuccess: after,
  });
}

/** Makes a template the tenant default (`POST …/:id/default`). */
export function useMakeBadgeDefault() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<BadgeTemplate>(`/admin/badge-templates/${id}/default`, { method: 'POST' }),
    onSuccess: after,
  });
}

/** Activates or deactivates a template (the default cannot be deactivated: 409). */
export function useSetBadgeStatus() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest<BadgeTemplate>(`/admin/badge-templates/${id}/status`, {
        method: 'POST',
        body: { isActive },
      }),
    onSuccess: after,
  });
}

/* -------------------------------------------------------------------------------- lookups -- */

/** Lookup lists with item counts (`GET /admin/lookups`). */
export function useLookupLists() {
  return useQuery({
    queryKey: [...STUDIO, 'lookups'],
    queryFn: async ({ signal }) =>
      (await apiRequest<{ items: LookupList[] }>('/admin/lookups', { signal })).items,
    staleTime: 0,
  });
}

/** One list with all items, inactive ones too (`GET /admin/lookups/:id`). */
export function useLookupList(id: string | null) {
  return useQuery({
    queryKey: [...STUDIO, 'lookup', id],
    queryFn: ({ signal }) => apiRequest<LookupList>(`/admin/lookups/${id}`, { signal }),
    enabled: !!id,
    staleTime: 0,
  });
}

/** Creates a lookup list. */
export function useCreateLookupList() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (body: CreateLookupList) =>
      apiRequest<LookupList>('/admin/lookups', { method: 'POST', body }),
    onSuccess: after,
  });
}

/** Renames / (de)activates a lookup list (code is fixed). */
export function useUpdateLookupList() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateLookupList }) =>
      apiRequest<LookupList>(`/admin/lookups/${id}`, { method: 'PUT', body }),
    onSuccess: after,
  });
}

/** Adds an item to a list. */
export function useCreateLookupItem() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: CreateLookupItem }) =>
      apiRequest<LookupList>(`/admin/lookups/${id}/items`, { method: 'POST', body }),
    onSuccess: after,
  });
}

/** Edits an item (label, order, active, meta); the code is fixed. */
export function useUpdateLookupItem() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ id, itemId, body }: { id: string; itemId: string; body: UpdateLookupItem }) =>
      apiRequest<LookupList>(`/admin/lookups/${id}/items/${itemId}`, { method: 'PUT', body }),
    onSuccess: after,
  });
}

/* --------------------------------------------------------------------------------- labels -- */

/** Label overrides of both languages (`GET /admin/labels`). */
export function useLabelOverrides() {
  return useQuery({
    queryKey: [...STUDIO, 'labels'],
    queryFn: async ({ signal }) =>
      (await apiRequest<{ items: LabelOverride[] }>('/admin/labels', { signal })).items,
    staleTime: 0,
  });
}

/** Sets one label override (`PUT /admin/labels`). */
export function useSetLabel() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (body: SetLabel) =>
      apiRequest<LabelOverride>('/admin/labels', { method: 'PUT', body }),
    onSuccess: after,
  });
}

/** Back to the built-in text (`DELETE /admin/labels/:locale/:key`). */
export function useResetLabel() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ locale, key }: { locale: string; key: string }) =>
      apiRequest<void>(`/admin/labels/${locale}/${encodeURIComponent(key)}`, { method: 'DELETE' }),
    onSuccess: after,
  });
}
