/**
 * @file api/admin7.ts
 * @module web/api
 *
 * TanStack Query hooks of the Step 5-7 admin screens (ADR-037): approval policies, notification
 * rules / templates / channels / push readiness, background jobs and audit archives, presets and
 * configuration import / export, and saved reports. Contracts: packages/shared/src/contracts/
 * approvals.ts, notifications.ts, jobs.ts, bundles.ts (all lists come as `{ items }`).
 *
 * Query keys: configuration-like data (policies, rules, templates, channels) lives under the
 * `['studio']` root so the live stream's `config.changed` refreshes an open screen (the same rule
 * as api/configStudio.ts); operational data (jobs, archives, readiness, saved reports) has its own
 * roots. Writes of configuration also call `useAfterConfigWrite` (snapshot, visitor types, ...).
 *
 * Only lazy admin chunks import this file; it is never part of the guard route.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ApprovalPolicy,
  ApprovalPolicyCreate,
  ApprovalPolicyVersion,
  AuditArchiveItem,
  BundleImportResult,
  ChannelConfig,
  ChannelConfigUpdate,
  ConfigBundle,
  NotificationChannel,
  NotificationRule,
  NotificationRuleUpsert,
  NotificationTemplate,
  NotificationTemplateUpsert,
  PresetSummary,
  PushReadiness,
  SavedReport,
  SavedReportUpsert,
  ScheduledTaskItem,
  ScheduledTaskPage,
} from '@entrygate/shared';
import { STUDIO_QUERY_KEY } from '@/config/queryKeys';
import { apiRequest } from './client';
import { useAfterConfigWrite } from './configStudio';
import { qs, unwrapList } from './visits';

const A7 = [...STUDIO_QUERY_KEY, 'a7'] as const;

/* ------------------------------------------------------------------- approval policies -- */

/** All approval policies with the visitor types linked to each (`GET /admin/approval-policies`). */
export function useApprovalPolicies() {
  return useQuery({
    queryKey: [...A7, 'policies'],
    queryFn: async ({ signal }) =>
      unwrapList(
        await apiRequest<{ items: ApprovalPolicy[] }>('/admin/approval-policies', { signal }),
      ),
    staleTime: 0,
  });
}

/** Creates a policy (version 1, active): `POST /admin/approval-policies`. */
export function useCreateApprovalPolicy() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (body: ApprovalPolicyCreate) =>
      apiRequest<ApprovalPolicy>('/admin/approval-policies', { method: 'POST', body }),
    onSuccess: after,
  });
}

/**
 * Publishes a new version (`PUT /admin/approval-policies/:id`, version + 1). Running chains keep
 * the version they started with, which the editor says before the admin confirms.
 */
export function usePublishApprovalPolicy() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: ApprovalPolicyCreate }) =>
      apiRequest<ApprovalPolicy>(`/admin/approval-policies/${id}`, { method: 'PUT', body }),
    onSuccess: after,
  });
}

/** Activates or deactivates a policy (`POST /admin/approval-policies/:id/status`). */
export function useSetPolicyStatus() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest<ApprovalPolicy>(`/admin/approval-policies/${id}/status`, {
        method: 'POST',
        body: { isActive },
      }),
    onSuccess: after,
  });
}

/** Published versions of a policy, newest first (`GET /admin/approval-policies/:id/versions`). */
export function usePolicyVersions(id: string | null) {
  return useQuery({
    enabled: id !== null,
    queryKey: [...A7, 'policy-versions', id],
    queryFn: async ({ signal }) =>
      unwrapList(
        await apiRequest<{ items: ApprovalPolicyVersion[] }>(
          `/admin/approval-policies/${id}/versions`,
          { signal },
        ),
      ),
    staleTime: 0,
  });
}

/** Links a visitor type to a policy, or unlinks it with `null` (`PUT /admin/visitor-types/:id/approval-policy`). */
export function useLinkVisitorTypePolicy() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ visitorTypeId, policyId }: { visitorTypeId: string; policyId: string | null }) =>
      apiRequest<unknown>(`/admin/visitor-types/${visitorTypeId}/approval-policy`, {
        method: 'PUT',
        body: { policyId },
      }),
    onSuccess: after,
  });
}

/* -------------------------------------------------------------------- notification rules -- */

/** Notification rules (`GET /admin/notification-rules`). */
export function useNotificationRules() {
  return useQuery({
    queryKey: [...A7, 'rules'],
    queryFn: async ({ signal }) =>
      unwrapList(
        await apiRequest<{ items: NotificationRule[] }>('/admin/notification-rules', { signal }),
      ),
    staleTime: 0,
  });
}

/** Creates (no id) or publishes a new version of (id) a notification rule. */
export function useSaveNotificationRule() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: NotificationRuleUpsert }) =>
      apiRequest<NotificationRule>(
        id ? `/admin/notification-rules/${id}` : '/admin/notification-rules',
        { method: id ? 'PUT' : 'POST', body },
      ),
    onSuccess: after,
  });
}

/** Switches a rule on or off (`POST /admin/notification-rules/:id/status`). */
export function useSetRuleStatus() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      apiRequest<NotificationRule>(`/admin/notification-rules/${id}/status`, {
        method: 'POST',
        body: { isActive },
      }),
    onSuccess: after,
  });
}

/* ---------------------------------------------------------------- notification templates -- */

/** Templates the admin has set (`GET /admin/notification-templates`). */
export function useNotificationTemplates() {
  return useQuery({
    queryKey: [...A7, 'templates'],
    queryFn: async ({ signal }) =>
      unwrapList(
        await apiRequest<{ items: NotificationTemplate[] }>('/admin/notification-templates', {
          signal,
        }),
      ),
    staleTime: 0,
  });
}

/** Sets a template (upsert on event + channel + locale): `PUT /admin/notification-templates`. */
export function useUpsertTemplate() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (body: NotificationTemplateUpsert) =>
      apiRequest<NotificationTemplate>('/admin/notification-templates', { method: 'PUT', body }),
    onSuccess: after,
  });
}

/** Resets a template to the built-in text by deleting the override (`DELETE .../:id`). */
export function useDeleteTemplate() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest<void>(`/admin/notification-templates/${id}`, { method: 'DELETE' }),
    onSuccess: after,
  });
}

/* ------------------------------------------------------------------------------ channels -- */

/** Delivery channels with availability and whether secrets are stored (`GET /admin/channels`). */
export function useChannels() {
  return useQuery({
    queryKey: [...A7, 'channels'],
    queryFn: async ({ signal }) =>
      unwrapList(await apiRequest<{ items: ChannelConfig[] }>('/admin/channels', { signal })),
    staleTime: 0,
  });
}

/** Updates one channel (`PUT /admin/channels/:channel`); secrets are write-only. */
export function useUpdateChannel() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ channel, body }: { channel: NotificationChannel; body: ChannelConfigUpdate }) =>
      apiRequest<ChannelConfig>(`/admin/channels/${channel}`, { method: 'PUT', body }),
    onSuccess: after,
  });
}

/** Who can receive push approvals: devices per user (`GET /admin/push/readiness`). */
export function usePushReadiness() {
  return useQuery({
    queryKey: ['admin', 'push-readiness'],
    queryFn: async ({ signal }) =>
      unwrapList(await apiRequest<{ items: PushReadiness[] }>('/admin/push/readiness', { signal })),
    staleTime: 0,
  });
}

/* ------------------------------------------------------------------------------- jobs -- */

/** Filters of the jobs list. */
export interface JobFilters {
  type?: string;
  status?: string;
}

/** Query key root of the jobs list. */
const JOBS_KEY = ['admin', 'jobs'] as const;

/** Background tasks and the scheduler state (`GET /admin/jobs`), refreshed every 15 s while open. */
export function useJobs(filters: JobFilters) {
  return useQuery({
    queryKey: [...JOBS_KEY, filters],
    queryFn: ({ signal }) =>
      apiRequest<ScheduledTaskPage>(`/admin/jobs${qs({ ...filters, limit: 50 })}`, { signal }),
    refetchInterval: 15_000,
    staleTime: 0,
  });
}

/** Queues a job now (`POST /admin/jobs/:type/run`, 202; audited `SYSTEM.JOB_REQUESTED`). */
export function useRunJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (type: string) =>
      apiRequest<ScheduledTaskItem>(`/admin/jobs/${type}/run`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: JOBS_KEY }),
  });
}

/** Exported audit archives (`GET /admin/audit-archives`, audit.view). */
export function useAuditArchives() {
  return useQuery({
    queryKey: ['audit', 'archives'],
    queryFn: async ({ signal }) =>
      unwrapList(
        await apiRequest<{ items: AuditArchiveItem[] }>('/admin/audit-archives', { signal }),
      ),
    staleTime: 0,
  });
}

/* ------------------------------------------------------------------------ bundles, presets -- */

/** Industry presets (`GET /admin/presets`). */
export function usePresets() {
  return useQuery({
    queryKey: [...A7, 'presets'],
    queryFn: async ({ signal }) =>
      unwrapList(await apiRequest<{ items: PresetSummary[] }>('/admin/presets', { signal })),
    staleTime: 5 * 60_000,
  });
}

/**
 * Plans (`dryRun: true`) or applies (`dryRun: false`) a preset: `POST /admin/presets/:code/apply`.
 * The same hook serves both so the plan the admin saw is what the confirm button applies.
 */
export function useApplyPreset() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ code, dryRun }: { code: string; dryRun: boolean }) =>
      apiRequest<BundleImportResult>(`/admin/presets/${code}/apply`, {
        method: 'POST',
        body: { dryRun },
      }),
    onSuccess: (result) => {
      if (!result.dryRun) after();
    },
  });
}

/** Plans or applies a bundle file: `POST /admin/config/import`. */
export function useImportBundle() {
  const after = useAfterConfigWrite();
  return useMutation({
    mutationFn: ({ bundle, dryRun }: { bundle: unknown; dryRun: boolean }) =>
      apiRequest<BundleImportResult>('/admin/config/import', {
        method: 'POST',
        body: { bundle, dryRun },
      }),
    onSuccess: (result) => {
      if (!result.dryRun) after();
    },
  });
}

/**
 * Downloads the tenant's configuration as a JSON file (`GET /admin/config/export`, audited as
 * `CONFIG.BUNDLE_EXPORTED`). The file holds configuration only: no visitors, no secrets.
 *
 * @param fileName - Name offered to the browser.
 */
export async function downloadConfigBundle(fileName: string): Promise<void> {
  const bundle = await apiRequest<ConfigBundle>('/admin/config/export');
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/* ---------------------------------------------------------------------- saved reports -- */

const SAVED_KEY = ['reports', 'saved'] as const;

/** Saved reports visible to the caller: own, shared and tenant-wide (`GET /reports/saved`). */
export function useSavedReports() {
  return useQuery({
    queryKey: SAVED_KEY,
    queryFn: async ({ signal }) =>
      unwrapList(await apiRequest<{ items: SavedReport[] }>('/reports/saved', { signal })),
    staleTime: 30_000,
  });
}

/** Creates (no id) or updates (id) a saved report. */
export function useSaveReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id?: string; body: SavedReportUpsert }) =>
      apiRequest<SavedReport>(id ? `/reports/saved/${id}` : '/reports/saved', {
        method: id ? 'PUT' : 'POST',
        body,
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: SAVED_KEY }),
  });
}

/** Deletes a saved report (`DELETE /reports/saved/:id`, 204). */
export function useDeleteSavedReport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest<void>(`/reports/saved/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: SAVED_KEY }),
  });
}
