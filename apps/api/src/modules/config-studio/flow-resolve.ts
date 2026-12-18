/**
 * @file flow-resolve.ts
 * @module config-studio
 *
 * Picks the check-in flow a device runs (SYSTEM_DESIGN §5.6, ADR-032). Flows are scoped by
 * visitor type, site and gate (each NULL = "any"); the most specific ACTIVE flow that matches
 * wins, in this order:
 *
 *   type + gate  >  type + site  >  type  >  gate  >  site  >  tenant default (all NULL)
 *
 * A visitor-type match beats any location match because the type changes WHICH steps exist
 * (a vendor needs ID proof), while a location only tunes them. Pure, so it is unit-tested and
 * shared by `GET /checkin-flow` and `POST /visits` (which records the flow it used).
 */

/** The scope columns of a flow (and of a request). */
export interface FlowScopeRow {
  visitorTypeId: string | null;
  siteId: string | null;
  gateId: string | null;
}

/** What the device is resolving for. */
export interface FlowRequest {
  visitorTypeId: string | null;
  siteId: string | null;
  gateId: string | null;
}

/**
 * Specificity of a flow for a request, or -1 when it does not apply.
 *
 * @param flow - Scope columns.
 * @param req  - Request.
 * @returns 5 (type+gate) … 0 (tenant default), -1 = no match.
 */
export function flowSpecificity(flow: FlowScopeRow, req: FlowRequest): number {
  const same = (a: string | null, b: string | null): boolean =>
    a === null || (b !== null && a.toLowerCase() === b.toLowerCase());
  if (!same(flow.visitorTypeId, req.visitorTypeId)) return -1;
  if (!same(flow.siteId, req.siteId)) return -1;
  if (!same(flow.gateId, req.gateId)) return -1;
  const type = flow.visitorTypeId !== null ? 3 : 0;
  const location = flow.gateId !== null ? 2 : flow.siteId !== null ? 1 : 0;
  return type + location;
}

/**
 * The best ACTIVE flow for a request.
 *
 * @param flows - Candidate flows (inactive ones are skipped).
 * @param req   - Request.
 * @returns The winning flow, or null (use DEFAULT_CHECKIN_FLOW).
 */
export function pickFlow<T extends FlowScopeRow & { isActive: boolean }>(
  flows: readonly T[],
  req: FlowRequest,
): T | null {
  let best: T | null = null;
  let bestScore = -1;
  for (const f of flows) {
    if (!f.isActive) continue;
    const score = flowSpecificity(f, req);
    // The DB allows one active flow per exact scope, so equal scores cannot both match.
    if (score > bestScore) {
      best = f;
      bestScore = score;
    }
  }
  return best;
}
