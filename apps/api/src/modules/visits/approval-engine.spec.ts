/**
 * @file approval-engine.spec.ts
 * @module visits
 *
 * Unit tests of the pure approval engine (ROADMAP Step 5, ADR-034): policy selection order,
 * auto-approve, step progression in ESCALATION / SEQUENTIAL mode, approver refs and who may
 * decide a row.
 */
import { describe, expect, it } from 'vitest';
import {
  type PolicyCandidate,
  afterApproval,
  afterSkip,
  afterTimeout,
  canDecideRow,
  implicitSteps,
  parseApproverRef,
  ruleFacts,
  selectPolicy,
  shouldAutoApprove,
  toCandidate,
} from './approval-engine.js';

type PolicyDefinition = PolicyCandidate['definition'];

function policy(
  over: Partial<PolicyCandidate> & { when?: PolicyDefinition['when']; autoApproveIf?: PolicyDefinition['autoApproveIf'] } = {},
): PolicyCandidate {
  const { when = null, autoApproveIf = null, ...rest } = over;
  return {
    id: rest.id ?? 'p1',
    name: rest.name ?? 'Policy',
    version: 1,
    priority: rest.priority ?? 100,
    isActive: rest.isActive ?? true,
    onFinalTimeout: rest.onFinalTimeout ?? 'WAIT',
    definition: {
      mode: 'ESCALATION',
      when,
      autoApproveIf,
      steps: [{ approvers: ['HOST'], fallback: null, timeoutMinutes: 5 }],
    },
  };
}

const facts = ruleFacts({
  typeCode: 'VENDOR',
  siteCode: 'HQ',
  gateCode: 'G1',
  purpose: 'Delivery',
  visitCount: 3,
  lastVisitAt: new Date('2026-12-10T10:00:00Z'),
  watchlist: 'NONE',
  hostDepartment: 'Admin',
  hostActive: true,
  now: new Date('2026-12-18T05:00:00Z'),
  local: { hour: 10, dayOfWeek: 5 },
});

const isVendor = { '==': [{ var: 'visit.typeCode' }, 'VENDOR'] };

describe('selectPolicy', () => {
  it('returns NONE when the site/gate switch turns approval off, whatever else applies', () => {
    const choice = selectPolicy({ override: false, typeRequires: true, configured: policy(), linked: policy(), all: [], facts });
    expect(choice.kind).toBe('NONE');
  });

  it('prefers the approval.policyId setting over the visitor type link and rules', () => {
    const configured = policy({ id: 'set', name: 'Set' });
    const choice = selectPolicy({ override: null, typeRequires: true, configured, linked: policy({ id: 'linked' }), all: [], facts });
    expect(choice).toMatchObject({ kind: 'POLICY', source: 'SETTING', policy: { id: 'set' } });
  });

  it('uses the linked policy only when the type requires approval', () => {
    const linked = policy({ id: 'linked' });
    expect(selectPolicy({ override: null, typeRequires: true, configured: null, linked, all: [], facts })).toMatchObject({
      kind: 'POLICY',
      source: 'VISITOR_TYPE',
    });
    expect(selectPolicy({ override: null, typeRequires: false, configured: null, linked, all: [], facts }).kind).toBe('NONE');
  });

  it('picks the first matching rule policy by priority, then name', () => {
    const all = [
      policy({ id: 'b', name: 'B', priority: 10, when: isVendor }),
      policy({ id: 'a', name: 'A', priority: 10, when: isVendor }),
      policy({ id: 'low', name: 'Low', priority: 5, when: { '==': [{ var: 'visit.typeCode' }, 'GUEST'] } }),
    ];
    const choice = selectPolicy({ override: null, typeRequires: false, configured: null, linked: null, all, facts });
    expect(choice).toMatchObject({ kind: 'POLICY', source: 'RULE', policy: { id: 'a' } });
  });

  it('skips inactive policies and falls back to the implicit host chain when approval is required', () => {
    const linked = policy({ id: 'linked', isActive: false });
    const all = [policy({ id: 'r', isActive: false, when: isVendor })];
    expect(selectPolicy({ override: null, typeRequires: true, configured: null, linked, all, facts }).kind).toBe('IMPLICIT');
    expect(selectPolicy({ override: true, typeRequires: false, configured: null, linked: null, all: [], facts }).kind).toBe('IMPLICIT');
  });

  it('treats a rule that throws as not matching instead of blocking the check-in', () => {
    const broken = policy({ id: 'x', when: { nonsense_operator: [1] } });
    const choice = selectPolicy({ override: null, typeRequires: false, configured: null, linked: null, all: [broken], facts });
    expect(choice.kind).toBe('NONE');
  });
});

describe('autoApprove and candidates', () => {
  it('admits a repeat visitor when autoApproveIf matches', () => {
    expect(shouldAutoApprove(policy({ autoApproveIf: { '>=': [{ var: 'visitor.visitCount' }, 2] } }), facts)).toBe(true);
    expect(shouldAutoApprove(policy({ autoApproveIf: { '>=': [{ var: 'visitor.visitCount' }, 10] } }), facts)).toBe(false);
    expect(shouldAutoApprove(policy(), facts)).toBe(false);
  });

  it('normalises the legacy {approver} step shape and rejects invalid definitions', () => {
    const c = toCandidate({
      id: 'p',
      name: 'Legacy',
      version: 2,
      priority: 1,
      isActive: true,
      onFinalTimeout: 'WAIT',
      definition: { steps: [{ approver: 'HOST', timeoutMinutes: 5 }] },
    });
    expect(c?.definition.steps[0]?.approvers).toEqual(['HOST']);
    expect(c?.definition.mode).toBe('ESCALATION');
    expect(toCandidate({ id: 'p', name: 'Bad', version: 1, priority: 1, isActive: true, onFinalTimeout: 'WAIT', definition: { steps: [] } })).toBeNull();
  });

  it('builds the implicit single host step with the default timeout', () => {
    expect(implicitSteps(null)).toEqual([{ approvers: ['HOST'], fallback: null, timeoutMinutes: null }]);
    expect(implicitSteps(10)[0]?.timeoutMinutes).toBe(10);
  });
});

describe('step progression', () => {
  it('ESCALATION: a timeout hands over to the next step, after the last the final action applies', () => {
    expect(afterTimeout('ESCALATION', 0, 3, 'WAIT')).toEqual({ kind: 'NEXT_STEP', stepIndex: 1 });
    expect(afterTimeout('ESCALATION', 2, 3, 'GUARD_OVERRIDE')).toEqual({ kind: 'FINAL', action: 'GUARD_OVERRIDE' });
  });

  it('SEQUENTIAL: any timeout is final; approvals walk through every step', () => {
    expect(afterTimeout('SEQUENTIAL', 0, 3, 'AUTO_REJECT')).toEqual({ kind: 'FINAL', action: 'AUTO_REJECT' });
    expect(afterApproval('SEQUENTIAL', 0, 2)).toEqual({ kind: 'NEXT_STEP', stepIndex: 1 });
    expect(afterApproval('SEQUENTIAL', 1, 2)).toEqual({ kind: 'ADMIT' });
    expect(afterApproval('ESCALATION', 0, 3)).toEqual({ kind: 'ADMIT' });
  });

  it('a step nobody can be asked for is skipped in both modes', () => {
    expect(afterSkip(0, 2, 'WAIT')).toEqual({ kind: 'NEXT_STEP', stepIndex: 1 });
    expect(afterSkip(1, 2, 'AUTO_APPROVE')).toEqual({ kind: 'FINAL', action: 'AUTO_APPROVE' });
  });
});

describe('approvers', () => {
  it('parses approver references', () => {
    expect(parseApproverRef('HOST')).toEqual({ type: 'HOST' });
    expect(parseApproverRef('HOST_MANAGER')).toEqual({ type: 'HOST_MANAGER' });
    expect(parseApproverRef('ROLE:SECURITY_ADMIN')).toEqual({ type: 'ROLE', roleCode: 'SECURITY_ADMIN' });
    expect(parseApproverRef('USER:0193A0B1-0000-7000-8000-000000000001')).toEqual({
      type: 'USER',
      userId: '0193a0b1-0000-7000-8000-000000000001',
    });
  });

  it('decides who may answer a row', () => {
    const me = { userId: 'u1', employeeId: 'e1', roleCode: 'RECEPTION', siteIds: ['s1'] };
    const row = { approverType: 'HOST', approverEmployeeId: 'e1', approverRoleCode: null, approverUserId: null };
    expect(canDecideRow(row, me, 's1')).toBe(true);
    expect(canDecideRow({ ...row, approverEmployeeId: 'e2' }, me, 's1')).toBe(false);
    expect(canDecideRow(row, { ...me, employeeId: null }, 's1')).toBe(false);
    expect(canDecideRow({ approverType: 'ROLE', approverEmployeeId: null, approverRoleCode: 'RECEPTION', approverUserId: null }, me, 's1')).toBe(true);
    expect(canDecideRow({ approverType: 'USER', approverEmployeeId: null, approverRoleCode: null, approverUserId: 'u1' }, me, 's1')).toBe(true);
    expect(canDecideRow({ approverType: 'USER', approverEmployeeId: null, approverRoleCode: null, approverUserId: 'u2' }, me, 's1')).toBe(false);
  });

  it('limits ROLE steps to the approver’s own sites, and nothing else', () => {
    const me = { userId: 'u1', employeeId: 'e1', roleCode: 'RECEPTION', siteIds: ['s1'] };
    const none = { approverEmployeeId: null, approverRoleCode: null, approverUserId: null };
    const role = { ...none, approverType: 'ROLE', approverRoleCode: 'RECEPTION' };
    expect(canDecideRow(role, me, 's2')).toBe(false);
    expect(canDecideRow(role, { ...me, siteIds: [] }, 's1')).toBe(false);
    // null = the role sees every site.
    expect(canDecideRow(role, { ...me, siteIds: null }, 's2')).toBe(true);
    expect(canDecideRow({ ...none, approverType: 'HOST', approverEmployeeId: 'e1' }, me, 's2')).toBe(true);
    expect(canDecideRow({ ...none, approverType: 'USER', approverUserId: 'u1' }, me, 's2')).toBe(true);
  });
});
