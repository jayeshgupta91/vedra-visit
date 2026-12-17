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
