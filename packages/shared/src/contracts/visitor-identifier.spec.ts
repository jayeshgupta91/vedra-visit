/**
 * @file contracts/visitor-identifier.spec.ts
 * @module shared/contracts
 *
 * Unit tests of the configurable visitor identifier (ADR-024): normalisation per type (the API
 * and the web app must produce the same canonical value), masking, and the setting's refinements.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VISITOR_IDENTIFIER,
  type VisitorIdentifierConfig,
  VisitorIdentifierConfigSchema,
  maskVisitorIdentifier,
  normalizeVisitorIdentifier,
} from './visitor-identifier.js';

const cfg = (partial: Partial<VisitorIdentifierConfig>): VisitorIdentifierConfig => ({
  ...DEFAULT_VISITOR_IDENTIFIER,
  ...partial,
});

describe('normalizeVisitorIdentifier', () => {
  it('MOBILE: strips spaces, dashes and +91 / 91 / 0 prefixes', () => {
    for (const raw of [
      '9876543210',
      '98765 43210',
      '+91 98765-43210',
      '919876543210',
      '09876543210',
    ]) {
      expect(normalizeVisitorIdentifier(DEFAULT_VISITOR_IDENTIFIER, raw)).toEqual({
        ok: true,
        value: '9876543210',
      });
    }
    expect(normalizeVisitorIdentifier(DEFAULT_VISITOR_IDENTIFIER, '1234567890').ok).toBe(false);
  });

  it('EMAIL: lower-cases and validates', () => {
    const c = cfg({ type: 'EMAIL', label: 'Email' });
    expect(normalizeVisitorIdentifier(c, ' Ravi@Example.COM ')).toEqual({
      ok: true,
      value: 'ravi@example.com',
    });
    expect(normalizeVisitorIdentifier(c, 'not-an-email').ok).toBe(false);
  });

  it('ID_NUMBER: upper-cases, drops spaces/dashes, 4–20 characters', () => {
    const c = cfg({ type: 'ID_NUMBER', label: 'ID number' });
    expect(normalizeVisitorIdentifier(c, 'abcde-1234 f')).toEqual({
      ok: true,
      value: 'ABCDE1234F',
    });
    expect(normalizeVisitorIdentifier(c, 'ab1').ok).toBe(false);
    expect(normalizeVisitorIdentifier(c, 'AB#1234').ok).toBe(false);
  });

  it('CUSTOM: upper-cases by default and enforces the whole pattern', () => {
    const c = cfg({ type: 'CUSTOM', label: 'Employee code', pattern: '^EMP\\d{4}$' });
    expect(normalizeVisitorIdentifier(c, ' emp 0042 ')).toEqual({ ok: true, value: 'EMP0042' });
    expect(normalizeVisitorIdentifier(c, 'EMP42').ok).toBe(false);
    const help = cfg({ type: 'CUSTOM', label: 'Code', pattern: 'A\\d', helpText: 'Like A1' });
    expect(normalizeVisitorIdentifier(help, 'XA1')).toEqual({ ok: false, message: 'Like A1' });
    const raw = cfg({ type: 'CUSTOM', label: 'Code', uppercase: false });
    expect(normalizeVisitorIdentifier(raw, 'abC')).toEqual({ ok: true, value: 'abC' });
  });

  it('refuses empty and over-long input', () => {
    expect(normalizeVisitorIdentifier(DEFAULT_VISITOR_IDENTIFIER, '   ').ok).toBe(false);
    const c = cfg({ type: 'CUSTOM', label: 'Code' });
    expect(normalizeVisitorIdentifier(c, 'X'.repeat(41)).ok).toBe(false);
  });
});

describe('maskVisitorIdentifier', () => {
  it('masks only ID numbers', () => {
    expect(maskVisitorIdentifier('ID_NUMBER', 'ABCDE1234F')).toBe('xxxxxx234F');
    expect(maskVisitorIdentifier('CUSTOM', 'EMP0042')).toBe('EMP0042');
  });
});

describe('VisitorIdentifierConfigSchema', () => {
  it('accepts a CUSTOM pattern and defaults uppercase to true', () => {
    const r = VisitorIdentifierConfigSchema.parse({
      type: 'CUSTOM',
      label: 'Employee code',
      pattern: '^EMP\\d{4}$',
    });
    expect(r.uppercase).toBe(true);
  });

  it('refuses a pattern on a non-CUSTOM type', () => {
    const r = VisitorIdentifierConfigSchema.safeParse({
      type: 'MOBILE',
      label: 'Mobile',
      pattern: '^\\d+$',
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['pattern']);
  });

  it('refuses an invalid regular expression', () => {
    const r = VisitorIdentifierConfigSchema.safeParse({
      type: 'CUSTOM',
      label: 'C',
      pattern: '([',
    });
    expect(r.success).toBe(false);
  });
});
