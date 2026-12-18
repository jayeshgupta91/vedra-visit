/**
 * @file features/studio/flowModel.spec.ts
 * @module web/features/studio
 *
 * The flow editor model keeps the server's guardrails: MOBILE first, REVIEW last, each step once;
 * steps move, are added before REVIEW and removed, except the fixed ones.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CHECKIN_FLOW } from '@entrygate/shared';
import {
  addStep,
  addableSteps,
  moveStep,
  removeStep,
  sameFlow,
  stepSupport,
  updateStep,
  validateFlow,
} from './flowModel';

const ids = (d: { steps: { id: string }[] }) => d.steps.map((s) => s.id);

describe('flow editing', () => {
  it('moves steps but never above MOBILE or below REVIEW', () => {
    const moved = moveStep(DEFAULT_CHECKIN_FLOW, 'PHOTO', -1);
    expect(ids(moved)).toEqual(['MOBILE', 'PHOTO', 'TYPE', 'FORM', 'HOST', 'CONSENT', 'REVIEW']);
    expect(moveStep(DEFAULT_CHECKIN_FLOW, 'TYPE', -1)).toBe(DEFAULT_CHECKIN_FLOW);
    expect(moveStep(DEFAULT_CHECKIN_FLOW, 'CONSENT', 1)).toBe(DEFAULT_CHECKIN_FLOW);
    expect(moveStep(DEFAULT_CHECKIN_FLOW, 'MOBILE', 1)).toBe(DEFAULT_CHECKIN_FLOW);
  });

  it('adds a step before REVIEW once, and removes any step except MOBILE and REVIEW', () => {
    const added = addStep(DEFAULT_CHECKIN_FLOW, 'OTP');
    expect(ids(added).at(-2)).toBe('OTP');
    expect(ids(added).at(-1)).toBe('REVIEW');
    expect(addStep(added, 'OTP')).toBe(added);
    expect(addableSteps(DEFAULT_CHECKIN_FLOW)).toEqual(['OTP', 'ID_PROOF']);
    expect(ids(removeStep(DEFAULT_CHECKIN_FLOW, 'PHOTO'))).not.toContain('PHOTO');
    expect(removeStep(DEFAULT_CHECKIN_FLOW, 'REVIEW')).toBe(DEFAULT_CHECKIN_FLOW);
    expect(removeStep(DEFAULT_CHECKIN_FLOW, 'MOBILE')).toBe(DEFAULT_CHECKIN_FLOW);
  });

  it('keeps the payload clean when options are cleared', () => {
    const rule = { '==': [{ var: 'visit.typeCode' }, 'VENDOR'] };
    const set = updateStep(DEFAULT_CHECKIN_FLOW, 'PHOTO', { enabledIf: rule, skippable: true });
    const photo = set.steps.find((s) => s.id === 'PHOTO');
    expect(photo?.enabledIf).toEqual(rule);
    const cleared = updateStep(set, 'PHOTO', { enabledIf: undefined, skippable: false });
    const after = cleared.steps.find((s) => s.id === 'PHOTO');
    expect(after).toEqual({ id: 'PHOTO', required: true });
    expect(sameFlow(cleared, DEFAULT_CHECKIN_FLOW)).toBe(true);
  });

  it('validates with the shared schema', () => {
    expect(validateFlow(DEFAULT_CHECKIN_FLOW).ok).toBe(true);
    const bad = validateFlow({ steps: [{ id: 'TYPE' }, { id: 'MOBILE' }] });
    expect(bad.ok).toBe(false);
    const badRule = validateFlow({
      steps: DEFAULT_CHECKIN_FLOW.steps.map((s) =>
        s.id === 'PHOTO' ? { ...s, enabledIf: { method: [1] } } : s,
      ),
    });
    expect(badRule.ok).toBe(false);
  });

  it('tells the truth about each step', () => {
    expect(stepSupport('MOBILE')).toBe('fixed');
    expect(stepSupport('FORM')).toBe('always');
    expect(stepSupport('OTP')).toBe('unsupported');
    expect(stepSupport('PHOTO')).toBe('configurable');
  });
});
