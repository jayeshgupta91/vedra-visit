/**
 * @file features/admin/org/siteModel.spec.ts
 * @module web/features/admin/org
 *
 * Unit tests of the site and gate forms: shared-schema validation, the fixed code on edit, the
 * timezone check and the mapping of server error codes to fields.
 */
import { describe, expect, it } from 'vitest';
import { OrgAdminErrorCode } from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { resolveLabel } from '@/i18n/labels';
import { orgFieldOfErrorCode, orgServerErrors } from './orgForm';
import {
  DEFAULT_TIMEZONE,
  EMPTY_GATE_FORM,
  EMPTY_SITE_FORM,
  activeGateCount,
  isValidTimezone,
  siteToForm,
  timezoneOptions,
  validateGateCreate,
  validateGateUpdate,
  validateSiteCreate,
  validateSiteUpdate,
} from './siteModel';

describe('site form', () => {
  it('defaults the timezone to Asia/Kolkata', () => {
    expect(EMPTY_SITE_FORM.timezone).toBe(DEFAULT_TIMEZONE);
    expect(DEFAULT_TIMEZONE).toBe('Asia/Kolkata');
  });

  it('upper-cases the code, trims text and drops an empty address', () => {
    const r = validateSiteCreate({
      code: ' hq2 ',
      name: ' Head office ',
      address: '  ',
      timezone: 'Asia/Kolkata',
    });
    expect(r).toEqual({
      ok: true,
      data: { code: 'HQ2', name: 'Head office', timezone: 'Asia/Kolkata' },
    });
  });

  it('reports one plain-language error per bad field', () => {
    const r = validateSiteCreate({ code: 'a b', name: 'X', address: '', timezone: 'Asia/Kolkata' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.code).toBe('org.err.codeChars');
      expect(r.errors.name).toBe('org.err.name');
    }
  });

  it('refuses a missing code and a code longer than 10', () => {
    const empty = validateSiteCreate({ ...EMPTY_SITE_FORM, name: 'Plant' });
    const long = validateSiteCreate({ ...EMPTY_SITE_FORM, code: 'ABCDEFGHIJK', name: 'Plant' });
    expect(empty.ok || empty.errors.code).toBe('org.err.code');
    expect(long.ok || long.errors.code).toBe('org.err.code');
  });

  it('refuses an unknown timezone', () => {
    const r = validateSiteCreate({
      code: 'HQ',
      name: 'Plant',
      address: '',
      timezone: 'Mars/Olympus',
    });
    expect(r.ok || r.errors.timezone).toBe('error.INVALID_TIMEZONE');
    expect(isValidTimezone('Asia/Kolkata')).toBe(true);
    expect(isValidTimezone('Mars/Olympus')).toBe(false);
    expect(isValidTimezone('')).toBe(false);
  });

  it('edit sends no code (it is fixed) and keeps the address', () => {
    const r = validateSiteUpdate({
      code: 'HQ',
      name: 'Head Office',
      address: '12 Residency Road',
      timezone: 'Asia/Kolkata',
    });
    expect(r).toEqual({
      ok: true,
      data: { name: 'Head Office', address: '12 Residency Road', timezone: 'Asia/Kolkata' },
    });
  });

  it('builds the edit form from a site', () => {
    expect(
      siteToForm({ code: 'HQ', name: 'Head Office', address: null, timezone: 'Asia/Dubai' }),
    ).toEqual({ code: 'HQ', name: 'Head Office', address: '', timezone: 'Asia/Dubai' });
  });

  it('offers the default and the current zone even if the browser list lacks them', () => {
    const zones = timezoneOptions('Etc/Custom-Zone').map((z) => z.value);
    expect(zones).toContain('Asia/Kolkata');
    expect(zones).toContain('Etc/Custom-Zone');
  });
});

describe('gate form', () => {
  it('validates a new gate and upper-cases its code', () => {
    expect(validateGateCreate({ code: 'g3', name: 'Service gate' })).toEqual({
      ok: true,
      data: { code: 'G3', name: 'Service gate' },
    });
    expect(validateGateCreate(EMPTY_GATE_FORM).ok).toBe(false);
  });

  it('edit sends the name only', () => {
    expect(validateGateUpdate({ code: 'G3', name: 'Goods gate' })).toEqual({
      ok: true,
      data: { name: 'Goods gate' },
    });
    const bad = validateGateUpdate({ code: 'G3', name: ' ' });
    expect(bad.ok || bad.errors.name).toBe('org.err.name');
  });

  it('counts active gates', () => {
    const gate = (isActive: boolean) => ({
      id: '1',
      siteId: '1',
      code: 'G',
      name: 'G',
      isActive,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(activeGateCount({ gates: [gate(true), gate(false), gate(true)] })).toBe(2);
  });
});

describe('server errors', () => {
  it('has a plain-language label for every refusal of the sites and roles APIs', () => {
    // Every code of the contract (OrgAdminErrorCode) must resolve to a real message.
    for (const code of Object.values(OrgAdminErrorCode)) {
      const key = errorLabelKey(new ApiRequestError(409, code, 'x'));
      expect(key, code).not.toBe('error.UNKNOWN');
      expect(resolveLabel('en', key), code).not.toBe(key);
    }
    for (const code of [
      'SITE_HAS_ACTIVE_VISITS',
      'LAST_ACTIVE_SITE',
      'LAST_ACTIVE_GATE',
      'SITE_CODE_TAKEN',
      'GATE_CODE_TAKEN',
      'INVALID_TIMEZONE',
      'ROLE_IN_USE',
      'ROLE_IS_SYSTEM',
      'ROLE_LOCKED',
      'ROLE_CODE_TAKEN',
      'CANNOT_GRANT_PERMISSION',
      'UNKNOWN_PERMISSION',
    ]) {
      const key = errorLabelKey(new ApiRequestError(409, code, 'x'));
      expect(key).toBe(`error.${code}`);
      expect(resolveLabel('en', key)).not.toBe(key);
    }
  });

  it('maps duplicate and timezone codes to their field', () => {
    expect(orgFieldOfErrorCode('SITE_CODE_TAKEN')).toBe('code');
    expect(orgFieldOfErrorCode('GATE_CODE_TAKEN')).toBe('code');
    expect(orgFieldOfErrorCode('INVALID_TIMEZONE')).toBe('timezone');
    expect(orgFieldOfErrorCode('LAST_ACTIVE_GATE')).toBeUndefined();
  });

  it('reads field errors from a 400 VALIDATION_FAILED', () => {
    const error = new ApiRequestError(400, 'VALIDATION_FAILED', 'x', [
      { path: 'timezone', message: 'Invalid' },
      { path: ['name'], message: 'Too small' },
    ]);
    expect(orgServerErrors(error)).toEqual({
      timezone: 'org.err.timezone',
      name: 'org.err.name',
    });
    expect(orgServerErrors(new Error('x'))).toEqual({});
  });
});
