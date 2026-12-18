/**
 * @file features/studio/studioModel.spec.ts
 * @module web/features/studio
 *
 * Settings page helpers: which registry keys show at a scope, where a value comes from relative to
 * the edited scope, secrets never show a value, and the before/after diff of the history tab.
 */
import { describe, expect, it } from 'vitest';
import type { ConfigAdminItem } from '@entrygate/shared';
import {
  diffValues,
  displayJson,
  jsonEqual,
  secretIsSet,
  settingsGroups,
  shownValue,
  sourceOf,
} from './studioModel';

const SITE = '11111111-1111-4111-8111-111111111111';
const TENANT = '22222222-2222-4222-8222-222222222222';

const item = (source: ConfigAdminItem['source']): ConfigAdminItem => ({
  key: 'approval.callHostAfterSeconds',
  sensitive: false,
  effective: { value: 30 },
  source,
  overrides: [
    {
      scopeType: 'TENANT',
      scopeId: TENANT,
      scopeLabel: 'Acme',
      shown: { value: 30 },
      version: 1,
      updatedAt: '2026-12-18T10:00:00+05:30',
      updatedByName: 'Admin',
    },
  ],
});

describe('settingsGroups', () => {
  it('lists only keys that can be set at the scope, grouped, without the identifier key', () => {
    const tenant = settingsGroups('TENANT').flatMap((g) => g.definitions.map((d) => d.key));
    expect(tenant).toContain('auth.sessionDays');
    expect(tenant).not.toContain('visitor.identifier');
    const gate = settingsGroups('GATE').flatMap((g) => g.definitions.map((d) => d.key));
    expect(gate).toContain('visit.photoRequired');
    expect(gate).not.toContain('auth.sessionDays');
    expect(settingsGroups('TENANT')[0]?.category).toBe('Visits');
  });

  it('filters by key, name or help text', () => {
    const keys = settingsGroups('TENANT', 'photo').flatMap((g) => g.definitions.map((d) => d.key));
    expect(keys).toContain('visit.photoRequired');
    expect(keys).not.toContain('auth.sessionDays');
  });
});

describe('sourceOf', () => {
  it('tells default, set here and inherited apart', () => {
    expect(sourceOf(item('DEFAULT'), { scopeType: 'TENANT' })).toEqual({ kind: 'default' });
    expect(
      sourceOf(item({ scopeType: 'TENANT', scopeId: TENANT }), { scopeType: 'TENANT' }),
    ).toEqual({ kind: 'here' });
    expect(
      sourceOf(item({ scopeType: 'TENANT', scopeId: TENANT }), {
        scopeType: 'SITE',
        scopeId: SITE,
      }),
    ).toEqual({ kind: 'inherited', scopeType: 'TENANT', label: 'Acme' });
    expect(
      sourceOf(item({ scopeType: 'SITE', scopeId: SITE }), { scopeType: 'SITE', scopeId: SITE }),
    ).toEqual({ kind: 'here' });
  });
});

describe('shown values', () => {
  it('never exposes a secret', () => {
    expect(shownValue({ isSet: true })).toBeUndefined();
    expect(secretIsSet({ isSet: true })).toBe(true);
    expect(secretIsSet({ value: 1 })).toBe(false);
    expect(shownValue({ value: 5 })).toBe(5);
  });
});

describe('diffValues', () => {
  it('compares plain values and walks objects', () => {
    expect(diffValues(30, 60)).toEqual([{ path: '', before: 30, after: 60 }]);
    expect(diffValues({ a: 1, b: { c: 2 } }, { a: 1, b: { c: 3 }, d: true })).toEqual([
      { path: 'b.c', before: 2, after: 3 },
      { path: 'd', before: undefined, after: true },
    ]);
  });

  it('shows everything for a created or removed value', () => {
    expect(diffValues(null, { x: 1 })).toEqual([{ path: 'x', before: undefined, after: 1 }]);
    expect(diffValues('a', null)).toEqual([{ path: '', before: 'a', after: undefined }]);
  });

  it('compares arrays as a whole and ignores key order', () => {
    expect(diffValues({ l: [1, 2] }, { l: [1, 2] })).toEqual([]);
    expect(jsonEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(jsonEqual([1], [2])).toBe(false);
  });

  it('shortens long values for display', () => {
    expect(displayJson('x'.repeat(200)).length).toBe(120);
    expect(displayJson(undefined)).toBe('-');
    expect(displayJson({ a: 1 })).toBe('{"a":1}');
  });
});
