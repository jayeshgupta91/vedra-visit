/**
 * @file rules/json-logic.ts
 * @module shared/rules
 *
 * The rule engine of the configuration (SYSTEM_DESIGN §5.5): a small json-logic evaluator with a
 * WHITELIST of operators and variables, used by the browser (live form behaviour: field `showIf`,
 * flow step `enabledIf`) and by the API (enforcement, approval policy `when` / `autoApproveIf`).
 *
 * Why our own evaluator instead of the `json-logic-js` package (ADR-032):
 *   - parity: client and server must run the *same* code; the API already had json-logic-js but
 *     packages/shared (and therefore the web bundle) had no dependency, and adding one would mean
 *     a second installer in this wave;
 *   - safety: json-logic-js allows `method` (call any method of a value), `log` and custom
 *     operators added globally; rules are written by tenant admins, so only the operators listed
 *     in {@link RULE_OPERATORS} exist here, and nothing can reach a prototype;
 *   - bounded cost: rules are checked for depth and size on save ({@link validateRule}), and
 *     evaluation of a valid rule is linear in its size (no loops/`map`/`reduce`).
 *
 * Semantics follow json-logic (jsonlogic.com) for the supported operators: `==` is loose
 * equality, truthiness treats `[]` as false, `var` takes a dotted path and an optional default.
 */

/** A rule: any JSON value. Objects with exactly one key are operations (`{ "==": [a, b] }`). */
export type RuleJson = null | boolean | number | string | RuleJson[] | { [key: string]: RuleJson };

/** Data a rule is evaluated against, e.g. `{ form: { laptop: true }, visit: { typeCode: 'VENDOR' } }`. */
export type RuleData = Record<string, unknown>;

/**
 * Operators a rule may use. Anything else is rejected on save and throws on evaluation.
 * Deliberately excluded: `method`, `log`, `map`, `filter`, `reduce`, `all`, `some`, `none`,
 * `merge`, `substr`, `missing*` (not needed by the MVP rule builder; loops would make cost
 * depend on data size).
 */
export const RULE_OPERATORS = [
  'var',
  '==',
  '!=',
  '===',
  '!==',
  '!',
  '!!',
  'and',
  'or',
  'if',
  '?:',
  '<',
  '<=',
  '>',
  '>=',
  'in',
  '+',
  '-',
  '*',
  '/',
  '%',
  'min',
  'max',
  'cat',
] as const;
/** A whitelisted operator. */
export type RuleOperator = (typeof RULE_OPERATORS)[number];

const OPERATOR_SET: ReadonlySet<string> = new Set(RULE_OPERATORS);

/**
 * Fixed variables of §5.5 (dynamic prefixes `form.` and `config.` are handled separately).
 * Approval policies and notification rules may use all of them.
 */
export const RULE_VARIABLES = [
  'visitor.isRepeat',
  'visitor.visitCount',
  'visitor.daysSinceLastVisit',
  'visitor.watchlist',
  'visit.typeCode',
  'visit.siteCode',
  'visit.gateCode',
  'visit.purpose',
  'host.department',
  'host.isActive',
  'time.hour',
  'time.dayOfWeek',
  'time.isWorkingHours',
  'time.isHoliday',
] as const;

/**
 * Variables a form field `showIf` may use: the form's own fields plus the visit facts the guard
 * has already chosen. Time and visitor-history variables are left out on purpose, because the
 * browser and the API must decide visibility identically (client = server parity); a rule that
 * flipped between the guard's screen and the server's check would reject a valid submission.
 */
export const FORM_RULE_VARIABLES = [
  'visit.typeCode',
  'visit.siteCode',
  'visit.gateCode',
  'visit.purpose',
] as const;

/** Where a rule is used; decides which variables are allowed. */
export type RuleContextKind = 'FORM' | 'FLOW' | 'POLICY';

/** Limits checked on save. */
export const RULE_MAX_DEPTH = 12;
/** Maximum number of nodes (operations + literals) in one rule. */
export const RULE_MAX_NODES = 300;
/**
 * Longest text `cat` may build. Nested `cat`s multiply their arguments, so a small rule over a
 * long sample value could otherwise build hundreds of megabytes (rule tester). Longer than the
 * answers of a whole form put together, so no real rule reaches it.
 */
export const RULE_MAX_TEXT_LENGTH = 100_000;

/** One problem found by {@link validateRule}. */
export interface RuleIssue {
  /** Path inside the rule, e.g. `or.1.==.0.var`. */
  path: string;
  /** Stable code: RULE_UNKNOWN_OPERATOR, RULE_UNKNOWN_VARIABLE, RULE_TOO_DEEP, RULE_TOO_LARGE, RULE_INVALID. */
  code:
    | 'RULE_UNKNOWN_OPERATOR'
    | 'RULE_UNKNOWN_VARIABLE'
    | 'RULE_TOO_DEEP'
    | 'RULE_TOO_LARGE'
    | 'RULE_INVALID';
  message: string;
}

/** Options of {@link validateRule}. */
export interface RuleValidationOptions {
  /** Which variable set applies (default POLICY = all fixed variables). */
  context?: RuleContextKind;
  /**
   * Field keys allowed after `form.` (FORM and POLICY contexts). Omitted = any camelCase key
   * (used by the Rule tester when no form is selected).
   */
  formKeys?: readonly string[];
  /** Registry keys allowed after `config.` (FLOW context). Omitted = any dotted key. */
  configKeys?: readonly string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Is this node an operation (an object with exactly one key)? */
function operationOf(node: unknown): { op: string; args: unknown } | null {
  if (!isPlainObject(node)) return null;
  const keys = Object.keys(node);
  if (keys.length !== 1) return null;
  const op = keys[0] as string;
  return { op, args: node[op] };
}

function isAllowedVariable(name: string, options: RuleValidationOptions): boolean {
  const context = options.context ?? 'POLICY';
  if (name.startsWith('form.')) {
    if (context === 'FLOW') return false;
    const key = name.slice(5);
    return options.formKeys ? options.formKeys.includes(key) : /^[a-z][a-zA-Z0-9]{0,39}$/.test(key);
  }
  if (name.startsWith('config.')) {
    if (context !== 'FLOW') return false;
    const key = name.slice(7);
    return options.configKeys
      ? options.configKeys.includes(key)
      : /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)+$/.test(key);
  }
  if (context === 'FORM') return (FORM_RULE_VARIABLES as readonly string[]).includes(name);
  return (RULE_VARIABLES as readonly string[]).includes(name);
}

/**
 * Checks a rule before it is saved: only whitelisted operators and variables, bounded depth and
 * size, well-formed `var`. Pure; used by the form/flow/policy schemas and `POST /admin/rules/test`.
 *
 * @param rule    - The rule as stored (any JSON).
 * @param options - Variable context and known form/config keys.
 * @returns Problems found; empty when the rule is acceptable.
 */
export function validateRule(rule: unknown, options: RuleValidationOptions = {}): RuleIssue[] {
  const issues: RuleIssue[] = [];
  let nodes = 0;
  const visit = (node: unknown, path: string[], depth: number): void => {
    nodes += 1;
    if (nodes === RULE_MAX_NODES + 1) {
      issues.push({
        path: path.join('.'),
        code: 'RULE_TOO_LARGE',
        message: 'The rule is too large',
      });
    }
    if (nodes > RULE_MAX_NODES) return;
    if (depth > RULE_MAX_DEPTH) {
      issues.push({
        path: path.join('.'),
        code: 'RULE_TOO_DEEP',
        message: 'The rule is nested too deeply',
      });
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((child, i) => visit(child, [...path, String(i)], depth + 1));
      return;
    }
    if (node === null || typeof node !== 'object') {
      if (typeof node === 'number' && !Number.isFinite(node)) {
        issues.push({
          path: path.join('.'),
          code: 'RULE_INVALID',
          message: 'Numbers must be finite',
        });
      }
      return;
    }
    const operation = operationOf(node);
    if (!operation) {
      issues.push({
        path: path.join('.'),
        code: 'RULE_INVALID',
        message: 'An operation is an object with exactly one operator',
      });
      return;
    }
    const { op, args } = operation;
    if (!OPERATOR_SET.has(op)) {
      issues.push({
        path: [...path, op].join('.'),
        code: 'RULE_UNKNOWN_OPERATOR',
        message: `Operator "${op}" is not allowed`,
      });
      return;
    }
    if (op === 'var') {
      const list: unknown[] = Array.isArray(args) ? args : [args];
      const name = list[0];
      if (typeof name !== 'string' || name.length === 0) {
        issues.push({
          path: [...path, 'var'].join('.'),
          code: 'RULE_INVALID',
          message: 'A variable needs a name',
        });
        return;
      }
      if (!isAllowedVariable(name, options)) {
        issues.push({
          path: [...path, 'var'].join('.'),
          code: 'RULE_UNKNOWN_VARIABLE',
          message: `Variable "${name}" is not available here`,
        });
      }
      if (list.length > 2) {
        issues.push({
          path: [...path, 'var'].join('.'),
          code: 'RULE_INVALID',
          message: 'A variable takes a name and an optional default',
        });
      }
      if (list.length === 2) visit(list[1], [...path, 'var', '1'], depth + 1);
      return;
    }
    visit(args, [...path, op], depth + 1);
  };
  visit(rule, [], 0);
  return issues;
}

/** Thrown when evaluating a rule that uses an operator outside the whitelist. */
export class RuleEvaluationError extends Error {
  /** @param message - What was wrong (operator name only, never data values). */
  constructor(message: string) {
    super(message);
    this.name = 'RuleEvaluationError';
  }
}

/** Text of a scalar (objects and arrays as JSON, never "[object Object]"). */
function asText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  return JSON.stringify(v) ?? '';
}

/**
 * The `cat` operator: the texts joined, `null` as nothing.
 *
 * @throws RuleEvaluationError when the text would exceed {@link RULE_MAX_TEXT_LENGTH}. An error
 *         rather than a cut text: a silently shortened value could make a condition true.
 */
function concatTexts(args: readonly unknown[]): string {
  let text = '';
  for (const v of args) {
    if (v === null || v === undefined) continue;
    const part = asText(v);
    if (text.length + part.length > RULE_MAX_TEXT_LENGTH) {
      throw new RuleEvaluationError('The rule builds a text that is too long');
    }
    text += part;
  }
  return text;
}

/**
 * json-logic truthiness: like JavaScript, except that an empty array is false.
 *
 * @param value - Any value.
 * @returns Whether the value counts as true.
 */
export function ruleTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value);
}

/** Reads a dotted path from the data without touching prototypes. */
function readVar(data: RuleData, path: string): unknown {
  let current: unknown = data;
  for (const part of path.split('.')) {
    if (!isPlainObject(current) || !Object.prototype.hasOwnProperty.call(current, part)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

/**
 * JavaScript loose equality, written out so the behaviour is explicit (json-logic `==`).
 * Only primitives are compared by value; arrays/objects by identity (never equal here).
 */
function looseEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a === null || a === undefined) && (b === null || b === undefined);
  }
  if (typeof a === 'object' || typeof b === 'object') return false;
  if (typeof a === typeof b) return a === b;
  // Mixed primitives: compare as numbers (true → 1, '' → 0), like `==`.
  return Number(a) === Number(b);
}

function toNumber(value: unknown): number {
  return typeof value === 'number' ? value : Number(value);
}

/** Relational comparison with JavaScript semantics for numbers and strings. */
function compare(a: unknown, b: unknown, op: '<' | '<=' | '>' | '>='): boolean {
  const bothStrings = typeof a === 'string' && typeof b === 'string';
  const x = bothStrings ? a : toNumber(a);
  const y = bothStrings ? b : toNumber(b);
  switch (op) {
    case '<':
      return x < y;
    case '<=':
      return x <= y;
    case '>':
      return x > y;
    default:
      return x >= y;
  }
}

/**
 * Evaluates a rule against data with the whitelisted operators.
 *
 * @param rule - The rule (normally validated with {@link validateRule} when it was saved).
 * @param data - Values for the variables, e.g. `{ form: {...}, visit: {...} }`.
 * @returns The rule's value (use {@link ruleTruthy} for conditions).
 * @throws RuleEvaluationError for an operator outside the whitelist, a malformed node or a text
 *         longer than {@link RULE_MAX_TEXT_LENGTH}.
 */
export function evaluateRule(rule: unknown, data: RuleData): unknown {
  if (Array.isArray(rule)) return rule.map((item) => evaluateRule(item, data));
  if (rule === null || typeof rule !== 'object') return rule;
  const operation = operationOf(rule);
  if (!operation) throw new RuleEvaluationError('Malformed rule node');
  const { op } = operation;
  if (!OPERATOR_SET.has(op)) throw new RuleEvaluationError(`Operator "${op}" is not allowed`);
  const raw = Array.isArray(operation.args) ? operation.args : [operation.args];

  // Short-circuit operators evaluate their arguments lazily.
  switch (op as RuleOperator) {
    case 'var': {
      const name = evaluateRule(raw[0], data);
      if (name === null || name === undefined || name === '') return data;
      const value = readVar(data, asText(name));
      return value === undefined || value === null
        ? raw.length > 1
          ? evaluateRule(raw[1], data)
          : null
        : value;
    }
    case 'and': {
      let last: unknown = true;
      for (const arg of raw) {
        last = evaluateRule(arg, data);
        if (!ruleTruthy(last)) return last;
      }
      return last;
    }
    case 'or': {
      let last: unknown = false;
      for (const arg of raw) {
        last = evaluateRule(arg, data);
        if (ruleTruthy(last)) return last;
      }
      return last;
    }
    case 'if':
    case '?:': {
      // [cond1, then1, cond2, then2, …, else]
      let i = 0;
      for (; i + 1 < raw.length; i += 2) {
        if (ruleTruthy(evaluateRule(raw[i], data))) return evaluateRule(raw[i + 1], data);
      }
      return i < raw.length ? evaluateRule(raw[i], data) : null;
    }
    default:
      break;
  }

  const args = raw.map((arg) => evaluateRule(arg, data));
  const [a, b, c] = args;
  switch (op as RuleOperator) {
    case '==':
      return looseEquals(a, b);
    case '!=':
      return !looseEquals(a, b);
    case '===':
      return a === b;
    case '!==':
      return a !== b;
    case '!':
      return !ruleTruthy(a);
    case '!!':
      return ruleTruthy(a);
    case '<':
    case '<=':
    case '>':
    case '>=':
      // Three arguments = "between": a < b < c (json-logic).
      if (args.length === 3) {
        return compare(a, b, op as '<' | '<=') && compare(b, c, op as '<' | '<=');
      }
      return compare(a, b, op as '<' | '<=' | '>' | '>=');
    case 'in':
      if (typeof b === 'string') return typeof a === 'string' && b.includes(a);
      return Array.isArray(b) ? b.some((item) => looseEquals(item, a)) : false;
    case '+':
      return args.reduce<number>((sum, v) => sum + toNumber(v), 0);
    case '*':
      return args.reduce<number>((product, v) => product * toNumber(v), 1);
    case '-':
      return args.length === 1 ? -toNumber(a) : toNumber(a) - toNumber(b);
    case '/':
      return toNumber(a) / toNumber(b);
    case '%':
      return toNumber(a) % toNumber(b);
    case 'min':
      return args.length ? Math.min(...args.map(toNumber)) : null;
    case 'max':
      return args.length ? Math.max(...args.map(toNumber)) : null;
    case 'cat':
      return concatTexts(args);
    default:
      throw new RuleEvaluationError(`Operator "${op}" is not allowed`);
  }
}

/**
 * Evaluates a condition. `null`/`undefined` rules mean "always" (e.g. a field without showIf).
 *
 * @param rule - Condition or null.
 * @param data - Variable values.
 * @returns true when the rule is absent or truthy.
 */
export function ruleMatches(rule: unknown, data: RuleData): boolean {
  if (rule === null || rule === undefined) return true;
  return ruleTruthy(evaluateRule(rule, data));
}
