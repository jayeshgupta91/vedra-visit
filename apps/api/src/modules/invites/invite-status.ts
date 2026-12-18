/**
 * @file invite-status.ts
 * @module invites
 *
 * Keeps `invites.status` in step with its people (ADR-038). Called in the SAME transaction as
 * every change of an invited visit: arrival (VisitsService.create), cancel of one person, the
 * no-show job. It locks the invite row first, so two guards admitting the last two people of an
 * invite at the same second serialise here and the second one sees the first one's commit
 * (READ COMMITTED re-reads per statement) instead of leaving the invite ACTIVE forever.
 *
 * A plain function (not a provider) so the visits module can use it without a module cycle
 * (InvitesModule is imported by VisitsModule, never the other way round).
 */
import {
  type AuditAction,
  type InviteStatus,
  deriveInviteStatus,
  inviteVisitorState,
} from '@entrygate/shared';
import { Prisma } from '../../generated/prisma/client.js';
import { RequestContext } from '../../common/context/request-context.js';
import type { TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { localDate } from '../../common/time/zoned.js';
import type { AuditService } from '../audit/audit.service.js';
import { inviteAuditLabel } from './invite-rules.js';

/** What a status refresh found (for the after-commit SSE event). */
export interface InviteRefresh {
  inviteId: string;
  siteId: string;
  hostEmployeeId: string;
  status: InviteStatus;
  /** true when the stored status changed (and an audit record was written). */
  changed: boolean;
}

/**
 * Locks an invite row for the rest of the transaction (`SELECT … FOR UPDATE`).
 * Raw SQL is not tenant-scoped, so the tenant condition is explicit.
 *
 * @param tx       - The caller's transaction.
 * @param inviteId - Invite id.
 */
export async function lockInvite(tx: TenantTx, inviteId: string): Promise<void> {
  const tenantId = RequestContext.requireTenantId();
  await tx.$queryRaw(Prisma.sql`
    SELECT id FROM invites WHERE id = ${inviteId}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`);
}

/**
 * Recomputes an invite's status from its visits and stores it when it changed.
 *
 * @param tx       - The caller's transaction (the visit change must already be written in it).
 * @param audit    - Audit writer.
 * @param inviteId - Invite id.
 * @param now      - Time of the change.
 * @param cause    - Why it is re-checked (audit meta), e.g. `ARRIVAL`, `VISITOR_CANCELLED`, `JOB`.
 * @returns The invite's routing facts and status, or null when it does not exist.
 * @sideeffect Locks the invite row; on a change writes `INVITE.COMPLETED` / `INVITE.EXPIRED` /
 *             `INVITE.CANCELLED` (all people cancelled) in the same transaction.
 */
export async function refreshInviteStatus(
  tx: TenantTx,
  audit: AuditService,
  inviteId: string,
  now: Date,
  cause: string,
): Promise<InviteRefresh | null> {
  await lockInvite(tx, inviteId);
  const invite = await tx.invite.findFirst({
    where: { id: inviteId },
    select: {
      id: true,
      status: true,
      siteId: true,
      hostEmployeeId: true,
      expectedFrom: true,
      visitorCount: true,
      site: { select: { timezone: true } },
      visits: { select: { status: true } },
    },
  });
  if (!invite) return null;
  const current = invite.status as InviteStatus;
  const next = deriveInviteStatus(
    current,
    invite.visits.map((v) => inviteVisitorState(v.status)),
  );
  const facts = {
    inviteId: invite.id,
    siteId: invite.siteId,
    hostEmployeeId: invite.hostEmployeeId,
    status: next,
  };
  if (next === current) return { ...facts, changed: false };
  await tx.invite.update({
    where: { id: invite.id },
    // CHECK invites_cancelled_check: CANCELLED ⇔ cancelled_at set (everybody was taken off).
    data: { status: next, ...(next === 'CANCELLED' ? { cancelledAt: now } : {}) },
  });
  const action: AuditAction =
    next === 'COMPLETED' ? 'INVITE.COMPLETED' : next === 'EXPIRED' ? 'INVITE.EXPIRED' : 'INVITE.CANCELLED';
  await audit.record(tx, {
    action,
    entity: 'Invite',
    entityId: invite.id,
    entityLabel: inviteAuditLabel(localDate(invite.expectedFrom, invite.site.timezone), invite.visitorCount),
    changes: [{ field: 'status', from: current, to: next }],
    meta: { cause },
  });
  return { ...facts, changed: true };
}
