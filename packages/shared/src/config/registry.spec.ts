/**
 * @file config/registry.spec.ts
 * @module shared/config
 *
 * Tests the config registry and the scope-inheritance rule (SYSTEM_DESIGN §5.2, ADR-032):
 * every entry is well formed and its default passes its schema; the defaults equal the
 * behaviour before Config Core (demo script); resolution picks the most specific allowed scope;
 * badge number patterns are validated and formatted like the old fixed format.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_VISITOR_IDENTIFIER } from '../contracts/visitor-identifier.js';
import { badgeNumberFormatProblem, formatBadgeNumber } from './badge-number.js';
import { CONFIG_KEY_PATTERN } from './codes.js';
import { CONFIG_KEYS, CONFIG_REGISTRY, getConfigDefinition, isConfigKey } from './registry.js';
import { resolveOverride } from './resolve.js';

describe('CONFIG_REGISTRY', () => {
  it('has unique, well-formed keys whose defaults pass their schemas', () => {
    expect(new Set(CONFIG_KEYS).size).toBe(CONFIG_KEYS.length);
    for (const def of CONFIG_REGISTRY) {
      expect(CONFIG_KEY_PATTERN.test(def.key), def.key).toBe(true);
      expect(def.schema.safeParse(def.default).success, def.key).toBe(true);
      expect(def.label.length, def.key).toBeGreaterThan(0);
      expect(def.description.length, def.key).toBeGreaterThan(10);
      expect(def.labelKey).toBe(`config.${def.key}.label`);
    }
  });

  it('keeps the pre-Config-Core behaviour as defaults', () => {
    expect(getConfigDefinition('auth.lockout.maxAttempts').default).toBe(5);
    expect(getConfigDefinition('auth.lockout.minutes').default).toBe(15);
    expect(getConfigDefinition('auth.sessionDays').default).toBe(7);
    expect(getConfigDefinition('auth.password.minLength').default).toBe(10);
    expect(getConfigDefinition('approval.callHostAfterSeconds').default).toBe(60);
    expect(getConfigDefinition('visit.requiresApproval').default).toBeNull();
    expect(getConfigDefinition('visit.photoRequired').default).toBeNull();
    expect(getConfigDefinition('visit.maxDurationMinutes').default).toBeNull();
    expect(getConfigDefinition('visitor.identifier').default).toEqual(DEFAULT_VISITOR_IDENTIFIER);
    expect(getConfigDefinition('badge.numberFormat').default).toBe('{SITE}-{YYMMDD}-{SEQ:4}');
  });

  it('marks only the webhook secret as sensitive', () => {
    expect(CONFIG_REGISTRY.filter((d) => d.sensitive).map((d) => d.key)).toEqual([
      'integrations.webhookSigningSecret',
    ]);
    expect(isConfigKey('nope.key')).toBe(false);
  });
});

describe('resolveOverride', () => {
  const scope = { tenantId: 't', siteId: 's', gateId: 'g', visitorTypeId: 'v', roleId: 'r' };
  const all = ['TENANT', 'SITE', 'GATE', 'VISITOR_TYPE', 'ROLE'] as const;

  it('falls back to the default without overrides', () => {
    expect(resolveOverride([], scope, all, 1)).toEqual({ value: 1, source: 'DEFAULT' });
  });

  it('site overrides tenant; gate overrides site', () => {
    const tenant = { scopeType: 'TENANT' as const, scopeId: 't', value: 2 };
    const site = { scopeType: 'SITE' as const, scopeId: 's', value: 3 };
    const gate = { scopeType: 'GATE' as const, scopeId: 'g', value: 4 };
    expect(resolveOverride([tenant, site], scope, all, 1).value).toBe(3);
    expect(resolveOverride([tenant, site, gate], scope, all, 1).value).toBe(4);
    expect(resolveOverride([tenant, site], { tenantId: 't' }, all, 1).value).toBe(2);
    // Another site's override never applies.
    expect(resolveOverride([{ ...site, scopeId: 'x' }], scope, all, 1).value).toBe(1);
  });

  it('ignores scopes the key does not allow', () => {
    const site = { scopeType: 'SITE' as const, scopeId: 's', value: 3 };
    expect(resolveOverride([site], scope, ['TENANT'], 1)).toEqual({ value: 1, source: 'DEFAULT' });
  });
});

describe('badge number format', () => {
  it('formats the default like the old fixed format', () => {
    expect(formatBadgeNumber('{SITE}-{YYMMDD}-{SEQ:4}', 'HQ', '2026-12-18', 7)).toBe(
      'HQ-261218-0007',
    );
    expect(formatBadgeNumber('{SITE}/{YYYY}{MM}{DD}/{SEQ:5}', 'B2', '2026-01-02', 42)).toBe(
      'B2/20260102/00042',
    );
  });

  it('refuses patterns that could repeat or are malformed', () => {
    expect(badgeNumberFormatProblem('{SITE}-{YYMMDD}-{SEQ:4}')).toBeNull();
    expect(badgeNumberFormatProblem('{YYMMDD}-{SEQ:4}')).toMatch(/SITE/);
    expect(badgeNumberFormatProblem('{SITE}-{MM}{DD}-{SEQ:4}')).toMatch(/date/);
    expect(badgeNumberFormatProblem('{SITE}-{YYMMDD}')).toMatch(/SEQ/);
    expect(badgeNumberFormatProblem('{SITE}-{YYMMDD}-{SEQ:2}')).toMatch(/width/);
    expect(badgeNumberFormatProblem('{SITE}-{FOO}-{YYMMDD}-{SEQ}')).toMatch(/Unknown/);
    expect(badgeNumberFormatProblem('{SITE} {YYMMDD} {SEQ}')).toMatch(/Only letters/);
  });
});
