/**
 * @file contracts/jobs.ts
 * @module shared/contracts
 *
 * Background jobs, audit archives, saved reports and the per-tenant PWA manifest
 * (ROADMAP Steps 5–7; SYSTEM_DESIGN §6.5, §11.4, §9.2; ADR-034).
 *
 * Routes (all `/api/v1`):
 *   GET  /admin/jobs?type=&status=&limit=          config.manage | audit.view → { items: ScheduledTaskItem[], scheduler }
 *   POST /admin/jobs/:type/run                     config.manage | audit.view → ScheduledTaskItem (queued now;
 *                                                  audited SYSTEM.JOB_REQUESTED). `:type` ∈ MANUAL_JOB_TYPES
 *   GET  /admin/audit-archives                     audit.view → { items: AuditArchiveItem[] }
 *   GET  /reports/saved                            report.view → { items: SavedReport[] } (own + shared + tenant-wide)
 *   POST /reports/saved                            report.view  SavedReportUpsert → SavedReport (ADMIN.SAVED_REPORT_CREATED)
 *   PUT  /reports/saved/:id                        report.view  SavedReportUpsert → SavedReport (owner, or config.manage
 *                                                  for tenant-wide ones) (ADMIN.SAVED_REPORT_UPDATED)
 *   DELETE /reports/saved/:id                      report.view → 204 (ADMIN.SAVED_REPORT_DELETED)
 *   GET  /pwa/manifest.webmanifest?tenant=<slug>   PUBLIC → Web App Manifest from `branding.*`
 */
import { z } from 'zod';
import {
  MANUAL_JOB_TYPES,
  SCHEDULED_TASK_STATUSES,
  SCHEDULED_TASK_TYPES,
} from '../config/codes.js';

const Uuid = z.uuid();
const IsoDateTime = z.iso.datetime({ offset: true });

/** Error codes of the job, archive and saved-report routes. */
export const JobErrorCode = {
  /** 404: the saved report does not exist or is not visible to the caller. */
  SAVED_REPORT_NOT_FOUND: 'SAVED_REPORT_NOT_FOUND',
  /** 409: the caller already has a report with this name. */
  SAVED_REPORT_NAME_TAKEN: 'SAVED_REPORT_NAME_TAKEN',
  /** 403: only the owner (or a config admin for tenant-wide reports) may change it. */
  SAVED_REPORT_NOT_OWNER: 'SAVED_REPORT_NOT_OWNER',
} as const;
/** A job error code. */
export type JobErrorCode = (typeof JobErrorCode)[keyof typeof JobErrorCode];

/** Path param of `POST /admin/jobs/:type/run`. */
export const ManualJobTypeSchema = z.enum(MANUAL_JOB_TYPES);

/** Query of `GET /admin/jobs`. */
export const ScheduledTaskQuerySchema = z.object({
  type: z.enum(SCHEDULED_TASK_TYPES).optional(),
  status: z.enum(SCHEDULED_TASK_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** One background task (payload omitted: ids only, of no use on screen). */
export const ScheduledTaskItemSchema = z.object({
  id: Uuid,
  type: z.string(),
  status: z.enum(SCHEDULED_TASK_STATUSES),
  runAt: IsoDateTime,
  attempts: z.number().int(),
  maxAttempts: z.number().int(),
  lastError: z.string().nullable(),
  completedAt: IsoDateTime.nullable(),
  /** Short result of a finished job, e.g. `{ purged: 12 }` (counts only). */
  result: z.record(z.string(), z.unknown()).nullable(),
  createdAt: IsoDateTime,
});
/** A scheduled task row. */
export type ScheduledTaskItem = z.infer<typeof ScheduledTaskItemSchema>;

/** `GET /admin/jobs` response. */
export const ScheduledTaskPageSchema = z.object({
  items: z.array(ScheduledTaskItemSchema),
  /** Whether this API process runs the poller (false in tests or with SCHEDULER_ENABLED=false). */
  scheduler: z.object({ running: z.boolean(), pollSeconds: z.number().int() }),
});
/** Jobs page. */
export type ScheduledTaskPage = z.infer<typeof ScheduledTaskPageSchema>;

/** One exported audit archive (§11.4). */
export const AuditArchiveItemSchema = z.object({
  id: Uuid,
  fromSeq: z.string(),
  toSeq: z.string(),
  fromAt: IsoDateTime,
  toAt: IsoDateTime,
  rowCount: z.number().int(),
  lastHash: z.string(),
  filePath: z.string(),
  fileSha256: z.string(),
  fileBytes: z.string(),
  createdAt: IsoDateTime,
});
/** An audit archive. */
export type AuditArchiveItem = z.infer<typeof AuditArchiveItemSchema>;

/* ------------------------------------------------------------------------ saved reports -- */

/** What a saved report stores (the Reports screen's filters and columns). */
export const SavedReportDefinitionSchema = z.object({
  report: z.enum(['VISITS', 'SUMMARY']),
  /** Relative range in days back from today, or an absolute range. */
  range: z.union([
    z.object({ lastDays: z.number().int().min(1).max(366) }),
    z.object({ from: z.iso.date(), to: z.iso.date() }),
  ]),
  filters: z
    .object({
      status: z.string().max(30).optional(),
      visitorTypeCodes: z.array(z.string().max(40)).max(20).optional(),
      siteIds: z.array(Uuid).max(50).optional(),
      hostEmployeeId: Uuid.optional(),
      department: z.string().max(100).optional(),
      q: z.string().max(100).optional(),
    })
    .default({}),
  columns: z.array(z.string().max(60)).max(40).default([]),
  groupBy: z.enum(['DAY', 'TYPE', 'HOST', 'GATE']).nullable().default(null),
});
/** A saved report definition. */
export type SavedReportDefinition = z.infer<typeof SavedReportDefinitionSchema>;

/** `POST|PUT /reports/saved` body. `tenantWide` needs config.manage. */
export const SavedReportUpsertSchema = z.object({
  name: z.string().trim().min(1).max(100),
  definition: SavedReportDefinitionSchema,
  isShared: z.boolean().default(false),
  tenantWide: z.boolean().default(false),
});
/** Saved report body. */
export type SavedReportUpsert = z.input<typeof SavedReportUpsertSchema>;

/** A saved report. */
export const SavedReportSchema = z.object({
  id: Uuid,
  name: z.string(),
  definition: SavedReportDefinitionSchema,
  isShared: z.boolean(),
  tenantWide: z.boolean(),
  /** The caller owns it (or may manage it as a config admin). */
  canEdit: z.boolean(),
  ownerName: z.string().nullable(),
  updatedAt: IsoDateTime,
});
/** A saved report. */
export type SavedReport = z.infer<typeof SavedReportSchema>;

/* --------------------------------------------------------------------------------- PWA -- */

/** Query of `GET /pwa/manifest.webmanifest`. Unknown slug → the product default manifest. */
export const PwaManifestQuerySchema = z.object({
  tenant: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,39}$/)
    .optional(),
});

/** One icon of the Web App Manifest. */
export interface PwaManifestIcon {
  src: string;
  sizes: string;
  type?: string;
  purpose?: 'any' | 'maskable' | 'monochrome';
}

/**
 * `GET /pwa/manifest.webmanifest` response (W3C Web App Manifest, the subset the app uses).
 * Built from `branding.appName`, `branding.shortName`, `branding.primaryColor`,
 * `branding.backgroundColor` and `i18n.defaultLocale` of the tenant; icons stay the product's.
 */
export interface PwaManifest {
  id: string;
  name: string;
  short_name: string;
  description: string;
  theme_color: string;
  background_color: string;
  display: 'standalone';
  orientation: 'any';
  start_url: string;
  scope: string;
  lang: string;
  icons: PwaManifestIcon[];
  shortcuts: Array<{ name: string; url: string; icons: PwaManifestIcon[] }>;
}
