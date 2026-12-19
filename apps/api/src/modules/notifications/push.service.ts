/**
 * @file push.service.ts
 * @module notifications
 *
 * Web Push (SYSTEM_DESIGN §6.3, ROADMAP Step 5, ADR-034): VAPID keys from the environment,
 * device registration (`/push/subscriptions`), the readiness list for admins and the transport
 * that encrypts (aes128gcm) and posts a payload to a push service via the `web-push` library.
 *
 * Privacy (CLAUDE.md rule 5): the payload is built by push-payload.ts (ids + rendered template
 * text). Endpoints are device identifiers: they are never logged, never put into audit records
 * (only the push service host is) and never returned by the API.
 *
 * Tests replace the transport with {@link PushService.setTransport} so nothing leaves the machine.
 *
 * Device limit (SECURITY_PLAN A12): a user keeps at most {@link MAX_PUSH_DEVICES_PER_USER}
 * devices; registering one more removes the least recently seen ones in the same transaction
 * (audited NOTIFY.DEVICE_UNSUBSCRIBED, `reason: DEVICE_LIMIT`), so a signed-in script cannot fill
 * the table with endpoints.
 */
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  NotificationErrorCode,
  type PushDevice,
  type PushPublicKey,
  type PushReadiness,
  type PushSubscribe,
} from '@entrygate/shared';
import { v7 as uuidv7 } from 'uuid';
// Named import on purpose: web-push 4 is a native ES module without a default export, so a
// default import crashes the built API at start-up (Vitest's interop hides this in tests).
import { sendNotification } from 'web-push';
import { APP_ENV, type AppEnv } from '../../common/config/env.js';
import { RequestContext } from '../../common/context/request-context.js';
import { requirePrincipal } from '../../common/context/site-scope.js';
import { AppException } from '../../common/errors/app.exception.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { TenantPrismaService, type TenantTx } from '../../common/prisma/tenant-prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { isAllowedPushEndpoint } from './push-payload.js';

/** Most push devices one user keeps (A12); more than a person's phones, tablets and desktops. */
export const MAX_PUSH_DEVICES_PER_USER = 10;

/** A device to deliver to. */
export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Result of one delivery attempt. */
export type PushOutcome = { ok: true } | { ok: false; gone: boolean; error: string };

/** Sends one encrypted message (swappable for tests). */
export interface PushTransport {
  send(target: PushTarget, payload: string, options: { ttlSeconds: number; urgency: 'high' | 'normal' }): Promise<PushOutcome>;
}

/** A device fails for good after this many consecutive errors (it is then ignored). */
export const MAX_DEVICE_FAILURES = 10;

/** Web Push transport and device registry. */
@Injectable()
export class PushService {
  private transport: PushTransport;

  /**
   * @param env    - VAPID keys.
   * @param db     - Tenant-scoped client.
   * @param prisma - Unscoped client, only to move a browser's subscription between tenants.
   * @param audit  - Audit writer.
   */
  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly db: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {
    this.transport = this.webPushTransport();
  }

  /** @returns Whether VAPID keys are configured (push switched on for this installation). */
  get enabled(): boolean {
    return !!(this.env.VAPID_PUBLIC_KEY && this.env.VAPID_PRIVATE_KEY && this.env.VAPID_SUBJECT);
  }

  /**
   * Replaces the transport (tests).
   *
   * @param transport - Fake transport.
   */
  setTransport(transport: PushTransport): void {
    this.transport = transport;
  }

  /**
   * Sends one message.
   *
   * @param target  - Device.
   * @param payload - JSON text of a PushPayload.
   * @param urgent  - Approval requests are `high` (wake the phone), the rest `normal`.
   * @returns The outcome; `gone` = the subscription no longer exists (404/410).
   */
  send(target: PushTarget, payload: string, urgent: boolean): Promise<PushOutcome> {
    // An approval request is useless after a few minutes; other notices may wait an hour.
    return this.transport.send(target, payload, { ttlSeconds: urgent ? 300 : 3600, urgency: urgent ? 'high' : 'normal' });
  }

  private webPushTransport(): PushTransport {
    return {
      send: async (target, payload, options) => {
        try {
          await sendNotification(target, payload, {
            TTL: options.ttlSeconds,
            urgency: options.urgency,
            vapidDetails: {
              subject: this.env.VAPID_SUBJECT,
              publicKey: this.env.VAPID_PUBLIC_KEY,
              privateKey: this.env.VAPID_PRIVATE_KEY,
            },
            timeout: 10_000,
          });
          return { ok: true };
        } catch (err) {
          const status = (err as { statusCode?: number }).statusCode;
          // Only the status code is kept: the response body may echo the endpoint.
          return {
            ok: false,
            gone: status === 404 || status === 410,
            error: status ? `PUSH_HTTP_${status}` : 'PUSH_NETWORK_ERROR',
          };
        }
      },
    };
  }

  /** @returns The public key for `pushManager.subscribe`, or disabled. */
  publicKey(): PushPublicKey {
    return this.enabled ? { enabled: true, publicKey: this.env.VAPID_PUBLIC_KEY } : { enabled: false, publicKey: null };
  }

  /**
   * Registers (or refreshes) the caller's browser.
   *
   * @param body      - Subscription JSON + optional device id.
   * @param userAgent - Request user agent (shown in the device list).
   * @returns The device.
   * @throws 400 PUSH_ENDPOINT_NOT_ALLOWED for an endpoint outside the push-service allowlist.
   * @sideeffect Audit NOTIFY.DEVICE_SUBSCRIBED (push host only) for a new device.
   */
  async subscribe(body: PushSubscribe, userAgent: string | null): Promise<PushDevice> {
    if (!isAllowedPushEndpoint(body.endpoint)) {
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        NotificationErrorCode.PUSH_ENDPOINT_NOT_ALLOWED,
        'This browser push service is not supported.',
      );
    }
    const principal = requirePrincipal();
    const tenantId = RequestContext.requireTenantId();
    // Deliberately unscoped lookup: an endpoint is one browser; if it was registered under a
    // login of another tenant, that registration is stale (the browser now belongs to this
    // login). The removal runs in THAT tenant's context and is audited in its own trail.
    const elsewhere = await this.prisma.pushSubscription.findMany({
      where: { endpoint: body.endpoint, tenantId: { not: tenantId } },
      select: { id: true, tenantId: true },
    });
    for (const old of elsewhere) {
      await RequestContext.runAsSystem(
        () =>
          this.db.client.$transaction(async (tx) => {
            const { count } = await tx.pushSubscription.deleteMany({ where: { id: old.id } });
            if (count === 0) return; // removed concurrently: nothing to record
            await this.audit.record(tx, {
              action: 'NOTIFY.DEVICE_UNSUBSCRIBED',
              entity: 'PushSubscription',
              entityId: old.id,
              entityLabel: 'Push device',
              meta: { by: 'SYSTEM', reason: 'REGISTERED_IN_OTHER_TENANT' },
            });
          }),
        { tenantId: old.tenantId, name: 'push-registry' },
      );
    }
    const id = await this.db.client.$transaction(async (tx) => {
      const existing = await tx.pushSubscription.findFirst({ where: { endpoint: body.endpoint } });
      const now = new Date();
      const data = {
        userId: principal.userId,
        p256dh: body.keys.p256dh,
        auth: body.keys.auth,
        userAgent: userAgent?.slice(0, 300) ?? null,
        deviceId: body.deviceId ?? null,
        lastSeenAt: now,
        failedCount: 0,
      };
      if (existing) {
        await tx.pushSubscription.update({ where: { id: existing.id }, data });
        if (existing.userId === principal.userId) return existing.id;
      } else {
        await tx.pushSubscription.create({ data: { id: uuidv7(), tenantId, endpoint: body.endpoint, ...data } });
      }
      const row = await tx.pushSubscription.findFirst({ where: { endpoint: body.endpoint }, select: { id: true } });
      await this.audit.record(tx, {
        action: 'NOTIFY.DEVICE_SUBSCRIBED',
        entity: 'PushSubscription',
        entityId: row?.id ?? null,
        entityLabel: 'Push device',
        meta: { pushService: new URL(body.endpoint).hostname, movedFromUser: !!existing },
      });
      // A12: the user now has one device more; drop the least recently seen beyond the limit.
      await this.enforceDeviceLimit(tx, principal.userId, row?.id ?? null);
      return row?.id ?? '';
    });
    const row = await this.db.client.pushSubscription.findFirst({ where: { id } });
    if (!row) throw new Error('Push subscription vanished');
    return toDevice(row);
  }

  /**
   * Keeps at most {@link MAX_PUSH_DEVICES_PER_USER} devices of a user, removing the least
   * recently seen ones (never the one just registered), each audited in the caller's transaction.
   *
   * @param tx     - The subscribe transaction (tenant-scoped).
   * @param userId - The user who just registered a device.
   * @param keepId - The device just registered.
   * @sideeffect Deletes surplus rows; audit NOTIFY.DEVICE_UNSUBSCRIBED (`reason: DEVICE_LIMIT`).
   */
  private async enforceDeviceLimit(tx: TenantTx, userId: string, keepId: string | null): Promise<void> {
    const devices = await tx.pushSubscription.findMany({
      where: { userId },
      select: { id: true, endpoint: true },
      // Newest first; ties broken by id (uuidv7, so creation order).
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
    });
    if (devices.length <= MAX_PUSH_DEVICES_PER_USER) return;
    const keep = new Set(devices.slice(0, MAX_PUSH_DEVICES_PER_USER).map((d) => d.id));
    if (keepId) keep.add(keepId);
    for (const surplus of devices.filter((d) => !keep.has(d.id))) {
      const { count } = await tx.pushSubscription.deleteMany({ where: { id: surplus.id } });
      if (count === 0) continue; // removed concurrently: nothing to record
      await this.audit.record(tx, {
        action: 'NOTIFY.DEVICE_UNSUBSCRIBED',
        entity: 'PushSubscription',
        entityId: surplus.id,
        entityLabel: 'Push device',
        meta: {
          by: 'SYSTEM',
          reason: 'DEVICE_LIMIT',
          limit: MAX_PUSH_DEVICES_PER_USER,
          pushService: new URL(surplus.endpoint).hostname,
        },
      });
    }
  }

  /**
   * Removes one of the caller's devices.
   *
   * @param endpoint - Subscription endpoint.
   * @throws 404 PUSH_SUBSCRIPTION_NOT_FOUND.
   * @sideeffect Audit NOTIFY.DEVICE_UNSUBSCRIBED.
   */
  async unsubscribe(endpoint: string): Promise<void> {
    const principal = requirePrincipal();
    await this.db.client.$transaction(async (tx) => {
      const row = await tx.pushSubscription.findFirst({ where: { endpoint, userId: principal.userId } });
      if (!row) {
        throw new AppException(HttpStatus.NOT_FOUND, NotificationErrorCode.PUSH_SUBSCRIPTION_NOT_FOUND, 'This device is not registered.');
      }
      await tx.pushSubscription.delete({ where: { id: row.id } });
      await this.audit.record(tx, {
        action: 'NOTIFY.DEVICE_UNSUBSCRIBED',
        entity: 'PushSubscription',
        entityId: row.id,
        entityLabel: 'Push device',
        meta: { by: 'USER' },
      });
    });
  }

  /** @returns The caller's devices, newest first. */
  async devices(): Promise<PushDevice[]> {
    const rows = await this.db.client.pushSubscription.findMany({
      where: { userId: requirePrincipal().userId },
      orderBy: { lastSeenAt: 'desc' },
    });
    return rows.map(toDevice);
  }

  /**
   * Who can approve and whether their phones can ring (`GET /admin/push/readiness`).
   *
   * @returns Active users holding approval.decide, with device counts.
   */
  async readiness(): Promise<PushReadiness[]> {
    const users = await this.db.client.user.findMany({
      where: { isActive: true, role: { permissions: { some: { permission: 'approval.decide' } } } },
      select: {
        id: true,
        name: true,
        employeeCode: true,
        role: { select: { code: true } },
        pushSubscriptions: { select: { lastOkAt: true, failedCount: true } },
      },
      orderBy: { name: 'asc' },
      take: 1000,
    });
    return users.map((u) => {
      const ok = u.pushSubscriptions.filter((s) => s.failedCount < MAX_DEVICE_FAILURES);
      const lastOk = ok.map((s) => s.lastOkAt?.getTime() ?? 0).reduce((a, b) => Math.max(a, b), 0);
      return {
        userId: u.id,
        name: u.name,
        employeeCode: u.employeeCode,
        roleCode: u.role.code,
        devices: u.pushSubscriptions.length,
        lastOkAt: lastOk ? new Date(lastOk).toISOString() : null,
        ready: ok.length > 0,
      };
    });
  }
}

/**
 * Maps a subscription row to the contract (endpoint and keys left out).
 *
 * @param row - push_subscriptions row.
 * @returns The device.
 */
export function toDevice(row: {
  id: string;
  userAgent: string | null;
  deviceId: string | null;
  createdAt: Date;
  lastSeenAt: Date;
  lastOkAt: Date | null;
  failedCount: number;
}): PushDevice {
  return {
    id: row.id,
    userAgent: row.userAgent,
    deviceId: row.deviceId,
    createdAt: row.createdAt.toISOString(),
    lastSeenAt: row.lastSeenAt.toISOString(),
    lastOkAt: row.lastOkAt?.toISOString() ?? null,
    failedCount: row.failedCount,
  };
}
