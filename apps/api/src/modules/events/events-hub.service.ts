/**
 * @file events-hub.service.ts
 * @module events
 *
 * The server-sent events hub (SYSTEM_DESIGN §5.9, §6.4; ADR-032): keeps the open `GET /events`
 * connections of this process and pushes small events to the ones allowed to see them.
 *
 *   config.changed      { version, siteId }           tenant (site-specific: users of that site
 *                                                      + config admins)
 *   visit.updated       { visitId, siteId, status }   users with visit.view at that site (or
 *                                                      visit.view_all_sites) + the visit's host
 *                                                      (+ its approvers when a request expired)
 *   approval.requested  { visitId, siteId }           the host the visit waits for (and, through
 *                                                      toUser, ROLE/USER approvers)
 *   approval.escalated  { visitId, siteId, stepIndex } approvers + gate users of the site
 *   approval.callHost   { visitId, siteId }           gate users picked by the ladder (toUser)
 *   notification.created { notificationId, event }    the recipient (toUser)
 *   invite.updated      { inviteId, siteId }          the invite's host, invite.manage users and
 *                                                      gate users of the site (Step 8, ADR-038)
 *
 * Payloads carry ids and codes only, never personal data (CLAUDE.md rule 5): screens refetch.
 *
 * Memory-light for the 2 GB single-process server (§12): one Set per tenant, no buffering (an
 * event for a disconnected screen is lost; the screen refetches on reconnect), one shared
 * heartbeat timer (`: ping` every {@link HEARTBEAT_MS}, which also keeps nginx/proxies from
 * closing idle streams), per-user and global connection caps. Every few heartbeats the sessions
 * behind the open streams are re-checked, so a logout / deactivation / revoked session also ends
 * its live stream (the ticket was only checked at connect time).
 */
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { ConfigChangedEvent, SseEventName } from '@entrygate/shared';
import type { Response } from 'express';
import { PrismaService } from '../../common/prisma/prisma.service.js';

/** Interval of the `: ping` heartbeat comment. */
export const HEARTBEAT_MS = 25_000;
/** Re-check open sessions every N heartbeats (~100 s). */
const SESSION_CHECK_EVERY = 4;
/** Most concurrent streams per user (tabs + devices). */
export const MAX_CONNECTIONS_PER_USER = 5;
/** Most concurrent streams per process (each costs a socket and ~10 KB). */
export const MAX_CONNECTIONS_TOTAL = 500;

/** One open event stream. */
export interface SseClient {
  id: string;
  tenantId: string;
  userId: string;
  /** Refresh-token family of the session that opened the stream. */
  sessionId: string;
  employeeId: string | null;
  siteIds: readonly string[];
  permissions: ReadonlySet<string>;
  res: Response;
}

/** Routing facts of a visit event (internal; only the payload goes on the wire). */
export interface VisitEventTarget {
  visitId: string;
  siteId: string;
  status: string;
  hostEmployeeId: string;
  /** Approvers who were asked and no longer need to answer (their lists must drop the visit). */
  approvers?: { employeeIds: readonly string[]; userIds: readonly string[] };
}

/** Holds open SSE connections and fans events out to them. */
@Injectable()
export class EventsHub implements OnModuleDestroy {
  private readonly logger = new Logger(EventsHub.name);
  private readonly byTenant = new Map<string, Set<SseClient>>();
  private total = 0;
  private timer: NodeJS.Timeout | undefined;
  private beats = 0;

  /**
   * @param prisma - Base client, only for the periodic session re-check, which looks up the
   *                 exact session ids of the open streams across tenants (read-only).
   */
  constructor(private readonly prisma: PrismaService) {}

  /** @returns Number of open streams (health / tests). */
  get connectionCount(): number {
    return this.total;
  }

  /**
   * Can this user open one more stream?
   *
   * @param tenantId - Tenant.
   * @param userId   - User.
   * @returns false when the per-user or global cap is reached.
   */
  canAccept(tenantId: string, userId: string): boolean {
    if (this.total >= MAX_CONNECTIONS_TOTAL) return false;
    let mine = 0;
    for (const c of this.byTenant.get(tenantId) ?? []) if (c.userId === userId) mine += 1;
    return mine < MAX_CONNECTIONS_PER_USER;
  }

  /**
   * Registers an open stream; removes it when the socket closes.
   *
   * @param client - The connection (headers already sent).
   */
  add(client: SseClient): void {
    const set = this.byTenant.get(client.tenantId) ?? new Set<SseClient>();
    set.add(client);
    this.byTenant.set(client.tenantId, set);
    this.total += 1;
    client.res.on('close', () => this.remove(client));
    this.startTimer();
  }

  /** Forgets a stream (idempotent). */
  private remove(client: SseClient): void {
    const set = this.byTenant.get(client.tenantId);
    if (!set?.delete(client)) return;
    this.total -= 1;
    if (set.size === 0) this.byTenant.delete(client.tenantId);
    if (this.total === 0) this.stopTimer();
  }

  /**
   * Writes one event to one stream.
   *
   * @param client - Target.
   * @param name   - Event name.
   * @param data   - JSON payload (ids/codes only).
   */
  send(client: SseClient, name: SseEventName, data: unknown): void {
    try {
      client.res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // A broken socket: drop it; the browser reconnects with a new ticket.
      client.res.end();
      this.remove(client);
    }
  }

  private publish(
    tenantId: string,
    name: SseEventName,
    data: unknown,
    accept: (c: SseClient) => boolean,
  ): void {
    const set = this.byTenant.get(tenantId.toLowerCase());
    if (!set) return;
    for (const client of [...set]) if (accept(client)) this.send(client, name, data);
  }

  /**
   * `config.changed` after a config write committed.
   *
   * @param tenantId - Tenant.
   * @param version  - New config version.
   * @param siteId   - Set when only one site's values changed.
   */
  configChanged(tenantId: string, version: number, siteId: string | null): void {
    const data: ConfigChangedEvent = { version, siteId };
    this.publish(
      tenantId,
      'config.changed',
      data,
      (c) => siteId === null || c.siteIds.includes(siteId) || c.permissions.has('config.manage'),
    );
  }

  /**
   * `visit.updated` after a visit write committed.
   *
   * @param tenantId - Tenant.
   * @param target   - Visit ids, status and its host (for routing only).
   */
  visitUpdated(tenantId: string, target: VisitEventTarget): void {
    const data = { visitId: target.visitId, siteId: target.siteId, status: target.status };
    this.publish(tenantId, 'visit.updated', data, (c) => {
      if (c.employeeId !== null && c.employeeId === target.hostEmployeeId) return true;
      if (target.approvers?.userIds.includes(c.userId)) return true;
      if (c.employeeId !== null && target.approvers?.employeeIds.includes(c.employeeId)) return true;
      if (!c.permissions.has('visit.view')) return false;
      return c.permissions.has('visit.view_all_sites') || c.siteIds.includes(target.siteId);
    });
  }

  /**
   * `invite.updated` after an invite write committed (Step 8, ADR-038): the host's invite list
   * and the guard's expected list refetch. Sent to the invite's host, to `invite.manage` users,
   * and to gate users (`visit.checkin`) of the site.
   *
   * @param tenantId - Tenant.
   * @param target   - Invite, site and host (routing only; the payload is ids only).
   */
  inviteUpdated(
    tenantId: string,
    target: { inviteId: string; siteId: string; hostEmployeeId: string },
  ): void {
    const data = { inviteId: target.inviteId, siteId: target.siteId };
    this.publish(tenantId, 'invite.updated', data, (c) => {
      if (c.employeeId !== null && c.employeeId === target.hostEmployeeId) return true;
      if (c.permissions.has('invite.manage')) return true;
      if (!c.permissions.has('visit.checkin')) return false;
      return c.permissions.has('visit.view_all_sites') || c.siteIds.includes(target.siteId);
    });
  }

  /**
   * `approval.requested`: a visit now waits for this host.
   *
   * @param tenantId - Tenant.
   * @param target   - Visit and host.
   */
  approvalRequested(
    tenantId: string,
    target: { visitId: string; siteId: string; hostEmployeeId: string },
  ): void {
    const data = { visitId: target.visitId, siteId: target.siteId };
    this.publish(
      tenantId,
      'approval.requested',
      data,
      (c) => c.employeeId === target.hostEmployeeId && c.permissions.has('approval.decide'),
    );
  }

  /**
   * An event for one user's open streams (notification router, Step 5): `notification.created`
   * (inbox), `approval.requested` (ring a ROLE/USER approver), `approval.callHost`.
   *
   * @param tenantId - Tenant.
   * @param userId   - Recipient.
   * @param name     - Event name.
   * @param data     - Ids/codes only.
   * @returns Number of streams written to (0 = the user has no open screen).
   */
  toUser(tenantId: string, userId: string, name: SseEventName, data: unknown): number {
    let sent = 0;
    this.publish(tenantId, name, data, (c) => {
      const match = c.userId === userId;
      if (match) sent += 1;
      return match;
    });
    return sent;
  }

  /**
   * `approval.escalated`: a visit's approval moved to its next step. Gate users of the site
   * refresh the waiting list; the previous and the new step's approvers refresh theirs. Other
   * `approval.decide` holders get nothing (they are not involved in this visit).
   *
   * @param tenantId  - Tenant.
   * @param target    - Visit, site and the new step index (the payload).
   * @param approvers - Employees and users of the previous and the new step (routing only).
   */
  approvalEscalated(
    tenantId: string,
    target: { visitId: string; siteId: string; stepIndex: number },
    approvers: { employeeIds: readonly string[]; userIds: readonly string[] },
  ): void {
    const employees = new Set(approvers.employeeIds);
    const users = new Set(approvers.userIds);
    this.publish(tenantId, 'approval.escalated', target, (c) => {
      if (users.has(c.userId) || (c.employeeId !== null && employees.has(c.employeeId))) return true;
      if (!c.permissions.has('visit.view')) return false;
      return c.permissions.has('visit.view_all_sites') || c.siteIds.includes(target.siteId);
    });
  }

  /**
   * `approval.callHost`: the escalation ladder reached SHOW_CALL_HOST_TO_GUARD; gate users of the
   * site show the "Call host" button now.
   *
   * @param tenantId - Tenant.
   * @param target   - Visit and site.
   * @returns Number of streams written to.
   */
  callHost(tenantId: string, target: { visitId: string; siteId: string }): number {
    let sent = 0;
    this.publish(tenantId, 'approval.callHost', target, (c) => {
      const ok =
        c.permissions.has('visit.checkin') &&
        (c.permissions.has('visit.view_all_sites') || c.siteIds.includes(target.siteId));
      if (ok) sent += 1;
      return ok;
    });
    return sent;
  }

  private startTimer(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.beat(), HEARTBEAT_MS);
    // Never keep the process (or a test run) alive just for the heartbeat.
    this.timer.unref();
  }

  private stopTimer(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private async beat(): Promise<void> {
    for (const set of this.byTenant.values()) {
      for (const client of [...set]) {
        try {
          client.res.write(': ping\n\n');
        } catch {
          this.remove(client);
        }
      }
    }
    this.beats += 1;
    if (this.beats % SESSION_CHECK_EVERY === 0) await this.recheckSessions();
  }

  /**
   * Closes streams whose session was revoked (logout, reuse, admin reset) or whose user was
   * deactivated since the stream opened. One query for all open streams.
   */
  async recheckSessions(): Promise<void> {
    const clients = [...this.byTenant.values()].flatMap((s) => [...s]);
    if (clients.length === 0) return;
    try {
      const alive = await this.prisma.refreshToken.findMany({
        where: {
          familyId: { in: [...new Set(clients.map((c) => c.sessionId))] },
          revokedAt: null,
          user: { isActive: true },
        },
        select: { familyId: true, userId: true },
      });
      const ok = new Set(alive.map((r) => `${r.userId}|${r.familyId}`));
      for (const c of clients) {
        if (!ok.has(`${c.userId}|${c.sessionId}`)) {
          c.res.end();
          this.remove(c);
        }
      }
    } catch (err) {
      this.logger.warn(`SSE session re-check failed: ${(err as Error).message}`);
    }
  }

  /** Ends every stream on shutdown so the HTTP server can close. */
  onModuleDestroy(): void {
    this.stopTimer();
    for (const set of this.byTenant.values()) for (const c of set) c.res.end();
    this.byTenant.clear();
    this.total = 0;
  }
}
