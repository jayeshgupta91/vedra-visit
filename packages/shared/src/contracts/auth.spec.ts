/**
 * @file contracts/auth.spec.ts
 * @module shared/contracts
 *
 * Checks the auth contract schemas (ROADMAP §3.1, ADR-041): input normalisation, rejection of
 * malformed input, and that a well-formed user payload parses.
 */
import { describe, expect, it } from 'vitest';
import { AuthTokenResponseSchema, LoginRequestSchema } from './auth.js';
import { AUDIT_ACTIONS, categoryOfAction } from '../enums.js';

describe('LoginRequestSchema', () => {
  it('trims and lower-cases an email; the organisation is optional', () => {
    const parsed = LoginRequestSchema.parse({ login: '  Admin@Example.COM ', password: 'x' });
    expect(parsed).toEqual({ login: 'admin@example.com', password: 'x' });
  });

  it.each(['9820011001', '+91 98200 11001', '+919820011001', '098200-11001'])(
    'normalises the mobile %s to 10 digits',
    (login) => {
      expect(LoginRequestSchema.parse({ login, password: 'x' }).login).toBe('9820011001');
    },
  );

  it('normalises the organisation code', () => {
    const parsed = LoginRequestSchema.parse({
      login: 'a@b.co',
      password: 'x',
      tenantSlug: ' Demo ',
    });
    expect(parsed.tenantSlug).toBe('demo');
  });

  it('still accepts the older `email` field (cached app versions)', () => {
    expect(LoginRequestSchema.parse({ email: 'Guard@Demo.local', password: 'x' }).login).toBe(
      'guard@demo.local',
    );
  });

  it.each(['no@', '12345', 'E001', 'E\u0000'])('rejects %j', (login) => {
    const result = LoginRequestSchema.safeParse({ login, password: 'x' });
    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual(['login']);
  });

  it('rejects an empty password', () => {
    const result = LoginRequestSchema.safeParse({ login: 'a@b.co', password: '' });
    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual(['password']);
  });
});

describe('AuthTokenResponseSchema', () => {
  it('parses a complete response and rejects unknown permissions', () => {
    const user = {
      id: '0193f5d2-7c1a-7b3e-9f00-000000000001',
      name: 'Demo Admin',
      role: { code: 'ADMIN', name: 'Administrator' },
      permissions: ['config.manage', 'audit.view'],
      tenant: { id: '0193f5d2-7c1a-7b3e-9f00-000000000002', name: 'Demo', slug: 'demo' },
      sites: [{ id: '0193f5d2-7c1a-7b3e-9f00-000000000003', name: 'HQ', code: 'HQ' }],
    };
    expect(AuthTokenResponseSchema.parse({ accessToken: 't', expiresIn: 900, user }).user).toEqual(
      user,
    );
    const bad = { ...user, permissions: ['visit.delete'] };
    expect(
      AuthTokenResponseSchema.safeParse({ accessToken: 't', expiresIn: 900, user: bad }).success,
    ).toBe(false);
  });
});

describe('audit actions', () => {
  it('follow CATEGORY.PAST_TENSE_VERB and map to their category', () => {
    for (const action of AUDIT_ACTIONS) expect(action).toMatch(/^[A-Z_]+\.[A-Z_]+$/);
    expect(categoryOfAction('AUTH.LOGIN_FAILED')).toBe('AUTH');
    expect(categoryOfAction('SECURITY.RATE_LIMITED')).toBe('SECURITY');
  });
});
