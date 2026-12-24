/**
 * @file index.ts
 * @module shared
 *
 * Public entry point of `@entrygate/shared`. Everything here must run in both Node (API) and
 * the browser (web app): no Node built-ins, no DOM APIs.
 */
export * from './enums.js';
export * from './config/permissions.js';
export * from './contracts/errors.js';
export * from './contracts/auth.js';
export * from './contracts/health.js';
export * from './contracts/audit.js';
export * from './audit/canonical-json.js';
export * from './contracts/forms.js';
export * from './contracts/visits.js';
export * from './contracts/visitor-identifier.js';
export * from './contracts/admin-users.js';
export * from './contracts/security.js';
export * from './contracts/org-admin.js';
// Config Core + forms/flows (ROADMAP Steps 2–3, ADR-032).
export * from './config/codes.js';
export * from './config/badge-number.js';
export * from './config/time-format.js';
export * from './config/registry.js';
export * from './config/resolve.js';
export * from './rules/json-logic.js';
export * from './contracts/config.js';
export * from './contracts/rules.js';
export * from './contracts/flows.js';
export * from './contracts/lookups.js';
export * from './contracts/labels.js';
export * from './contracts/badges.js';
// Approvals, notifications, jobs, bundles/presets (ROADMAP Steps 5–7, ADR-034).
export * from './contracts/approvals.js';
export * from './contracts/notifications.js';
export * from './contracts/jobs.js';
export * from './contracts/bundles.js';
export * from './presets/index.js';
// Pre-registration / invites (Phase 2 Step 8, ADR-038).
export * from './contracts/invites.js';
