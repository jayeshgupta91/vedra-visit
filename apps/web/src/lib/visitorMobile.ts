/**
 * @file lib/visitorMobile.ts
 * @module web/lib
 *
 * Which visitor mobile a screen shows (ADR-049). The API adds the full number (`visitor.mobile`)
 * only for users with `visitor.mobile_view` (every default role except GUARD); everyone gets the
 * masked `mobileMasked` (`98xxxxxx21`). Screens show `mobile ?? mobileMasked`; the printed badge
 * and the offline evacuation copy always use the masked one. The `VisitorMobile` component renders
 * the same choice with a `tel:` link.
 */
import type { VisitSummary } from '@entrygate/shared';

/** The two mobile fields of a visit summary. */
export type VisitorMobileFields = Pick<VisitSummary['visitor'], 'mobile' | 'mobileMasked'>;

/**
 * The number to show as plain text: the full one when the API sent it, else the masked one.
 *
 * @param visitor - The visitor of a `VisitSummary`.
 */
export function visitorMobileText(visitor: VisitorMobileFields): string {
  return visitor.mobile ?? visitor.mobileMasked;
}
