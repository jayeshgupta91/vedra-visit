/**
 * @file events.controller.ts
 * @module events
 *
 * Live updates over server-sent events (SYSTEM_DESIGN §5.9, §8 `GET /events`; ADR-032):
 *   POST /events/ticket   any signed-in user   → { ticket, expiresIn } (single use, 30 s)
 *   GET  /events?ticket=  ticket (no Bearer)   → text/event-stream
 *
 * `GET /events` is marked `@Public()` only because EventSource cannot send the Authorization
 * header; it is NOT anonymous: the ticket was issued to an authenticated session, and the user
 * and that session are re-checked (active user, ACTIVE tenant, session not revoked) before the
 * stream opens, exactly as JwtAuthGuard does. Neither route changes state, so neither is audited.
 */
import { Controller, Get, HttpCode, HttpStatus, Post, Query, Res } from '@nestjs/common';
import { ConfigErrorCode, type SseTicket } from '@entrygate/shared';
import type { Response } from 'express';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { Public } from '../../common/auth/auth.decorators.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { TenantPrismaService } from '../../common/prisma/tenant-prisma.service.js';
import { ZodValidationPipe } from '../../common/validation/zod-validation.pipe.js';
import { UsersService, effectivePermissions } from '../users/users.service.js';
import { EventsHub, HEARTBEAT_MS, MAX_CONNECTIONS_PER_USER } from './events-hub.service.js';
import { SseTicketStore, TICKET_TTL_MS } from './sse-tickets.js';

/** `?ticket=`: base64url of 32 bytes = 43 characters. */
export const TICKET_PIPE = new ZodValidationPipe(z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional());

function invalidTicket(): AppException {
  return new AppException(
    HttpStatus.UNAUTHORIZED,
    ConfigErrorCode.SSE_TICKET_INVALID,
    'The live-update ticket is invalid or expired. Request a new one.',
  );
}

function tooMany(): AppException {
  return new AppException(
    HttpStatus.TOO_MANY_REQUESTS,
    ConfigErrorCode.SSE_TOO_MANY_CONNECTIONS,
    'Too many live-update connections are open. Close other tabs and try again.',
    { max: MAX_CONNECTIONS_PER_USER },
  );
}

/** SSE ticket + stream. */
@Controller('events')
export class EventsController {
  /**
   * @param hub     - Open connections.
   * @param tickets - Ticket store.
   * @param users   - Re-loads the user with permissions at connect time.
   * @param db      - Session check.
   */
  constructor(
    private readonly hub: EventsHub,
    private readonly tickets: SseTicketStore,
    private readonly users: UsersService,
    private readonly db: TenantPrismaService,
  ) {}

  /**
   * Issues a one-time ticket for `GET /events`.
   *
   * @returns `{ ticket, expiresIn }`.
   * @throws AppException 429 SSE_TOO_MANY_CONNECTIONS when the user holds too many unused tickets.
   */
  @Post('ticket')
  @HttpCode(200)
  ticket(): SseTicket {
    const principal = requirePrincipal();
    const ctx = RequestContext.get();
    const ticket = this.tickets.issue({
      tenantId: principal.tenantId,
      userId: principal.userId,
      sessionId: principal.sessionId,
      gateId: ctx.gateId,
      siteId: ctx.siteId,
    });
    if (!ticket) throw tooMany();
    return { ticket, expiresIn: TICKET_TTL_MS / 1000 };
  }

  /**
   * Opens the event stream. Sends `retry`, then `ready`, then events and `: ping` comments.
   *
   * @param rawTicket - `?ticket=`.
   * @param res       - Raw response, kept open until the client disconnects.
   * @throws AppException 401 SSE_TICKET_INVALID (also for a revoked session or inactive user),
   *         429 SSE_TOO_MANY_CONNECTIONS.
   */
  @Get()
  @Public()
  async stream(
    @Query('ticket', TICKET_PIPE) rawTicket: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const grant = rawTicket ? this.tickets.consume(rawTicket) : null;
    if (!grant) throw invalidTicket();
    RequestContext.setTenant(grant.tenantId);
    const [user, session] = await Promise.all([
      this.users.findActiveWithAccess(grant.userId),
      this.db.client.refreshToken.findFirst({
        where: { familyId: grant.sessionId, userId: grant.userId, revokedAt: null },
        select: { id: true },
      }),
    ]);
    if (!user || !session) throw invalidTicket();
    if (!this.hub.canAccept(grant.tenantId, user.id)) throw tooMany();

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    // nginx: do not buffer the stream (SYSTEM_DESIGN §14).
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    res.write('retry: 5000\n\n');

    const client = {
      id: uuidv7(),
      tenantId: grant.tenantId.toLowerCase(),
      userId: user.id,
      sessionId: grant.sessionId,
      employeeId: user.employeeId,
      siteIds: user.siteIds,
      permissions: new Set<string>(effectivePermissions(user)),
      res,
    };
    this.hub.add(client);
    this.hub.send(client, 'ready', {
      connectionId: client.id,
      heartbeatSeconds: HEARTBEAT_MS / 1000,
    });
  }
}
