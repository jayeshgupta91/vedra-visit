/**
 * @file features/studio/ruleModel.ts
 * @module web/features/studio
 *
 * The pure model behind the rule builder (SYSTEM_DESIGN §5.5, §5.11): a rule is shown as "all /
 * any of these conditions". Each condition is `variable operator value`. The builder can only
 * produce whitelisted operators (`RULE_OPERATORS` from the shared engine), so what an admin builds
 * is always acceptable to the API; a rule that was written some other way and does not fit the
 * simple shape (nested groups, arithmetic) is reported as "advanced" and edited as JSON, checked
 * with the shared `validateRule`. Unit tested in ruleModel.spec.ts.
 */
import {
  validateRule,
  type RuleContextKind,
  type RuleIssue,
  type RuleValidationOptions,
} from '@entrygate/shared';

/** What the builder offers as a comparison. */
export const RULE_COMPARATORS = [
  'equals',
  'notEquals',
  'greater',
  'greaterEq',
  'less',
  'lessEq',
  'oneOf',
  'isTrue',
  'isFalse',
] as const;
/** A comparison choice. */
export type RuleComparator = (typeof RULE_COMPARATORS)[number];

/** Kind of value a variable holds; decides the comparators and the value input. */
export type RuleValueKind = 'text' | 'number' | 'boolean';

/** One variable the admin may pick in a condition. */
export interface RuleVariable {
  /** Name as the engine knows it: `form.laptop`, `visit.typeCode`. */
  name: string;
  /** Display text. */
  label: string;
  kind: RuleValueKind;
  /** Fixed choices (visit type codes, select options); the value input becomes a dropdown. */
  choices?: readonly string[];
}

/** One `variable operator value` row. */
export interface RuleCondition {
  uid: string;
  variable: string;
  comparator: RuleComparator;
  /** Text as typed; converted to the variable's kind when the rule is built. */
  value: string;
}

/** The builder's state. */
export interface RuleModel {
  combinator: 'and' | 'or';
  conditions: RuleCondition[];
}

let uidCounter = 0;
/** A fresh local row id. */
export const nextRuleUid = (): string => `cond-${++uidCounter}`;

/** Comparators that make sense for a kind of variable. */
export function comparatorsFor(kind: RuleValueKind): readonly RuleComparator[] {
  if (kind === 'boolean') return ['isTrue', 'isFalse'];
  if (kind === 'number') return ['equals', 'notEquals', 'greater', 'greaterEq', 'less', 'lessEq'];
  return ['equals', 'notEquals', 'oneOf'];
}

/** A new empty condition for a variable. */
export function newCondition(variable: RuleVariable): RuleCondition {
  return {
    uid: nextRuleUid(),
    variable: variable.name,
    comparator: comparatorsFor(variable.kind)[0] ?? 'equals',
    value: variable.kind === 'boolean' ? '' : (variable.choices?.[0] ?? ''),
  };
}

const COMPARATOR_OP: Partial<Record<RuleComparator, string>> = {
  equals: '==',
  notEquals: '!=',
  greater: '>',
  greaterEq: '>=',
  less: '<',
  lessEq: '<=',
};

function typed(value: string, kind: RuleValueKind): string | number {
  if (kind === 'number') {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  return value;
}

/** The json-logic rule of one condition. */
function conditionRule(c: RuleCondition, variables: readonly RuleVariable[]): unknown {
  const kind = variables.find((v) => v.name === c.variable)?.kind ?? 'text';
  const ref = { var: c.variable };
  if (c.comparator === 'isTrue') return { '==': [ref, true] };
  if (c.comparator === 'isFalse') return { '==': [ref, false] };
  if (c.comparator === 'oneOf') {
    const list = c.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return { in: [ref, list] };
  }
  return { [COMPARATOR_OP[c.comparator] ?? '==']: [ref, typed(c.value, kind)] };
}

/**
 * Builds the stored rule. No conditions means "always", which is stored as no rule (`undefined`);
 * one condition is stored on its own, several are joined with `and` / `or`.
 */
export function buildRule(model: RuleModel, variables: readonly RuleVariable[]): unknown {
  const parts = model.conditions.map((c) => conditionRule(c, variables));
  if (parts.length === 0) return undefined;
  if (parts.length === 1) return parts[0];
  return { [model.combinator]: parts };
}

function isOp(node: unknown): node is Record<string, unknown> {
  return typeof node === 'object' && node !== null && !Array.isArray(node);
}

function varName(node: unknown): string | null {
  if (!isOp(node) || Object.keys(node).length !== 1 || !('var' in node)) return null;
  const arg: unknown = node['var'];
  const name: unknown = Array.isArray(arg) ? (arg as unknown[])[0] : arg;
  return typeof name === 'string' && (!Array.isArray(arg) || arg.length === 1) ? name : null;
}

function parseCondition(node: unknown, variables: readonly RuleVariable[]): RuleCondition | null {
  if (!isOp(node) || Object.keys(node).length !== 1) return null;
  const [op] = Object.keys(node) as [string];
  const args: unknown = node[op];
  if (!Array.isArray(args) || args.length !== 2) return null;
  const pair = args as unknown[];
  const name = varName(pair[0]);
  if (!name) return null;
  const variable = variables.find((v) => v.name === name);
  if (!variable) return null;
  const rhs: unknown = pair[1];
  if (op === 'in') {
    if (!Array.isArray(rhs) || !rhs.every((x) => typeof x === 'string')) return null;
    return { uid: nextRuleUid(), variable: name, comparator: 'oneOf', value: rhs.join(', ') };
  }
  if (op === '==' && typeof rhs === 'boolean') {
    return {
      uid: nextRuleUid(),
      variable: name,
      comparator: rhs ? 'isTrue' : 'isFalse',
      value: '',
    };
  }
  const comparator = (Object.keys(COMPARATOR_OP) as RuleComparator[]).find(
    (k) => COMPARATOR_OP[k] === op,
  );
  if (!comparator || (typeof rhs !== 'string' && typeof rhs !== 'number')) return null;
  return { uid: nextRuleUid(), variable: name, comparator, value: String(rhs) };
}

/**
 * Gives rows stable ids by position: the model is re-parsed from the stored rule after every
 * edit, and random ids would remount the inputs (losing focus) on each keystroke.
 */
function indexed(rows: RuleCondition[]): RuleCondition[] {
  return rows.map((c, i) => ({ ...c, uid: `c${i}` }));
}

/**
 * Reads a stored rule into the builder's model.
 *
 * @returns The model, or `null` when the rule does not fit the simple "conditions joined by
 *          and/or" shape (the screen then offers the JSON editor instead).
 */
export function parseRule(rule: unknown, variables: readonly RuleVariable[]): RuleModel | null {
  if (rule === undefined || rule === null) return { combinator: 'and', conditions: [] };
  if (isOp(rule) && Object.keys(rule).length === 1) {
    const [op] = Object.keys(rule) as [string];
    if (op === 'and' || op === 'or') {
      const list = rule[op];
      if (!Array.isArray(list)) return null;
      const conditions = list.map((n) => parseCondition(n, variables));
      if (conditions.some((c) => c === null)) return null;
      return { combinator: op, conditions: indexed(conditions as RuleCondition[]) };
    }
  }
  const single = parseCondition(rule, variables);
  return single ? { combinator: 'and', conditions: indexed([single]) } : null;
}

/** Options for validating a rule of one context on the client (mirrors the server's check). */
export function validationOptions(
  context: RuleContextKind,
  formKeys?: readonly string[],
): RuleValidationOptions {
  return formKeys ? { context, formKeys } : { context };
}

/** Problems of a rule, or an empty list. `undefined` (no rule) is always fine. */
export function ruleProblems(
  rule: unknown,
  context: RuleContextKind,
  formKeys?: readonly string[],
): RuleIssue[] {
  if (rule === undefined || rule === null) return [];
  return validateRule(rule, validationOptions(context, formKeys));
}

/**
 * A plain-language summary of a rule for lists ("Visitor type is VENDOR and Laptop is yes"),
 * built from the model when the rule is simple, else "Custom rule".
 */
export function summarizeRule(
  rule: unknown,
  variables: readonly RuleVariable[],
  words: {
    and: string;
    or: string;
    custom: string;
    always: string;
    comparators: Record<string, string>;
  },
): string {
  if (rule === undefined || rule === null) return words.always;
  const model = parseRule(rule, variables);
  if (!model) return words.custom;
  return model.conditions
    .map((c) => {
      const label = variables.find((v) => v.name === c.variable)?.label ?? c.variable;
      const cmp = words.comparators[c.comparator] ?? c.comparator;
      return c.comparator === 'isTrue' || c.comparator === 'isFalse'
        ? `${label} ${cmp}`
        : `${label} ${cmp} ${c.value}`;
    })
    .join(` ${model.combinator === 'and' ? words.and : words.or} `);
}

/** Adds the names of every `var` used anywhere in a rule to `out` (for the test panel's sample inputs). */
export function collectRuleVariables(rule: unknown, out: Set<string>): void {
  if (Array.isArray(rule)) {
    for (const child of rule as unknown[]) collectRuleVariables(child, out);
    return;
  }
  if (typeof rule !== 'object' || rule === null) return;
  const entries = Object.entries(rule as Record<string, unknown>);
  for (const [op, args] of entries) {
    if (op === 'var') {
      const list: unknown[] = Array.isArray(args) ? (args as unknown[]) : [args];
      if (typeof list[0] === 'string') out.add(list[0]);
      if (list.length > 1) collectRuleVariables(list[1], out);
    } else {
      collectRuleVariables(args, out);
    }
  }
}
