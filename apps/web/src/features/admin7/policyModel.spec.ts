/**
 * @file features/admin7/policyModel.spec.ts
 * @module web/features/admin7
 *
 * Unit tests of the approval policy draft model: approver references, conversion to the API body,
 * plain-language validation, and the "role cannot approve" warning.
 */
import { describe, expect, it } from 'vitest';
import {
  draftToBody,
  emptyDraft,
  formatApprover,
  newStep,
  parseApprover,
  rolesThatCannotDecide,
  sameDraft,
  validateDraft,
} from './policyModel';

describe('approver references', () => {
  it('round-trips every kind', () => {
    for (const ref of ['HOST', 'HOST_MANAGER', 'ROLE:SECURITY_ADMIN', 'USER:abc']) {
      const { kind, value } = parseApprover(ref);
      expect(formatApprover(kind, value)).toBe(ref);
    }
  });

  it('ignores a value on kinds that take none', () => {
    expect(formatApprover('HOST', 'x')).toBe('HOST');
    expect(formatApprover('HOST_MANAGER', 'x')).toBe('HOST_MANAGER');
  });
});

describe('validateDraft', () => {
  const valid = () => ({ ...emptyDraft(), name: 'Host approval' });

  it('accepts a simple policy', () => {
    expect(validateDraft(valid())).toEqual([]);
  });

  it('asks for a name, steps, approvers and minutes in plain language', () => {
    const d = valid();
    d.name = ' ';
    d.steps = [];
    expect(validateDraft(d).map((p) => p.key)).toEqual([
      'a7.policy.err.name',
      'a7.policy.err.noSteps',
    ]);

    const e = valid();
    e.steps = [{ ...newStep([]), timeoutMinutes: 0 }];
    expect(validateDraft(e).map((p) => [p.key, p.step])).toEqual([
      ['a7.policy.err.noApprover', 0],
      ['a7.policy.err.timeout', 0],
    ]);
  });

  it('flags a role approver without a role and a repeated approver', () => {
    const d = valid();
    d.steps = [newStep(['ROLE:']), newStep(['HOST', 'HOST'])];
    const keys = validateDraft(d).map((p) => `${p.key}@${p.step}`);
    expect(keys).toContain('a7.policy.err.incomplete@0');
    expect(keys).toContain('a7.policy.err.duplicate@1');
  });

  it('lets the shared schema veto an invalid rule', () => {
    const d = valid();
    d.when = { notAnOperator: [1, 2] };
    expect(validateDraft(d).map((p) => p.key)).toContain('a7.policy.err.rules');
  });
});

describe('draftToBody', () => {
  it('builds the API shape without local ids', () => {
    const d = { ...emptyDraft(), name: '  Two step  ', mode: 'SEQUENTIAL' as const };
    d.steps = [{ ...newStep(['HOST']), timeoutMinutes: 5, fallback: 'HOST_MANAGER' }];
    const body = draftToBody(d);
    expect(body.name).toBe('Two step');
    expect(body.definition.mode).toBe('SEQUENTIAL');
    expect(body.definition.steps).toEqual([
      { approvers: ['HOST'], fallback: 'HOST_MANAGER', timeoutMinutes: 5 },
    ]);
  });

  it('sameDraft ignores the local step ids', () => {
    const a = { ...emptyDraft(), name: 'x' };
    const b = { ...a, steps: a.steps.map((s) => ({ ...s, uid: 'other' })) };
    expect(sameDraft(a, b)).toBe(true);
    expect(sameDraft(a, { ...b, priority: 7 })).toBe(false);
  });
});

describe('rolesThatCannotDecide', () => {
  const roles = [
    { code: 'ADMIN', permissions: ['approval.decide', 'config.manage'] },
    { code: 'SECURITY_ADMIN', permissions: ['visit.view'] },
  ];

  it('lists roles without approval.decide, once, including fallbacks and unknown codes', () => {
    const d = emptyDraft();
    d.steps = [
      { ...newStep(['ROLE:SECURITY_ADMIN', 'ROLE:ADMIN']), fallback: 'ROLE:GHOST' },
      newStep(['ROLE:SECURITY_ADMIN']),
    ];
    expect(rolesThatCannotDecide(d, roles).sort()).toEqual(['GHOST', 'SECURITY_ADMIN']);
  });

  it('cannot judge without role data', () => {
    const d = emptyDraft();
    d.steps = [newStep(['ROLE:SECURITY_ADMIN'])];
    expect(rolesThatCannotDecide(d, undefined)).toEqual([]);
  });
});
