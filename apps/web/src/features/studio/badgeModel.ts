/**
 * @file features/studio/badgeModel.ts
 * @module web/features/studio
 *
 * The pure model behind the badge designer (SYSTEM_DESIGN §5.7): editing the ordered blocks of a
 * badge template (add / move / remove / change), validating the whole template with the shared
 * `BadgeTemplateUpsertSchema` (what the API accepts), the paper sizes' preview proportions and the
 * sample visitor used by the live preview. Unit tested in badgeModel.spec.ts.
 */
import {
  BadgeTemplateUpsertSchema,
  DEFAULT_BADGE_NUMBER_FORMAT,
  badgeNumberFormatProblem,
  formatBadgeNumber,
  type BadgeBlock,
  type BadgeBlockType,
  type BadgePaperSize,
  type BadgeTemplateUpsert,
} from '@entrygate/shared';

/** Width and height of a paper size in millimetres (preview proportions only). */
export const PAPER_MM: Record<BadgePaperSize, { w: number; h: number }> = {
  THERMAL_58: { w: 58, h: 90 },
  THERMAL_80: { w: 80, h: 110 },
  A6: { w: 105, h: 148 },
  A4: { w: 210, h: 297 },
};

/** The visitor the preview uses (no real person). */
export const SAMPLE_BADGE = {
  name: 'Asha Verma',
  company: 'Northwind Traders',
  host: 'Rohan Mehta',
  typeName: 'Visitor',
  typeColor: '#1d4ed8',
  orgName: 'Vedra Visit',
  /** 6 pm on the device's clock. */
  validUntil: new Date(2026, 0, 1, 18, 0),
} as const;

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
