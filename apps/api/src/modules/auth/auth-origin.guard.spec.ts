/**
 * @file auth-origin.guard.spec.ts
 * @module auth
 *
 * Unit tests of the refresh/logout origin rule (SECURITY_PLAN A7): our own web app passes, a
 * sibling subdomain is refused, non-browser clients pass, and the same-host fallback exists only
 * outside production.
 */
import { describe, expect, it } from 'vitest';
import { isAllowedOrigin } from './auth-origin.guard.js';

const WEB = 'https://visit.vedratech.com';

describe('isAllowedOrigin', () => {
  it('accepts our own origin and same-origin fetch metadata', () => {
    expect(isAllowedOrigin({ origin: WEB, site: 'same-origin' }, WEB, true)).toBe(true);
    expect(isAllowedOrigin({ origin: WEB }, WEB, true)).toBe(true);
    expect(isAllowedOrigin({ site: 'same-origin' }, WEB, true)).toBe(true);
  });

  it('refuses a sibling subdomain and other sites', () => {
    const evil = 'https://evil.vedratech.com';
    expect(isAllowedOrigin({ origin: evil, site: 'same-site' }, WEB, true)).toBe(false);
    expect(isAllowedOrigin({ origin: evil }, WEB, true)).toBe(false);
    expect(isAllowedOrigin({ origin: 'http://visit.vedratech.com' }, WEB, true)).toBe(false);
    expect(isAllowedOrigin({ origin: 'null', site: 'cross-site' }, WEB, true)).toBe(false);
    expect(isAllowedOrigin({ site: 'cross-site' }, WEB, true)).toBe(false);
  });

  it('accepts a request with neither header (not a browser page)', () => {
    expect(isAllowedOrigin({}, WEB, true)).toBe(true);
  });

  it('accepts the request host as origin only outside production', () => {
    const lan = { origin: 'http://192.168.1.20:5173', host: '192.168.1.20:5173' };
    expect(isAllowedOrigin(lan, 'http://localhost:5173', false)).toBe(true);
    expect(isAllowedOrigin(lan, WEB, true)).toBe(false);
    expect(
      isAllowedOrigin({ ...lan, host: 'localhost:4100' }, 'http://localhost:5173', false),
    ).toBe(false);
  });
});
