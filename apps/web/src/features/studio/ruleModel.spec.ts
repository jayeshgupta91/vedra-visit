/**
 * @file features/studio/ruleModel.spec.ts
 * @module web/features/studio
 *
 * The rule builder model: conditions build only whitelisted operators, simple rules read back into
 * the same conditions, complex rules are reported as "advanced", and what the builder produces
 * passes the shared `validateRule` for its context.
 */
import { describe, expect, it } from 'vitest';
import {
  buildRule,
  collectRuleVariables,
  comparatorsFor,
  parseRule,
  ruleProblems,
  summarizeRule,
  type RuleModel,
  type RuleVariable,
} from './ruleModel';

const variables: RuleVariable[] = [
  { name: 'visit.typeCode', label: 'Visitor type', kind: 'text', choices: ['VENDOR', 'GUEST'] },
  { name: 'form.laptop', label: 'Laptop', kind: 'boolean' },
  { name: 'form.count', label: 'Count', kind: 'number' },
];

const cond = (variable: string, comparator: never, value = '') => ({
  uid: 'x',
  variable,
  comparator,
  value,
});

describe('buildRule', () => {
  it('stores no rule for no conditions and a bare rule for one', () => {
    expect(buildRule({ combinator: 'and', conditions: [] }, variables)).toBeUndefined();
    expect(
      buildRule(
        { combinator: 'and', conditions: [cond('visit.typeCode', 'equals' as never, 'VENDOR')] },
        variables,
      ),
    ).toEqual({ '==': [{ var: 'visit.typeCode' }, 'VENDOR'] });
  });

  it('joins several conditions and converts numbers, booleans and lists', () => {
    const model: RuleModel = {
      combinator: 'or',
      conditions: [
        cond('form.count', 'greater' as never, '3'),
        cond('form.laptop', 'isTrue' as never),
        cond('visit.typeCode', 'oneOf' as never, 'VENDOR, GUEST'),
      ],
    };
    expect(buildRule(model, variables)).toEqual({
      or: [
        { '>': [{ var: 'form.count' }, 3] },
        { '==': [{ var: 'form.laptop' }, true] },
        { in: [{ var: 'visit.typeCode' }, ['VENDOR', 'GUEST']] },
      ],
    });
  });

  it('only produces rules the shared validator accepts', () => {
    const rule = buildRule(
      {
        combinator: 'and',
        conditions: [
          cond('visit.typeCode', 'equals' as never, 'VENDOR'),
          cond('form.laptop', 'isFalse' as never),
        ],
      },
      variables,
    );
    expect(ruleProblems(rule, 'FORM', ['laptop'])).toEqual([]);
  });
});

describe('parseRule', () => {
  it('reads back what the builder wrote', () => {
    const rule = buildRule(
      {
        combinator: 'and',
        conditions: [
          cond('form.count', 'lessEq' as never, '5'),
          cond('form.laptop', 'isTrue' as never),
        ],
      },
      variables,
    );
    const parsed = parseRule(rule, variables);
    expect(parsed?.combinator).toBe('and');
    expect(parsed?.conditions.map((c) => [c.variable, c.comparator, c.value])).toEqual([
      ['form.count', 'lessEq', '5'],
      ['form.laptop', 'isTrue', ''],
    ]);
  });

  it('gives rows stable ids so inputs keep focus while typing', () => {
    const rule = { '==': [{ var: 'visit.typeCode' }, 'A'] };
    expect(parseRule(rule, variables)?.conditions[0]?.uid).toBe(
      parseRule(rule, variables)?.conditions[0]?.uid,
    );
  });

  it('returns null for rules outside the simple shape (edited as JSON)', () => {
    expect(parseRule({ '>': [{ '+': [1, 2] }, 2] }, variables)).toBeNull();
    expect(parseRule({ and: [{ or: [true, false] }] }, variables)).toBeNull();
    expect(parseRule({ '==': [{ var: 'unknown.var' }, 1] }, variables)).toBeNull();
  });

  it('reads an absent rule as "always"', () => {
    expect(parseRule(undefined, variables)).toEqual({ combinator: 'and', conditions: [] });
  });
});

describe('helpers', () => {
  it('offers only sensible comparisons per kind', () => {
    expect(comparatorsFor('boolean')).toEqual(['isTrue', 'isFalse']);
    expect(comparatorsFor('number')).toContain('greater');
    expect(comparatorsFor('text')).toContain('oneOf');
  });

  it('flags operators and variables that are not allowed', () => {
    expect(ruleProblems({ method: [1] }, 'FORM').map((p) => p.code)).toContain(
      'RULE_UNKNOWN_OPERATOR',
    );
    expect(ruleProblems({ '==': [{ var: 'time.hour' }, 3] }, 'FORM').map((p) => p.code)).toContain(
      'RULE_UNKNOWN_VARIABLE',
    );
    expect(ruleProblems({ '==': [{ var: 'time.hour' }, 3] }, 'FLOW')).toEqual([]);
    expect(ruleProblems(undefined, 'FORM')).toEqual([]);
  });

  it('collects the variables of any rule', () => {
    const out = new Set<string>();
    collectRuleVariables(
      { and: [{ '>': [{ var: 'a.b' }, 1] }, { in: [{ var: ['c.d', 'x'] }, [1]] }] },
      out,
    );
    expect([...out].sort()).toEqual(['a.b', 'c.d']);
  });

  it('summarises a rule in plain words', () => {
    const rule = {
      and: [
        { '==': [{ var: 'visit.typeCode' }, 'VENDOR'] },
        { '==': [{ var: 'form.laptop' }, true] },
      ],
    };
    const words = {
      and: 'and',
      or: 'or',
      custom: 'Custom rule',
      always: 'Always',
      comparators: { equals: 'is', isTrue: 'is yes' },
    };
    expect(summarizeRule(rule, variables, words)).toBe('Visitor type is VENDOR and Laptop is yes');
    expect(summarizeRule(undefined, variables, words)).toBe('Always');
    expect(summarizeRule({ '+': [1, 2] }, variables, words)).toBe('Custom rule');
  });
});
