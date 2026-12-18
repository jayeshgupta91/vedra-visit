/**
 * @file i18n/admin7.ts
 * @module web/i18n
 *
 * Registers the admin-only label dictionary (enAdmin7.ts: approval policies, notifications,
 * presets, jobs, saved reports, user activity; ADR-037) with the label resolver. A side-effect
 * module like screens.ts: `app/routes.tsx` imports it dynamically with the admin and auditor
 * layouts, so these labels are a separate chunk the guard route never downloads. The Hindi
 * counterpart (hiAdmin7.ts) is loaded by `loadLanguage('hi')`. Tests import it from the setup.
 */
import { enAdmin7 } from './enAdmin7';
import { registerLabels } from './labels';

registerLabels('en', enAdmin7);
