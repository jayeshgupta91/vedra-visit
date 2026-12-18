/**
 * @file sse-tickets.ts
 * @module events
 *
 * One-time tickets for opening an event stream (ADR-032). The browser's EventSource cannot send
 * an Authorization header and the access token must not travel in a URL (it would land in proxy
 * logs and browser history for 15 minutes). So the page exchanges its Bearer token for a ticket
 * (`POST /events/ticket`) and opens `GET /events?ticket=…` at once.
 *
 * A ticket: 256 random bits, valid {@link TICKET_TTL_MS}, usable once, bound to the user, tenant
 * and session that asked for it. Only its SHA-256 is kept (a memory dump does not yield usable
 * tickets). In memory: one API process (§12), and a ticket lost in a restart just means the page
 * asks for a new one.
 */
import { createHash, randomBytes } from 'node:crypto';

/** Lifetime of a ticket. */
export const TICKET_TTL_MS = 30_000;
/** Outstanding (unused) tickets per user; more are refused until some expire or are used. */
export const MAX_TICKETS_PER_USER = 10;
/** Upper bound of the whole store (memory guard). */
const MAX_TICKETS_TOTAL = 5_000;

/** What a ticket stands for. */
export interface SseTicketGrant {
  tenantId: string;
  userId: string;
  sessionId: string;
  /** Validated gate of the device that asked (for site scoping), or null. */
  gateId: string | null;
  siteId: string | null;
  expiresAt: number;
}

function hash(ticket: string): string {
  return createHash('sha256').update(ticket).digest('hex');
}

/** In-memory single-use ticket store. */
export class SseTicketStore {
  private readonly grants = new Map<string, SseTicketGrant>();

  /**
   * Issues a ticket.
   *
   * @param grant - Who and where (expiry is set here).
   * @param now   - Clock (tests).
   * @returns The ticket, or null when the user (or the store) has too many outstanding.
   */
  issue(grant: Omit<SseTicketGrant, 'expiresAt'>, now = Date.now()): string | null {
    this.sweep(now);
    let mine = 0;
    for (const g of this.grants.values()) if (g.userId === grant.userId) mine += 1;
    if (mine >= MAX_TICKETS_PER_USER || this.grants.size >= MAX_TICKETS_TOTAL) return null;
    const ticket = randomBytes(32).toString('base64url');
    this.grants.set(hash(ticket), { ...grant, expiresAt: now + TICKET_TTL_MS });
    return ticket;
  }

  /**
   * Redeems a ticket (once).
   *
   * @param ticket - As received in the query string.
   * @param now    - Clock (tests).
   * @returns The grant, or null when unknown, used or expired.
   */
  consume(ticket: string, now = Date.now()): SseTicketGrant | null {
    const key = hash(ticket);
    const grant = this.grants.get(key);
    if (!grant) return null;
    this.grants.delete(key);
    return grant.expiresAt > now ? grant : null;
  }

  /** Drops expired tickets. */
  private sweep(now: number): void {
    for (const [key, g] of this.grants) if (g.expiresAt <= now) this.grants.delete(key);
  }
}
