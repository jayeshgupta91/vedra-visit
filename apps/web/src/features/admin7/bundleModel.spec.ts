/**
 * @file features/admin7/bundleModel.spec.ts
 * @module web/features/admin7
 *
 * Unit tests of the import helpers: reading a chosen file, grouping a plan, and turning the two
 * bundle error codes into readable lines (plus the small byte formatter).
 */
import { describe, expect, it } from 'vitest';
import type { BundleImportResult } from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import {
  bundleProblem,
  exportFileName,
  groupPlan,
  isNoop,
  MAX_BUNDLE_BYTES,
  parseBundleText,
} from './bundleModel';
import { formatBytes } from './formatBytes';

describe('parseBundleText', () => {
  it('accepts a JSON object', () => {
    expect(parseBundleText('{"a":1}', 7)).toEqual({ ok: true, bundle: { a: 1 } });
  });
  it('refuses anything that cannot be a bundle', () => {
    expect(parseBundleText('{', 1)).toEqual({ ok: false, reason: 'NOT_JSON' });
    expect(parseBundleText('[1]', 3)).toEqual({ ok: false, reason: 'NOT_OBJECT' });
    expect(parseBundleText('null', 4)).toEqual({ ok: false, reason: 'NOT_OBJECT' });
    expect(parseBundleText('{}', MAX_BUNDLE_BYTES + 1)).toEqual({ ok: false, reason: 'TOO_LARGE' });
  });
});

const plan: BundleImportResult = {
  dryRun: true,
  items: [
    { section: 'visitorTypes', key: 'VENDOR', action: 'CREATE', fields: [] },
    { section: 'approvalPolicies', key: 'Host approval', action: 'UPDATE', fields: ['priority'] },
    { section: 'approvalPolicies', key: 'Other', action: 'UNCHANGED', fields: [] },
  ],
  counts: { create: 1, update: 1, unchanged: 1 },
  warnings: [],
};

describe('groupPlan', () => {
  it('orders sections as the server applies them and hides unchanged by default', () => {
    const groups = groupPlan(plan, false);
    expect(groups.map((g) => g.section)).toEqual(['approvalPolicies', 'visitorTypes']);
    expect(groups[0]?.items.map((i) => i.key)).toEqual(['Host approval']);
    expect(groupPlan(plan, true)[0]?.items).toHaveLength(2);
  });
  it('knows when nothing would change', () => {
    expect(isNoop(plan)).toBe(false);
    expect(isNoop({ ...plan, counts: { create: 0, update: 0, unchanged: 3 } })).toBe(true);
  });
});

describe('bundleProblem', () => {
  it('lists BUNDLE_INVALID issues with their path and caps long lists', () => {
    const issues = Array.from({ length: 15 }, (_, i) => ({
      path: `settings.${i}`,
      message: 'bad',
    }));
    const problem = bundleProblem(
      new ApiRequestError(400, 'BUNDLE_INVALID', 'Invalid', { issues }),
    );
    expect(problem?.code).toBe('BUNDLE_INVALID');
    expect(problem?.lines[0]).toBe('settings.0: bad');
    expect(problem?.lines).toHaveLength(12);
    expect(problem?.more).toBe(3);
  });
  it('reads string issues of BUNDLE_REFERENCE_MISSING and ignores other errors', () => {
    const problem = bundleProblem(
      new ApiRequestError(400, 'BUNDLE_REFERENCE_MISSING', 'Missing', {
        issues: ['no policy "X"'],
      }),
    );
    expect(problem?.lines).toEqual(['no policy "X"']);
    expect(bundleProblem(new ApiRequestError(500, 'INTERNAL_ERROR', 'x'))).toBeNull();
    expect(bundleProblem(new Error('x'))).toBeNull();
  });
});

describe('small formatters', () => {
  it('names the export file by date', () => {
    expect(exportFileName('2026-12-18')).toBe('vedra-config-2026-12-18.json');
  });
  it('formats archive sizes', () => {
    expect(formatBytes('512')).toBe('512 B');
    expect(formatBytes('184320')).toBe('180.0 KB');
    expect(formatBytes('5242880')).toBe('5.0 MB');
    expect(formatBytes('nope')).toBe('nope');
  });
});
