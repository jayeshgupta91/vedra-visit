/**
 * @file features/admin7/notifyModel.spec.ts
 * @module web/features/admin7
 *
 * Unit tests of the notification rule draft and the template helpers: recipient references, the
 * API body, plain-language validation (including ladder order) and the placeholder preview.
 */
import { describe, expect, it } from 'vitest';
import {
  badPlaceholders,
  emptyRule,
  formatRecipient,
  newRung,
  parseRecipient,
  previewTemplate,
  ruleToBody,
  validateRule,
} from './notifyModel';

describe('recipient references', () => {
  it('round-trips', () => {
    for (const ref of ['HOST', 'GATE_GUARDS', 'CURRENT_APPROVER', 'ROLE:ADMIN', 'USER:u1']) {
      const { kind, value } = parseRecipient(ref);
      expect(formatRecipient(kind, value)).toBe(ref);
    }
  });
});

describe('validateRule and ruleToBody', () => {
  const valid = () => ({ ...emptyRule(), name: 'Ask the host' });

  it('accepts the default rule and builds a body the schema accepts', () => {
    expect(validateRule(valid())).toEqual([]);
    const body = ruleToBody(valid());
    expect(body.definition.stopWhen).toBe('APPROVAL_DECIDED');
    expect(body.definition.quietHours).toBeNull();
  });

  it('writes an action rung without channels', () => {
    const d = valid();
    d.ladder = [{ ...newRung(5), type: 'ACTION' }];
    expect(ruleToBody(d).definition.ladder).toEqual([
      { afterMinutes: 5, action: 'SHOW_CALL_HOST_TO_GUARD' },
    ]);
  });

  it('keeps ladder order, requires channels and a role / person', () => {
    const d = valid();
    d.recipient = 'ROLE:';
    d.ladder = [newRung(10), { ...newRung(5), channels: [] }];
    const keys = validateRule(d).map((p) => `${p.key}@${p.rung ?? '-'}`);
    expect(keys).toContain('a7.rule.err.recipient@-');
    expect(keys).toContain('a7.rule.err.order@1');
    expect(keys).toContain('a7.rule.err.channels@1');
  });

  it('includes quiet hours only when switched on', () => {
    const d = { ...valid(), quietOn: true, quietFrom: '22:00', quietTo: '06:30' };
    expect(ruleToBody(d).definition.quietHours).toEqual({ from: '22:00', to: '06:30' });
  });
});

describe('templates', () => {
  it('previews with sample values and collapses missing ones', () => {
    expect(previewTemplate('Visitor at {{gate}} ({{site}})')).toBe(
      'Visitor at Main gate (Head Office)',
    );
  });

  it('lists placeholders the server would refuse', () => {
    expect(badPlaceholders('Hello {{visitorName}} at {{gate}} {{mobile}}')).toEqual([
      'visitorName',
      'mobile',
    ]);
    expect(badPlaceholders('{{gate}} {{minutes}}')).toEqual([]);
  });
});
