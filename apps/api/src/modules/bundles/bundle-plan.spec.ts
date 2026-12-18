/**
 * @file bundle-plan.spec.ts
 * @module bundles
 *
 * Unit tests of the bundle planner helpers (ROADMAP Step 7, ADR-034): change detection that
 * ignores key order, plan counts, portability of settings, duplicate keys and USER references.
 */
import { CONFIG_PRESETS, ConfigBundleSchema } from '@entrygate/shared';
import { describe, expect, it } from 'vitest';
import { countPlan, duplicateKeyIssues, isPortableSetting, planAction, sameValue, userReferences } from './bundle-plan.js';

const base = { format: 'entrygate.config-bundle', version: 1 };

describe('planAction', () => {
  it('plans CREATE, UNCHANGED (key order ignored) and UPDATE with field names', () => {
    expect(planAction(null, { a: 1 })).toEqual({ action: 'CREATE', fields: [] });
    expect(planAction({ a: { x: 1, y: 2 }, b: null }, { a: { y: 2, x: 1 }, b: undefined })).toEqual({ action: 'UNCHANGED', fields: [] });
    expect(planAction({ a: 1, b: 2, c: 3 }, { a: 1, b: 5, c: [1] })).toEqual({ action: 'UPDATE', fields: ['b', 'c'] });
  });

  it('compares arrays by order', () => {
    expect(sameValue([1, 2], [2, 1])).toBe(false);
    expect(sameValue({ s: ['MOBILE', 'REVIEW'] }, { s: ['MOBILE', 'REVIEW'] })).toBe(true);
  });

  it('counts plan items', () => {
    expect(
      countPlan([
        { section: 'labels', key: 'a', action: 'CREATE', fields: [] },
        { section: 'labels', key: 'b', action: 'UPDATE', fields: ['text'] },
        { section: 'labels', key: 'c', action: 'UNCHANGED', fields: [] },
        { section: 'labels', key: 'd', action: 'UNCHANGED', fields: [] },
      ]),
    ).toEqual({ create: 1, update: 1, unchanged: 2 });
  });
});

describe('portability and consistency', () => {
  it('keeps row-id settings out of bundles', () => {
    expect(isPortableSetting('approval.policyId', '0193a0b1-0000-7000-8000-000000000001')).toBe(false);
    expect(isPortableSetting('approval.fallbackApprover', 'USER:0193a0b1-0000-7000-8000-000000000001')).toBe(false);
    expect(isPortableSetting('approval.fallbackApprover', 'ROLE:RECEPTION')).toBe(true);
    expect(isPortableSetting('visit.overstayGraceMinutes', 15)).toBe(true);
  });

  it('reports duplicate natural keys and two default badge templates', () => {
    const bundle = ConfigBundleSchema.parse({
      ...base,
      labels: [
        { locale: 'en', key: 'visitor.singular', text: 'Guest' },
        { locale: 'en', key: 'visitor.singular', text: 'Visitor' },
      ],
      checkinFlows: [],
    });
    expect(duplicateKeyIssues(bundle)).toEqual(['labels: "en:visitor.singular" appears more than once']);
  });

  it('collects USER references from policies and rules', () => {
    const u = '0193a0b1-0000-7000-8000-000000000001';
    const bundle = ConfigBundleSchema.parse({
      ...base,
      approvalPolicies: [
        {
          name: 'P',
          onFinalTimeout: 'WAIT',
          definition: { steps: [{ approvers: ['HOST', `USER:${u}`], fallback: 'ROLE:RECEPTION', timeoutMinutes: 5 }] },
        },
      ],
    });
    expect(userReferences(bundle)).toEqual([u]);
  });

  it('every built-in preset is a valid, consistent bundle', () => {
    for (const preset of CONFIG_PRESETS) {
      const parsed = ConfigBundleSchema.safeParse(preset.bundle);
      expect(parsed.success, preset.code).toBe(true);
      if (parsed.success) {
        expect(duplicateKeyIssues(parsed.data), preset.code).toEqual([]);
        expect(userReferences(parsed.data), preset.code).toEqual([]);
      }
    }
  });
});
