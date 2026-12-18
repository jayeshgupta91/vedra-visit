/**
 * @file features/admin7/notifyModel.ts
 * @module web/features/admin7
 *
 * Pure model of the notification admin screens (SYSTEM_DESIGN §5.8, §6; contracts/notifications.ts):
 * the editable rule draft (event, recipient, escalation ladder, stop condition, quiet hours),
 * conversion to the API body, plain-language validation, and the template helpers (which
 * placeholders exist, a safe preview with sample values). No React, so it is unit-tested directly.
 */
import {
  NotificationRuleUpsertSchema,
  TEMPLATE_PLACEHOLDERS,
  renderTemplate,
  unknownTemplatePlaceholders,
  type NotificationChannel,
  type NotificationRule,
  type NotificationRuleUpsert,
  type TemplateVars,
} from '@entrygate/shared';
import type { LabelKey } from '@/i18n/en';

/** Recipient kinds an admin can choose. */
export const RECIPIENT_KINDS = [
  'HOST',
  'HOST_MANAGER',
  'CURRENT_APPROVER',
  'GATE_GUARDS',
  'ROLE',
  'USER',
] as const;
/** A recipient kind. */
export type RecipientKind = (typeof RECIPIENT_KINDS)[number];

/**
 * Splits a recipient reference (`HOST`, `ROLE:SECURITY_ADMIN`, `USER:<id>`...).
 *
 * @param ref - The stored recipient.
 */
export function parseRecipient(ref: string): { kind: RecipientKind; value: string } {
  if (ref.startsWith('ROLE:')) return { kind: 'ROLE', value: ref.slice(5) };
  if (ref.startsWith('USER:')) return { kind: 'USER', value: ref.slice(5) };
  const known = RECIPIENT_KINDS.find((k) => k === ref);
  return { kind: known ?? 'HOST', value: '' };
}

/** Builds a recipient reference. */
export function formatRecipient(kind: RecipientKind, value: string): string {
  return kind === 'ROLE' || kind === 'USER' ? `${kind}:${value}` : kind;
}

/** One rung of the ladder as edited. `uid` is a local React key. */
export interface RungDraft {
  uid: string;
  afterMinutes: number | null;
  type: 'CHANNELS' | 'ACTION';
  channels: NotificationChannel[];
  skipIfChannelOff: boolean;
}

/** The editable rule. */
export interface RuleDraft {
  name: string;
  event: NotificationRule['event'];
  recipient: string;
  ladder: RungDraft[];
  stopOnDecision: boolean;
  quietOn: boolean;
  quietFrom: string;
  quietTo: string;
}

let rungCounter = 0;
/** A fresh rung (in-app notice at once). */
export function newRung(afterMinutes = 0): RungDraft {
  rungCounter += 1;
  return {
    uid: `rung-${rungCounter}`,
    afterMinutes,
    type: 'CHANNELS',
    channels: ['IN_APP'],
    skipIfChannelOff: true,
  };
}

/** A blank rule: tell the host at once. */
export function emptyRule(): RuleDraft {
  return {
    name: '',
    event: 'APPROVAL_REQUESTED',
    recipient: 'HOST',
    ladder: [{ ...newRung(0), channels: ['PUSH', 'IN_APP'] }],
    stopOnDecision: true,
    quietOn: false,
    quietFrom: '22:00',
    quietTo: '07:00',
  };
}

/** Turns a stored rule into a draft. */
export function draftFromRule(rule: NotificationRule): RuleDraft {
  const d = rule.definition;
  return {
    name: rule.name,
    event: rule.event,
    recipient: rule.recipient,
    ladder: d.ladder.map((s) => ({
      ...newRung(s.afterMinutes),
      type: s.action ? 'ACTION' : 'CHANNELS',
      channels: s.channels ? [...s.channels] : [],
      skipIfChannelOff: s.skipIfChannelOff ?? true,
    })),
    stopOnDecision: d.stopWhen === 'APPROVAL_DECIDED',
    quietOn: !!d.quietHours,
    quietFrom: d.quietHours?.from ?? '22:00',
    quietTo: d.quietHours?.to ?? '07:00',
  };
}

/** The API body of a rule draft. */
export function ruleToBody(draft: RuleDraft): NotificationRuleUpsert {
  return {
    name: draft.name.trim(),
    event: draft.event,
    recipient: draft.recipient,
    definition: {
      ladder: draft.ladder.map((r) =>
        r.type === 'ACTION'
          ? { afterMinutes: r.afterMinutes ?? 0, action: 'SHOW_CALL_HOST_TO_GUARD' as const }
          : {
              afterMinutes: r.afterMinutes ?? 0,
              channels: r.channels,
              skipIfChannelOff: r.skipIfChannelOff,
            },
      ),
      stopWhen: draft.stopOnDecision ? 'APPROVAL_DECIDED' : null,
      quietHours: draft.quietOn ? { from: draft.quietFrom, to: draft.quietTo } : null,
    },
  };
}

/** A problem with a rule draft: the label to show and the rung it belongs to, if any. */
export interface RuleProblem {
  key: LabelKey;
  /** 0-based rung index. */
  rung?: number;
}

/**
 * Checks a rule draft in plain language before the server does (the shared schema decides last).
 *
 * @param draft - The draft.
 * @returns Problems in reading order.
 */
export function validateRule(draft: RuleDraft): RuleProblem[] {
  const problems: RuleProblem[] = [];
  if (!draft.name.trim()) problems.push({ key: 'a7.rule.err.name' });
  const { kind, value } = parseRecipient(draft.recipient);
  if ((kind === 'ROLE' || kind === 'USER') && !value.trim()) {
    problems.push({ key: 'a7.rule.err.recipient' });
  }
  if (draft.ladder.length < 1) problems.push({ key: 'a7.rule.err.noRungs' });
  draft.ladder.forEach((r, i) => {
    if (r.afterMinutes === null || r.afterMinutes < 0 || r.afterMinutes > 1440) {
      problems.push({ key: 'a7.rule.err.minutes', rung: i });
    } else if (i > 0 && r.afterMinutes < (draft.ladder[i - 1]?.afterMinutes ?? 0)) {
      problems.push({ key: 'a7.rule.err.order', rung: i });
    }
    if (r.type === 'CHANNELS' && r.channels.length === 0) {
      problems.push({ key: 'a7.rule.err.channels', rung: i });
    }
  });
  if (problems.length === 0 && !NotificationRuleUpsertSchema.safeParse(ruleToBody(draft)).success) {
    problems.push({ key: 'a7.rule.err.invalid' });
  }
  return problems;
}

/** Sample values for the template preview: invented, never real visitor data. */
export const SAMPLE_VARS: Required<TemplateVars> = {
  visitorType: 'Vendor',
  gate: 'Main gate',
  site: 'Head Office',
  badgeNo: 'HQ-0042',
  decision: 'approved',
  minutes: 15,
};

/**
 * Renders a template text with the sample values, exactly as the server would.
 *
 * @param text - Title or body being edited.
 */
export function previewTemplate(text: string): string {
  return renderTemplate(text, SAMPLE_VARS);
}

/**
 * Placeholders in a text that are not allowed (the server refuses them).
 *
 * @param text - Title or body being edited.
 */
export function badPlaceholders(text: string): string[] {
  return unknownTemplatePlaceholders(text);
}

/** The placeholders an admin may insert, as `{{name}}` strings. */
export const PLACEHOLDER_TOKENS: readonly string[] = TEMPLATE_PLACEHOLDERS.map((p) => `{{${p}}}`);
