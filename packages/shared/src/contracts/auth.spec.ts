/**
 * @file contracts/auth.spec.ts
 * @module shared/contracts
 *
 * Checks the step-1 auth contract schemas (ROADMAP §3.1): input normalisation, rejection of
 * malformed input, and that a well-formed user payload parses.
 */
import { describe, expect, it } from 'vitest';
import { AuthTokenResponseSchema, LoginRequestSchema, PinLoginRequestSchema } from './auth.js';
import { AUDIT_ACTIONS, categoryOfAction } from '../enums.js';

describe('LoginRequestSchema', () => {
  it('trims and lower-cases the email', () => {
    const parsed = LoginRequestSchema.parse({ email: '  Admin@Example.COM ', password: 'x' });
    expect(parsed.email).toBe('admin@example.com');
  });

  it('rejects an invalid email and an empty password', () => {
    const result = LoginRequestSchema.safeParse({ email: 'nope', password: '' });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path.join('.'))).toEqual(['email', 'password']);
  });
});

describe('PinLoginRequestSchema', () => {
  it('accepts a 4–8 digit PIN and normalises the tenant slug', () => {
    const parsed = PinLoginRequestSchema.parse({
      tenantSlug: ' Demo-Corp ',
      employeeCode: ' E001 ',
      pin: '123456',
    });
    expect(parsed).toEqual({ tenantSlug: 'demo-corp', employeeCode: 'E001', pin: '123456' });
  });

  it.each(['123', '123456789', '12a4'])('rejects PIN %s', (pin) => {
    const result = PinLoginRequestSchema.safeParse({ tenantSlug: 'demo', employeeCode: 'E1', pin });
    expect(result.success).toBe(false);
  });

  it.each(['EMP-01', 'a.b_c', 'E001'])('accepts employee code %s', (employeeCode) => {
    const result = PinLoginRequestSchema.safeParse({
      tenantSlug: 'demo',
      employeeCode,
      pin: '1234',
    });
    expect(result.success).toBe(true);
  });

  // Review #7: NUL and lone surrogates would crash the jsonb audit insert of a failed login.
  it.each(['E\u0000', 'E\ud800', 'E 001', 'É001', 'x'.repeat(65)])(
    'rejects employee code %j',
    (employeeCode) => {
      const result = PinLoginRequestSchema.safeParse({
        tenantSlug: 'demo',
        employeeCode,
        pin: '1234',
      });
      expect(result.success).toBe(false);
    },
  );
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
