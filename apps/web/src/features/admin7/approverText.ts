/**
 * @file features/admin7/approverText.ts
 * @module web/features/admin7
 *
 * Plain-language names of approver references for lists, summaries and confirmations of the
 * approval policy screens. Kept apart from the picker component so both the editor and the policy
 * list can use it (and so the component file exports only components).
 */
import type { RoleAdmin, StaffUser } from '@entrygate/shared';
import type { LabelKey } from '@/i18n/en';
import { parseApprover } from './policyModel';

/** Roles and users the pickers may offer (undefined = the admin cannot read them). */
export interface ApproverChoices {
  roles?: readonly RoleAdmin[];
  users?: readonly StaffUser[];
}

/**
 * Plain-language name of an approver reference ("The host", "Anyone with a role: Security admin",
 * "Rohan Mehta"). Unknown role codes and user ids are shown as typed.
 *
 * @param ref - The approver reference.
 * @param t - Label function.
 * @param choices - Roles and users when the admin can read them.
 */
export function approverText(
  ref: string,
  t: (key: LabelKey) => string,
  choices: ApproverChoices = {},
): string {
  const { kind, value } = parseApprover(ref);
  if (kind === 'ROLE') {
    const role = choices.roles?.find((r) => r.code === value);
    return `${t('a7.approver.ROLE')}: ${role?.name ?? value}`;
  }
  if (kind === 'USER') {
    const user = choices.users?.find((u) => u.id === value);
    return user?.name ?? `${t('a7.approver.USER')}: ${value.slice(0, 8)}`;
  }
  return t(`a7.approver.${kind}` as LabelKey);
}
