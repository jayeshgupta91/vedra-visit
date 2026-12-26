/**
 * @file rules/json-logic.spec.ts
 * @module shared/rules
 *
 * Tests the whitelisted rule engine (SYSTEM_DESIGN §5.5): json-logic semantics of the supported
 * operators, the operator/variable whitelist, size/depth limits and prototype safety.
 */
import { describe, expect, it } from 'vitest';
import {
  RULE_MAX_DEPTH,
  RULE_MAX_TEXT_LENGTH,
  RuleEvaluationError,
  evaluateRule,
  ruleMatches,
  validateRule,
} from './json-logic.js';

describe('evaluateRule', () => {
  const data = {
    form: { laptop: true, count: 3, name: 'Ann' },
    visit: { typeCode: 'VENDOR' },
    time: { hour: 20, isWorkingHours: false },
  };

  it('reads variables with dotted paths and defaults', () => {
    expect(evaluateRule({ var: 'form.laptop' }, data)).toBe(true);
    expect(evaluateRule({ var: ['form.missing', 'x'] }, data)).toBe('x');
    expect(evaluateRule({ var: 'form.missing' }, data)).toBeNull();
  });

  it('implements the design examples', () => {
    expect(ruleMatches({ '==': [{ var: 'form.laptop' }, true] }, data)).toBe(true);
    const policy = {
      or: [
        { '==': [{ var: 'visit.typeCode' }, 'CONTRACTOR'] },
        { '!': { var: 'time.isWorkingHours' } },
      ],
    };
    expect(ruleMatches(policy, data)).toBe(true);
    expect(ruleMatches(policy, { ...data, time: { isWorkingHours: true } })).toBe(false);
  });

  it('follows json-logic equality, comparison, in and arithmetic', () => {
    expect(evaluateRule({ '==': [1, '1'] }, {})).toBe(true);
    expect(evaluateRule({ '===': [1, '1'] }, {})).toBe(false);
    expect(evaluateRule({ '==': [null, undefined] }, {})).toBe(true);
    expect(evaluateRule({ '<': [1, 2, 3] }, {})).toBe(true);
    expect(evaluateRule({ '<=': [1, 5, 3] }, {})).toBe(false);
    expect(evaluateRule({ in: ['VENDOR', ['VENDOR', 'GUEST']] }, {})).toBe(true);
    expect(evaluateRule({ in: ['ell', 'hello'] }, {})).toBe(true);
    expect(evaluateRule({ '+': [1, 2, '3'] }, {})).toBe(6);
    expect(evaluateRule({ '-': [5] }, {})).toBe(-5);
    expect(evaluateRule({ max: [1, 9, 3] }, {})).toBe(9);
    expect(evaluateRule({ cat: ['a', 1, null] }, {})).toBe('a1');
    expect(evaluateRule({ if: [false, 'a', true, 'b', 'c'] }, {})).toBe('b');
    expect(evaluateRule({ '!!': [[]] }, {})).toBe(false);
  });

  it('short-circuits and/or and returns the deciding value', () => {
    expect(evaluateRule({ and: [true, 0, { var: 'boom' }] }, {})).toBe(0);
    expect(evaluateRule({ or: [false, 'x'] }, {})).toBe('x');
  });

  it('rejects operators outside the whitelist', () => {
    expect(() => evaluateRule({ method: ['x', 'toString'] }, {})).toThrow(RuleEvaluationError);
    expect(() => evaluateRule({ log: 'x' }, {})).toThrow(RuleEvaluationError);
  });

  it('never reads prototype properties', () => {
    expect(evaluateRule({ var: 'form.constructor' }, data)).toBeNull();
    expect(evaluateRule({ var: '__proto__.polluted' }, {})).toBeNull();
  });

  it('treats a null rule as "always"', () => {
    expect(ruleMatches(null, {})).toBe(true);
    expect(ruleMatches(undefined, {})).toBe(true);
  });
});

describe('validateRule', () => {
  it('accepts whitelisted operators and variables', () => {
    expect(validateRule({ '==': [{ var: 'visit.typeCode' }, 'VENDOR'] })).toEqual([]);
    expect(
      validateRule(
        { '==': [{ var: 'form.laptop' }, true] },
        { context: 'FORM', formKeys: ['laptop'] },
      ),
    ).toEqual([]);
  });

  it('rejects unknown operators and variables with stable codes', () => {
    expect(validateRule({ method: ['a', 'b'] })[0]?.code).toBe('RULE_UNKNOWN_OPERATOR');
    expect(validateRule({ var: 'secret.value' })[0]?.code).toBe('RULE_UNKNOWN_VARIABLE');
    // Time variables are not allowed in form rules (client/server parity).
    expect(validateRule({ var: 'time.hour' }, { context: 'FORM' })[0]?.code).toBe(
      'RULE_UNKNOWN_VARIABLE',
    );
    expect(
      validateRule({ var: 'form.other' }, { context: 'FORM', formKeys: ['laptop'] })[0]?.code,
    ).toBe('RULE_UNKNOWN_VARIABLE');
    expect(validateRule({ var: 'config.visit.photoRequired' }, { context: 'FLOW' })).toEqual([]);
    expect(validateRule({ var: 'config.visit.photoRequired' })[0]?.code).toBe(
      'RULE_UNKNOWN_VARIABLE',
    );
  });

  it('rejects malformed nodes, deep and large rules', () => {
    expect(validateRule({ '==': [1, 1], and: [] })[0]?.code).toBe('RULE_INVALID');
    let deep: unknown = true;
    for (let i = 0; i <= RULE_MAX_DEPTH; i += 1) deep = { '!': [deep] };
    expect(validateRule(deep).some((i) => i.code === 'RULE_TOO_DEEP')).toBe(true);
    const big = { and: Array.from({ length: 400 }, () => true) };
    expect(validateRule(big).some((i) => i.code === 'RULE_TOO_LARGE')).toBe(true);
  });
});

describe('cat', () => {
  it('joins texts and treats null as nothing', () => {
    expect(evaluateRule({ cat: ['a', 1, null, { var: 'x' }, 'b'] }, {})).toBe('a1b');
  });

  it('refuses to build a huge text', () => {
    // 100 copies of a 100 kB sample value, nested once more: ~290 MB before the limit.
    const value = 'x'.repeat(RULE_MAX_TEXT_LENGTH);
    expect(evaluateRule({ cat: [{ var: 'form.a' }] }, { form: { a: value } })).toBe(value);
    const inner = { cat: Array.from({ length: 100 }, () => ({ var: 'form.a' })) };
    expect(() => evaluateRule({ cat: [inner, inner] }, { form: { a: value } })).toThrow(
      RuleEvaluationError,
    );
  });
});
