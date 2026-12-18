/**
 * @file pages/guard/checkin/flowPlan.spec.ts
 * @module web/pages/guard/checkin
 *
 * Planning the guard's screens from a flow definition: the default flow gives the built-in six
 * screens; the steps the API needs are never dropped; a step's `enabledIf` is evaluated with the
 * visit facts; consent stays on the review unless the flow puts it elsewhere; the plan is settled
 * when it changes under the guard.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CHECKIN_FLOW, type FlowDefinition } from '@entrygate/shared';
import { buildFlowRuleData, planSteps, settleStep } from './flowPlan';

const data = (typeCode: string | null = 'VENDOR', now = new Date(2026, 11, 18, 10, 0)) =>
  buildFlowRuleData({
    typeCode,
    siteCode: 'HQ',
    gateCode: 'MAIN',
    purpose: 'MEETING',
    lookup: null,
    configValues: { 'visit.photoRequired': null },
    effective: { requiresApproval: false, photoRequired: true, maxDurationMinutes: 480 },
    now,
  });

describe('planSteps', () => {
  it('gives the built-in screens for the default flow', () => {
    const plan = planSteps(DEFAULT_CHECKIN_FLOW, data());
    expect(plan.screens).toEqual(['mobile', 'type', 'photo', 'details', 'host', 'review']);
    expect(plan.consentOnReview).toBe(true);
  });

  it('skips a step whose condition does not hold and keeps it when it does', () => {
    const flow: FlowDefinition = {
      steps: DEFAULT_CHECKIN_FLOW.steps.map((s) =>
        s.id === 'PHOTO' ? { ...s, enabledIf: { '==': [{ var: 'visit.typeCode' }, 'VENDOR'] } } : s,
      ),
    };
    expect(planSteps(flow, data('VENDOR')).screens).toContain('photo');
    expect(planSteps(flow, data('GUEST')).screens).not.toContain('photo');
  });

  it('never drops the screens the API needs, even when the flow leaves them out', () => {
    const flow: FlowDefinition = {
      steps: [{ id: 'MOBILE' }, { id: 'REVIEW' }],
    };
    expect(planSteps(flow, data()).screens).toEqual([
      'mobile',
      'type',
      'details',
      'host',
      'review',
    ]);
  });

  it('puts the consent on its own screen when the flow asks for it earlier', () => {
    const flow: FlowDefinition = {
      steps: [
        { id: 'MOBILE' },
        { id: 'TYPE' },
        { id: 'CONSENT' },
        { id: 'FORM' },
        { id: 'HOST' },
        { id: 'REVIEW' },
      ],
    };
    const plan = planSteps(flow, data());
    expect(plan.consentOnReview).toBe(false);
    expect(plan.screens).toContain('consent');
  });

  it('skips OTP and ID proof (the API has no support yet)', () => {
    const flow: FlowDefinition = {
      steps: [
        { id: 'MOBILE' },
        { id: 'OTP' },
        { id: 'TYPE' },
        { id: 'ID_PROOF' },
        { id: 'FORM' },
        { id: 'HOST' },
        { id: 'REVIEW' },
      ],
    };
    expect(planSteps(flow, data()).screens).toEqual([
      'mobile',
      'type',
      'details',
      'host',
      'review',
    ]);
  });

  it('reports a skippable photo step', () => {
    const flow: FlowDefinition = {
      steps: DEFAULT_CHECKIN_FLOW.steps.map((s) =>
        s.id === 'PHOTO' ? { ...s, skippable: true } : s,
      ),
    };
    expect(planSteps(flow, data()).photoSkippable).toBe(true);
    expect(planSteps(DEFAULT_CHECKIN_FLOW, data()).photoSkippable).toBe(false);
  });
});

describe('buildFlowRuleData', () => {
  it('uses ISO weekdays and the effective visit flags', () => {
    const friday = buildFlowRuleData({
      typeCode: null,
      siteCode: null,
      gateCode: null,
      purpose: '',
      lookup: null,
      configValues: {},
      effective: null,
      now: new Date(2026, 11, 18, 10, 0),
    });
    expect((friday['time'] as Record<string, unknown>)['dayOfWeek']).toBe(5);
    expect((friday['time'] as Record<string, unknown>)['isWorkingHours']).toBe(true);
    const sunday = buildFlowRuleData({
      typeCode: null,
      siteCode: null,
      gateCode: null,
      purpose: '',
      lookup: null,
      configValues: {},
      effective: null,
      now: new Date(2026, 11, 20, 10, 0),
    });
    expect((sunday['time'] as Record<string, unknown>)['dayOfWeek']).toBe(7);
    expect((sunday['time'] as Record<string, unknown>)['isWorkingHours']).toBe(false);
    const cfg = (data()['config'] as { visit: Record<string, unknown> }).visit;
    expect(cfg['photoRequired']).toBe(true);
  });
});

describe('settleStep', () => {
  it('keeps a screen that is in the plan and moves on from one that is not', () => {
    const screens = ['mobile', 'type', 'details', 'host', 'review'] as const;
    expect(settleStep('details', screens)).toBe('details');
    expect(settleStep('photo', screens)).toBe('details');
    expect(settleStep('consent', screens)).toBe('review');
  });
});
