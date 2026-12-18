/**
 * @file flow-resolve.spec.ts
 * @module config-studio
 *
 * Unit tests of the check-in flow precedence (type+gate > type+site > type > gate > site > default).
 */
import { describe, expect, it } from 'vitest';
import { flowSpecificity, pickFlow } from './flow-resolve.js';

const T = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-8222-222222222222';
const S = '33333333-3333-4333-8333-333333333333';
const G = '44444444-4444-4444-8444-444444444444';

function flow(name: string, visitorTypeId: string | null, siteId: string | null, gateId: string | null, isActive = true) {
  return { name, visitorTypeId, siteId, gateId, isActive };
}

describe('pickFlow', () => {
  const all = [
    flow('default', null, null, null),
    flow('site', null, S, null),
    flow('gate', null, S, G),
    flow('type', T, null, null),
    flow('type+site', T, S, null),
    flow('type+gate', T, S, G),
  ];

  it('prefers the most specific match', () => {
    expect(pickFlow(all, { visitorTypeId: T, siteId: S, gateId: G })?.name).toBe('type+gate');
    expect(pickFlow(all, { visitorTypeId: T, siteId: S, gateId: null })?.name).toBe('type+site');
    expect(pickFlow(all, { visitorTypeId: T, siteId: null, gateId: null })?.name).toBe('type');
    expect(pickFlow(all, { visitorTypeId: T2, siteId: S, gateId: G })?.name).toBe('gate');
    expect(pickFlow(all, { visitorTypeId: T2, siteId: S, gateId: null })?.name).toBe('site');
    expect(pickFlow(all, { visitorTypeId: null, siteId: null, gateId: null })?.name).toBe('default');
  });

  it('a type match beats a gate match', () => {
    const flows = [flow('gate', null, S, G), flow('type', T, null, null)];
    expect(pickFlow(flows, { visitorTypeId: T, siteId: S, gateId: G })?.name).toBe('type');
  });

  it('skips inactive flows and returns null when nothing applies', () => {
    expect(pickFlow([flow('type', T, null, null, false)], { visitorTypeId: T, siteId: S, gateId: G })).toBeNull();
    expect(pickFlow([flow('other', T2, null, null)], { visitorTypeId: T, siteId: S, gateId: G })).toBeNull();
  });

  it('compares ids case-insensitively', () => {
    expect(flowSpecificity(flow('x', T.toUpperCase(), null, null), { visitorTypeId: T, siteId: null, gateId: null })).toBe(3);
  });
});
