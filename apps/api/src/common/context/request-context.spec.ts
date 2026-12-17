/**
 * @file request-context.spec.ts
 * @module common/context
 *
 * Tests the AsyncLocalStorage request context: values survive awaits, requests don't see each
 * other's context, the tenant can't change mid-request, SYSTEM actors for jobs, and the
 * middleware's handling of untrusted headers.
 */
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { RequestContext, createContextStore } from './request-context.js';
import { requestContextMiddleware } from './request-context.middleware.js';

const T1 = '0193f5d2-7c1a-7b3e-9f00-0000000000a1';
const T2 = '0193f5d2-7c1a-7b3e-9f00-0000000000a2';

describe('RequestContext', () => {
  it('keeps the store across awaits and isolates concurrent runs', async () => {
    const seen: string[] = [];
    const work = (tenant: string, delay: number) =>
      RequestContext.run(createContextStore({ tenantId: tenant }), async () => {
        await new Promise((r) => setTimeout(r, delay));
        seen.push(RequestContext.requireTenantId());
      });
    await Promise.all([work(T1, 20), work(T2, 5)]);
    expect(seen.sort()).toEqual([T1, T2].sort());
    expect(RequestContext.current()).toBeUndefined();
  });

  it('refuses to change the tenant of a request', () => {
    RequestContext.run(createContextStore(), () => {
      RequestContext.setTenant(T1);
      RequestContext.setTenant(T1);
      expect(() => RequestContext.setTenant(T2)).toThrow(/cannot change/);
    });
  });

  it('throws outside a context or without a tenant', () => {
    expect(() => RequestContext.get()).toThrow();
    RequestContext.run(createContextStore(), () => {
      expect(() => RequestContext.requireTenantId()).toThrow(/no tenant/);
    });
  });

  it('runs jobs as the SYSTEM actor', () => {
    RequestContext.runAsSystem(
      () => {
        const ctx = RequestContext.get();
        expect(ctx.actor).toEqual({
          type: 'SYSTEM',
          userId: null,
          name: 'retention',
          roleCode: null,
        });
        expect(ctx.tenantId).toBe(T1);
        expect(ctx.requestId).toMatch(/^[0-9a-f-]{36}$/);
      },
      { tenantId: T1, name: 'retention' },
    );
  });

  it('sets the USER actor from a principal', () => {
    RequestContext.run(createContextStore(), () => {
      RequestContext.setPrincipal({
        userId: 'u1',
        tenantId: T1,
        name: 'Demo Guard',
        roleCode: 'GUARD',
        permissions: new Set(['visit.checkin']),
        siteIds: [],
        sessionId: 's1',
      });
      expect(RequestContext.get().actor).toEqual({
        type: 'USER',
        userId: 'u1',
        name: 'Demo Guard',
        roleCode: 'GUARD',
      });
      expect(RequestContext.requireTenantId()).toBe(T1);
    });
  });
});

describe('requestContextMiddleware', () => {
  function runMiddleware(headers: Record<string, string>) {
    const req = { headers, ip: '10.0.0.7' } as unknown as Request;
    const setHeader = vi.fn();
    const res = { setHeader } as unknown as Response;
    let store: ReturnType<typeof RequestContext.current>;
    const next: NextFunction = () => {
      store = RequestContext.current();
    };
    requestContextMiddleware(req, res, next);
    return { store, setHeader };
  }

  it('takes valid headers and echoes the request id', () => {
    const gate = '0193F5D2-7C1A-7B3E-9F00-0000000000C1';
    const { store, setHeader } = runMiddleware({
      'x-request-id': 'abc-123',
      'x-device-id': 'device_1',
      'x-gate-id': gate,
      'user-agent': 'Mozilla/5.0',
    });
    expect(store).toMatchObject({
      requestId: 'abc-123',
      deviceId: 'device_1',
      requestedGateId: gate.toLowerCase(),
      gateId: null,
      ip: '10.0.0.7',
      userAgent: 'Mozilla/5.0',
      tenantId: null,
      actor: { type: 'PUBLIC' },
    });
    expect(setHeader).toHaveBeenCalledWith('x-request-id', 'abc-123');
  });

  it('replaces or drops malformed header values', () => {
    const { store } = runMiddleware({
      'x-request-id': 'bad id\nwith newline',
      'x-device-id': '<script>',
      'x-gate-id': 'not-a-uuid',
      'user-agent': 'x'.repeat(2000),
    });
    expect(store?.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(store?.deviceId).toBeNull();
    expect(store?.requestedGateId).toBeNull();
    expect(store?.userAgent).toHaveLength(512);
  });
});
