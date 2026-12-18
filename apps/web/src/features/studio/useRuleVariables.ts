/**
 * @file features/studio/useRuleVariables.ts
 * @module web/features/studio
 *
 * The variables the rule builder offers in one context (SYSTEM_DESIGN §5.5): a form field's
 * `showIf` may use the form's own fields and the visit facts the guard already chose (client and
 * server must decide visibility identically, so no time or history there); a flow step's
 * `enabledIf` and an approval policy's `when` / `autoApproveIf` (context POLICY, ADR-037) may use
 * the visit, visitor, host and time variables. Names come from the shared
 * engine's whitelists, display text from the labels (`studio.var.*`), and the visitor-type codes
 * and form-field choices come from the screen.
 */
import { useMemo } from 'react';
import {
  FORM_RULE_VARIABLES,
  RULE_VARIABLES,
  type FormField,
  type RuleContextKind,
} from '@entrygate/shared';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import type { RuleValueKind, RuleVariable } from './ruleModel';

/** Value kind of each fixed variable (the rest are text). */
const FIXED_KIND: Record<string, RuleValueKind> = {
  'visitor.isRepeat': 'boolean',
  'visitor.visitCount': 'number',
  'visitor.daysSinceLastVisit': 'number',
  'visitor.watchlist': 'boolean',
  'host.isActive': 'boolean',
  'time.hour': 'number',
  'time.dayOfWeek': 'number',
  'time.isWorkingHours': 'boolean',
  'time.isHoliday': 'boolean',
};

/** Inputs of {@link useRuleVariables}. */
export interface RuleVariableInputs {
  context: RuleContextKind;
  /** Form fields a FORM rule may refer to (not the field the rule belongs to). */
  fields?: readonly FormField[];
  /** Visitor type codes, offered as choices of `visit.typeCode`. */
  typeCodes?: readonly string[];
}

/** The list of variables for the builder's first dropdown. */
export function useRuleVariables({ context, fields = [], typeCodes = [] }: RuleVariableInputs) {
  const t = useLabels();
  return useMemo<RuleVariable[]>(() => {
    const names: readonly string[] = context === 'FORM' ? FORM_RULE_VARIABLES : RULE_VARIABLES;
    const fixed = names.map<RuleVariable>((name) => ({
      name,
      label: t(`studio.var.${name}` as LabelKey),
      kind: FIXED_KIND[name] ?? 'text',
      ...(name === 'visit.typeCode' && typeCodes.length > 0 ? { choices: typeCodes } : {}),
    }));
    const own = fields
      .filter((f) => f.label.trim())
      .map<RuleVariable>((f) => ({
        name: `form.${f.key}`,
        label: f.label,
        kind: f.type === 'boolean' ? 'boolean' : f.type === 'number' ? 'number' : 'text',
        ...(f.type === 'select' && f.options?.length ? { choices: f.options } : {}),
      }));
    return [...own, ...fixed];
  }, [context, fields, typeCodes, t]);
}
