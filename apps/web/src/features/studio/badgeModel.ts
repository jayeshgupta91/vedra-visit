/**
 * @file features/studio/badgeModel.ts
 * @module web/features/studio
 *
 * The pure model behind the badge designer (SYSTEM_DESIGN §5.7): editing the ordered blocks of a
 * badge template (add / move / remove / change), validating the whole template with the shared
 * `BadgeTemplateUpsertSchema` (what the API accepts) and the sample visitor of the live preview. Unit tested in badgeModel.spec.ts.
 */
import {
  BadgeTemplateUpsertSchema,
  DEFAULT_BADGE_NUMBER_FORMAT,
  badgeNumberFormatProblem,
  formatBadgeNumber,
  passMobileText,
  type BadgeBlock,
  type BadgeBlockType,
  type BadgeDefinition,
  type BadgeTemplateUpsert,
  type PassMobileDisplay,
} from '@entrygate/shared';
import type { PassVisit } from '@/features/visit/BadgeCard';

/**
 * The visitor of the preview (no real person): inside since 10:00 today, expected out at 18:00.
 *
 * @param definition - The template: the form field of each company block gets the sample company.
 * @param badgeNo - Sample badge number.
 * @param mobileDisplay - `badge.mobileDisplay`.
 */
export function sampleVisit(
  definition: BadgeDefinition,
  badgeNo: string,
  mobileDisplay: PassMobileDisplay = 'MASKED',
): PassVisit {
  const at = (hour: number) => new Date(new Date().setHours(hour, 0, 0, 0)).toISOString();
  return {
    id: 'sample',
    status: 'CHECKED_IN',
    badgeNo,
    qrToken: 'SAMPLE',
    visitor: {
      id: 'sample',
      fullName: 'Asha Verma',
      mobileMasked: '98xxxxxx21',
      photoFileId: null,
    },
    visitorType: { id: 'sample', code: 'VISITOR', name: 'Visitor', color: '#1d4ed8' },
    host: { id: 'sample', name: 'Rohan Mehta', department: 'Engineering' },
    purpose: 'Meeting',
    gateIn: null,
    gateOut: null,
    createdAt: at(10),
    checkInAt: at(10),
    checkOutAt: null,
    expectedOutAt: at(18),
    overstay: false,
    approvalRequestedAt: null,
    passMobile: passMobileText('9876543221', mobileDisplay),
    customData: Object.fromEntries(
      definition.blocks
        .filter((b) => b.type === 'COMPANY')
        .map((b) => [b.field ?? 'company', 'Northwind Traders']),
    ),
  };
}

/** A new block of a type with sensible defaults. */
export function newBlock(type: BadgeBlockType): BadgeBlock {
  if (type === 'TEXT') return { type, text: 'Text', size: 'M' };
  if (type === 'COMPANY') return { type, field: 'company' };
  return { type };
}

/** Appends a block. */
export function addBlock(blocks: readonly BadgeBlock[], type: BadgeBlockType): BadgeBlock[] {
  return [...blocks, newBlock(type)];
}

/** Removes the block at an index. */
export function removeBlock(blocks: readonly BadgeBlock[], index: number): BadgeBlock[] {
  return blocks.filter((_, i) => i !== index);
}

/** Moves the block at an index one place up or down; no-op at the ends. */
export function moveBlock(
  blocks: readonly BadgeBlock[],
  index: number,
  delta: -1 | 1,
): BadgeBlock[] {
  const j = index + delta;
  const a = blocks[index];
  const b = blocks[j];
  if (!a || !b) return [...blocks];
  const copy = [...blocks];
  copy[index] = b;
  copy[j] = a;
  return copy;
}

/** Changes a block; empty optional texts are removed so the payload stays clean. */
export function updateBlock(
  blocks: readonly BadgeBlock[],
  index: number,
  patch: Partial<BadgeBlock>,
): BadgeBlock[] {
  return blocks.map((b, i) => {
    if (i !== index) return b;
    const next: BadgeBlock = { ...b, ...patch };
    if (next.type !== 'TEXT') delete next.text;
    if (next.type !== 'COMPANY') delete next.field;
    if (next.field === '') delete next.field;
    return next;
  });
}

/** Result of validating a template. */
export type BadgeValidation =
  { ok: true; body: BadgeTemplateUpsert } | { ok: false; messages: string[] };

/** Validates a template body with the shared schema; messages are the schema's own. */
export function validateBadge(body: BadgeTemplateUpsert): BadgeValidation {
  const parsed = BadgeTemplateUpsertSchema.safeParse(body);
  if (parsed.success) return { ok: true, body: parsed.data };
  return {
    ok: false,
    messages: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
  };
}

/** True when two template bodies are equal (so Save can stay disabled). */
export function sameBadge(a: BadgeTemplateUpsert, b: BadgeTemplateUpsert): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A sample badge number (site HQ, today's date, sequence 7). */
export function sampleBadgeNumber(numberFormat: string, today = new Date()): string {
  const pattern = badgeNumberFormatProblem(numberFormat)
    ? DEFAULT_BADGE_NUMBER_FORMAT
    : numberFormat;
  const day = today.toISOString().slice(0, 10);
  return formatBadgeNumber(pattern, 'HQ', day, 7);
}
