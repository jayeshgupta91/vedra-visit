/**
 * @file features/visit/passLayout.ts
 * @module web/features/visit
 *
 * Turns a badge template (Config Studio > Badge designer) into the sections of the visitor pass
 * (ADR-066). This is the ONE layout rule: the pass on screen and paper (BadgeCard.tsx), the shared
 * PDF (badgePdf.ts) and the designer's preview (BadgePreview.tsx) all draw the sections made here,
 * so what the admin designs is what comes out. Blocks keep the designer's order; two groups are
 * placed side by side to save paper: name, company, host and text right after the photo stand
 * beside it, and the badge number / validity facts next to the QR code stand beside that.
 */
import {
  DEFAULT_BADGE_DEFINITION,
  type BadgeBlock,
  type BadgeDefinition,
  type BadgePaperSize,
  type PrintBadgeTemplate,
} from '@entrygate/shared';

/** One line of text about the visit. `scale` comes from the block's size (S, M, L). */
export interface PassLine {
  kind: 'name' | 'host' | 'company' | 'text';
  scale: number;
  /** The company answer or the admin's own text; '' for name and host (read from the visit). */
  text: string;
}

/** A fact with a label; `validity` = date, time in and valid until. */
export interface PassFact {
  kind: 'validity' | 'badgeNo';
  scale: number;
}

/** A part of the pass, from top to bottom. */
export type PassSection =
  | { kind: 'band' | 'logo'; scale: number }
  | { kind: 'hero'; scale: number; beside: PassLine[] }
  | { kind: 'line'; line: PassLine }
  /** `qr`: size of the QR code beside the facts; null = no QR code here. */
  | { kind: 'facts'; facts: PassFact[]; qr: number | null }
  | { kind: 'signatures' }
  /** `footer`: last on the pass, so it also carries the app name and the return note. */
  | { kind: 'org'; scale: number; footer: boolean };

/** Colours of the pass; `muted` is for labels and small print. */
export interface PassColors {
  background: string;
  text: string;
  muted: string;
  band: string;
}

/** Paper facts: printed width of the pass, CSS `@page` size, and `narrow` = nothing side by side. */
export interface PassPaper {
  widthMm: number;
  pageSize: string;
  narrow: boolean;
}

/** `@page` margin on every side; the pass is as wide as the paper minus two of these. */
export const PASS_MARGIN_MM = 4;

/**
 * The papers. A roll has no page height, but CSS needs one (`80mm auto` is not valid), so it is
 * long enough for a full pass. A6 is `auto`, the paper chosen in the printer: `A6` is not a CSS
 * page size (browsers ignore it), and most gates print the A6 pass on A4 sheets. A4 keeps the A6-sized pass, enlarged to half a sheet (badge.css).
 */
export const PASS_PAPERS: Record<BadgePaperSize, PassPaper> = {
  THERMAL_58: { widthMm: 50, pageSize: '58mm 200mm', narrow: true },
  THERMAL_80: { widthMm: 72, pageSize: '80mm 160mm', narrow: false },
  A6: { widthMm: 97, pageSize: 'auto', narrow: false },
  A4: { widthMm: 97, pageSize: 'A4', narrow: false },
};

/** Printed when the template cannot be loaded: a standard pass is better than none at the gate. */
export const FALLBACK_TEMPLATE: PrintBadgeTemplate = {
  id: null,
  name: 'Standard badge',
  paper: 'A6',
  copies: 1,
  definition: DEFAULT_BADGE_DEFINITION,
  version: null,
};

const SCALES = { S: 0.8, M: 1, L: 1.25 } as const;
const scaleOf = (b: BadgeBlock): number => SCALES[b.size ?? 'M'];

/** The block as a text line; null = not a text block, or nothing to print (no company given). */
function lineOf(b: BadgeBlock, answer: (field: string) => string): PassLine | null {
  const scale = scaleOf(b);
  if (b.type === 'NAME') return { kind: 'name', scale, text: '' };
  if (b.type === 'HOST') return { kind: 'host', scale, text: '' };
  const text =
    b.type === 'COMPANY' ? answer(b.field ?? 'company') : b.type === 'TEXT' ? (b.text ?? '') : '';
  if (!text.trim()) return null;
  return { kind: b.type === 'COMPANY' ? 'company' : 'text', scale, text };
}

const isLine = (b: BadgeBlock) => ['NAME', 'COMPANY', 'HOST', 'TEXT'].includes(b.type);
const isFact = (b: BadgeBlock) => ['BADGE_NO', 'VALID_UNTIL', 'QR'].includes(b.type);

/**
 * Plans the pass.
 *
 * @param definition - The template's blocks.
 * @param answer - The visitor's answer to a form field, '' when there is none.
 * @param signatureLines - `badge.signatureLines`: printed at the end, above a closing footer.
 * @returns The sections from top to bottom.
 */
export function planPass(
  definition: BadgeDefinition,
  answer: (field: string) => string,
  signatureLines: boolean,
): PassSection[] {
  const { blocks } = definition;
  const out: PassSection[] = [];
  let i = 0;
  /** Takes the blocks from `i` on for as long as they match. */
  const take = (match: (b: BadgeBlock) => boolean): BadgeBlock[] => {
    const start = i;
    while (i < blocks.length && match(blocks[i] as BadgeBlock)) i++;
    return blocks.slice(start, i);
  };
  while (i < blocks.length) {
    const block = blocks[i] as BadgeBlock;
    const scale = scaleOf(block);
    if (isFact(block)) {
      // One QR code per group: a second one starts a new group.
      let qr: number | null = null;
      const facts: PassFact[] = [];
      for (const b of take(isFact)) {
        if (b.type !== 'QR') {
          facts.push({
            kind: b.type === 'BADGE_NO' ? 'badgeNo' : 'validity',
            scale: scaleOf(b),
          });
        } else if (qr === null) qr = scaleOf(b);
        else out.push({ kind: 'facts', facts: [], qr: scaleOf(b) });
      }
      out.push({ kind: 'facts', facts, qr });
      continue;
    }
    i++;
    if (block.type === 'PHOTO') {
      const beside = take(isLine)
        .map((b) => lineOf(b, answer))
        .filter((l) => l !== null);
      out.push({ kind: 'hero', scale, beside });
    } else if (block.type === 'TYPE_BAND') out.push({ kind: 'band', scale });
    else if (block.type === 'LOGO') out.push({ kind: 'logo', scale });
    else if (block.type === 'ORG_NAME')
      out.push({ kind: 'org', scale, footer: i === blocks.length });
    else {
      const line = lineOf(block, answer);
      if (line) out.push({ kind: 'line', line });
    }
  }
  if (signatureLines) {
    const last = out.at(-1);
    out.splice(last?.kind === 'org' ? out.length - 1 : out.length, 0, { kind: 'signatures' });
  }
  return out;
}

/**
 * The colours of the pass. Without an accent colour the band has the visitor type's own colour.
 *
 * @param definition - The template.
 * @param typeColor - Colour of the visitor type.
 */
export function passColors(definition: BadgeDefinition, typeColor: string): PassColors {
  const { background, text, accent } = definition.colors ?? {};
  return {
    background: background ?? '#ffffff',
    text: text ?? '#111111',
    // Dark enough for a black-and-white printer; a chosen text colour applies to labels too.
    muted: text ?? '#444444',
    band: accent ?? typeColor,
  };
}

/**
 * Reads form answers for {@link planPass}.
 *
 * @param customData - The visit's answers by field key.
 * @param yes - Text of a ticked box.
 * @param no - Text of an unticked box.
 */
export function answerReader(
  customData: Record<string, unknown> | undefined,
  yes: string,
  no: string,
): (field: string) => string {
  return (field) => {
    const value = customData?.[field];
    if (typeof value === 'boolean') return value ? yes : no;
    return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  };
}

/**
 * The mobile number on the pass (`badge.mobileDisplay`, ADR-072).
 *
 * @param visit - `passMobile` is the server's choice (null = none); without it the masked number.
 * @returns The text to print, or null for nothing.
 */
export function passMobileOf(visit: {
  passMobile?: string | null;
  visitor: { mobileMasked: string };
}): string | null {
  return visit.passMobile === undefined ? visit.visitor.mobileMasked : visit.passMobile;
}

/** Height of the top part of an A4 sheet that belongs to the pass, with the gap below it (badge.css). */
export const PASS_HALF_MM = 148;

/**
 * Font size of the safety instructions on the lower half of an A4 sheet (ADR-073): as large as fits,
 * so three rules can be read from a distance and ten long ones still stay on the sheet.
 *
 * @param lines - The instructions.
 * @returns Size in points.
 */
export function instructionsPt(lines: readonly string[]): number {
  const fits = (pt: number) => {
    const mm = pt * 0.353;
    const perRow = Math.floor(170 / (mm * 0.55));
    const rows = lines.reduce((n, l) => n + Math.ceil(l.length / perRow), 0);
    return rows * mm * 1.35 + lines.length * 2.5 <= 100;
  };
  return [20, 17, 14].find(fits) ?? 11;
}
