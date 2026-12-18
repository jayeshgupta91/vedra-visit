/**
 * @file config/visitFlags.ts
 * @module web/config
 *
 * The per-visit flags of a visitor type after the tenant / site / gate config overrides are applied
 * (the same rule the API applies when it creates the visit). Kept apart from `appConfig.ts` so the
 * guard route's first download does not carry it: only the check-in screens (lazy) need it.
 */
import type { VisitorType } from '@entrygate/shared';
import type { AppConfig } from './appConfig';

/** The three per-visit flags after the config overrides were applied to the visitor type. */
export interface EffectiveVisitFlags {
  requiresApproval: boolean;
  photoRequired: boolean;
  maxDurationMinutes: number;
}

/**
 * The visitor type's flags with the tenant/site/gate overrides on top, the same rule the API
 * applies when it creates the visit (`visitFlags` in visits.service.ts): an override that is not
 * null wins over the type's own column. (`visit.*` keys have no VISITOR_TYPE scope, so the
 * snapshot's per-type values do not matter here.)
 *
 * @param type - The chosen visitor type.
 * @param config - From {@link useConfig}.
 */
export function effectiveVisitFlags(
  type: Pick<VisitorType, 'requiresApproval' | 'photoRequired' | 'maxDurationMinutes'>,
  config: AppConfig,
): EffectiveVisitFlags {
  return {
    requiresApproval: config.requiresApprovalOverride ?? type.requiresApproval,
    photoRequired: config.photoRequiredOverride ?? type.photoRequired,
    maxDurationMinutes: config.maxDurationOverride ?? type.maxDurationMinutes,
  };
}
