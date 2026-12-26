/**
 * @file features/visit/badgePdf.ts
 * @module web/features/visit
 *
 * Draws the visitor pass on a canvas and returns it as a one-page PDF to share (ADR-064). It shows
 * the same pass in the same place as "Print badge" does on A4: the sections planned from the badge
 * template (passLayout.ts, ADR-066), on the top half of the sheet. BadgeCard.tsx + the print rules
 * in features/badge.css draw the same sections: keep the sizes in step. Drawn in the browser
 * so that names in any script look right and the photo never has to be sent anywhere again.
 * With `badge.instructionsEnabled` the lower half has the safety notice (ADR-073, ADR-074).
 * Loaded only when the guard taps "Share PDF". The mobile number is the one of the printed pass (ADR-072).
 */
import type { PrintBadgeTemplate, VisitSummary } from '@entrygate/shared';
import { formatDate, formatDateTime, formatTime, initials } from '@/lib/format';
import { imageToPdf, type ImagePdfInput } from '@/lib/imagePdf';
import type { PassVisit } from './BadgeCard';
import {
  PASS_HALF_MM,
  PASS_MARGIN_MM,
  PASS_PAPERS,
  answerReader,
  passColors,
  planPass,
  type PassFact,
  type PassLine,
  type PassSection,
  passMobileOf,
} from './passLayout';
import {
  NOTICE_BLUE,
  NOTICE_NAVY,
  NOTICE_SIGN_GAP_MM,
  NOTICE_WIDTH_MM,
  SHIELD_SHAPES,
  SIGN_BOX,
  noticeCells,
  noticeLayout,
  signOf,
  signShapes,
  type NoticeCell,
  type Shape,
} from './safetySigns';

/** Texts of the pass, already in the user's language. */
export interface BadgePdfLabels {
  host: string;
  date: string;
  inTime: string;
  validUntil: string;
  badgeNo: string;
  returnNote: string;
  instructions: string;
  signVisitor: string;
  signEmployee: string;
  yes: string;
  no: string;
}

/** Everything the pass shows. */
export interface BadgePdfInput {
  visit: PassVisit;
  /** The design (`usePrintTemplate`). Its copies are for the printer; a file is one pass. */
  template: Pick<PrintBadgeTemplate, 'paper' | 'definition'>;
  orgName: string;
  appName: string;
  logoUrl?: string;
  /** Object URL of the visitor's photo; null = initials, as on the printed pass. */
  photoUrl: string | null;
  /** `badge.signatureLines`. */
  signatureLines: boolean;
  /** Safety instructions for the lower half of the sheet (ADR-073); empty = none. */
  instructions: readonly string[];
  labels: BadgePdfLabels;
}

/** CSS pixels per millimetre: the drawing uses the pixel sizes of the printed pass. */
const MM = 96 / 25.4;
/** How much A4 paper enlarges the A6-sized pass (`zoom` in badge.css); a roll's pass is not. */
const A4_ZOOM = 1.2;
/** Down to the middle of the sheet: a pass with very long names still stays on the top half. */
const MAX_HEIGHT_MM = 297 / 2 - PASS_MARGIN_MM;
/** Canvas pixels per layout pixel: about 320 dpi on paper. */
const SCALE = 4;
/** Drawing height; the picture is cut to what was used. */
const MAX_HEIGHT = 2400;
const PAD = 16;
/** Line height of the pass. */
const LINE = 1.25;
/** Lines that stay black for a mono printer, whatever the template's colours are. */
const DARK = '#111';
/** Narrower columns than this make the date and time stand below each other (badge.css). */
const MIN_FACT = 84;

/** Loads a picture. `crossOrigin` keeps the canvas readable when the logo is on another host. */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image could not be loaded'));
    img.src = src;
  });
}

/** Splits text into lines no wider than `max`; a single longer word is broken by character. */
function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= max) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    // Graphemes, not code points: a Devanagari letter and its vowel sign must stay together.
    for (const { segment } of new Intl.Segmenter().segment(word)) {
      if (line && ctx.measureText(line + segment).width > max) {
        lines.push(line);
        line = '';
      }
      line += segment;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * File name of the shared pass: the badge number only, no personal data.
 *
 * @param visit - The visit.
 * @returns e.g. `visitor-pass_HQ-261219-0007.pdf`.
 */
export function badgePdfName(visit: Pick<VisitSummary, 'badgeNo'>): string {
  const no = (visit.badgeNo ?? '').replace(/[^\w-]+/g, '-');
  return no ? `visitor-pass_${no}.pdf` : 'visitor-pass.pdf';
}

/** A canvas as JPEG bytes. */
async function toJpeg(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const jpeg = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', 0.92),
  );
  if (!jpeg) throw new Error('No picture');
  return new Uint8Array(await jpeg.arrayBuffer());
}

/** Draws the paths of a sign (safetySigns.ts) with its view box scaled to `size` at (x, y). */
function drawShapes(
  ctx: CanvasRenderingContext2D,
  shapes: readonly Shape[],
  x: number,
  y: number,
  size: number,
  box: number,
): void {
  for (const { d, fill, stroke, width, at } of shapes) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / box, size / box);
    if (at) {
      ctx.translate(at.x, at.y);
      ctx.scale(at.scale, at.scale);
    }
    const path = new Path2D(d);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill(path);
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width ?? 1;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.stroke(path);
    }
    ctx.restore();
  }
}

/**
 * Draws the safety notice as it is on the printed sheet (SafetyNotice.tsx and the half-sheet rules
 * in badge.css): keep the two in step.
 *
 * @param title - Heading.
 * @param lines - The instructions, in this order.
 * @param font - Font family.
 * @returns The picture and its place on the lower half of the page.
 */
async function drawInstructions(
  title: string,
  lines: readonly string[],
  font: string,
): Promise<ImagePdfInput> {
  const layout = noticeLayout(lines);
  const width = NOTICE_WIDTH_MM * MM;
  const size = (layout.pt * 96) / 72;
  const row = size * layout.line;
  const border = 0.4 * MM;
  const head = layout.headMm * MM;
  const pad = layout.padMm * MM;
  const gap = layout.gapMm * MM;
  const inner = layout.cardPadMm * MM;
  const sign = layout.signMm * MM;
  const signGap = NOTICE_SIGN_GAP_MM * MM;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas');
  const body = `600 ${size}px ${font}`;
  ctx.font = body;

  const fullWidth = width - 2 * border - 2 * pad;
  const column = (fullWidth - (layout.columns - 1) * gap) / layout.columns;
  const places = noticeCells(lines.length, layout);
  const cards = lines.map((line, i) => {
    const { row: gridRow, start, span } = places[i] as NoticeCell;
    const w = span > 2 ? fullWidth : column;
    // `start` counts half columns, each half a column and half a gap wide.
    const x = border + pad + ((start - 1) / 2) * (column + gap);
    const room = w - 2 * inner - (layout.stacked ? 0 : sign + signGap);
    return { line, gridRow, x, w, room, rows: wrap(ctx, line, room) };
  });
  const gridRows = Math.ceil(lines.length / layout.columns);
  /** Height of a text; on the board every card keeps room for the longest one (badge.css). */
  const textHeight = (rows: string[]) =>
    Math.max(rows.length, layout.stacked ? layout.textLines : 1) * row;
  const tallest = Math.max(
    ...cards.map(({ rows }) => {
      const text = textHeight(rows);
      return 2 * inner + (layout.stacked ? sign + signGap + text : Math.max(sign, text));
    }),
  );
  const fixed = 2 * border + head + 2 * pad + (gridRows - 1) * gap;
  // As on an A4 print, the notice fills the rest of the sheet below the pass.
  const height = Math.max(
    (297 - PASS_HALF_MM - 2 * PASS_MARGIN_MM) * MM,
    fixed + gridRows * tallest,
  );
  const cardHeight = (height - fixed) / gridRows;

  // Setting the size clears the canvas and its font, so it comes after measuring.
  canvas.width = Math.round(width * SCALE);
  canvas.height = Math.ceil(height * SCALE);
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = '#fff';
  // One pixel more: the canvas is rounded up, and an unpainted edge turns black in a JPEG.
  ctx.fillRect(0, 0, width + 1, height + 1);

  // Header band: shield and title centred together, with the blue stripe below.
  ctx.fillStyle = NOTICE_NAVY;
  ctx.beginPath();
  ctx.roundRect(0, 0, width, border + head, [3 * MM, 3 * MM, 0, 0]);
  ctx.fill();
  ctx.fillStyle = NOTICE_BLUE;
  ctx.fillRect(border, border + head - MM, width - 2 * border, MM);
  const heading = title.toUpperCase();
  const shield = head * 0.66;
  const headGap = 3.5 * MM;
  ctx.font = `800 ${(layout.titlePt * 96) / 72}px ${font}`;
  ctx.letterSpacing = '2px';
  const headLeft = (width - shield - headGap - ctx.measureText(heading).width) / 2;
  // The stripe is part of the header's height, so its contents sit half a mm higher.
  const headMiddle = border + (head - MM) / 2;
  drawShapes(ctx, SHIELD_SHAPES, headLeft, headMiddle - shield / 2, shield, 24);
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(heading, headLeft + shield + headGap, headMiddle);
  ctx.letterSpacing = '0px';

  cards.forEach(({ line, gridRow, x, w, room, rows }, i) => {
    const y = border + head + pad + gridRow * (cardHeight + gap);
    ctx.fillStyle = '#f7f9fd';
    ctx.strokeStyle = '#b4bfd6';
    ctx.lineWidth = 0.3 * MM;
    ctx.beginPath();
    ctx.roundRect(x + 0.15 * MM, y + 0.15 * MM, w - 0.3 * MM, cardHeight - 0.3 * MM, 2 * MM);
    ctx.fill();
    ctx.stroke();

    const text = rows.length * row;
    const signX = layout.stacked ? x + (w - sign) / 2 : x + inner;
    const signY = layout.stacked
      ? y + (cardHeight - sign - signGap - textHeight(rows)) / 2
      : y + (cardHeight - sign) / 2;
    const found = signOf(line);
    drawShapes(ctx, signShapes(found), signX, signY, sign, SIGN_BOX);
    if (found.kind === 'number') {
      ctx.fillStyle = NOTICE_NAVY;
      ctx.font = `800 ${(sign * 23) / SIGN_BOX}px ${font}`;
      ctx.textAlign = 'center';
      ctx.fillText(String(i + 1), signX + sign / 2, signY + (sign * 24.5) / SIGN_BOX);
    }

    ctx.fillStyle = DARK;
    ctx.font = body;
    ctx.textAlign = layout.stacked ? 'center' : 'left';
    const textX = layout.stacked ? x + w / 2 : x + inner + sign + signGap;
    const textY = layout.stacked ? signY + sign + signGap : y + (cardHeight - text) / 2;
    // Middle of each line box, as the browser centres its text.
    rows.forEach((value, n) => ctx.fillText(value, textX, textY + n * row + row / 2, room));
  });

  // The frame last, over the edges of the band.
  ctx.strokeStyle = NOTICE_NAVY;
  ctx.lineWidth = border;
  ctx.beginPath();
  ctx.roundRect(border / 2, border / 2, width - border, height - border, 3 * MM);
  ctx.stroke();
  return {
    jpeg: await toJpeg(canvas),
    widthPx: canvas.width,
    heightPx: canvas.height,
    widthMm: NOTICE_WIDTH_MM,
    maxHeightMm: 297 - PASS_HALF_MM - 2 * PASS_MARGIN_MM,
    topMm: PASS_MARGIN_MM + PASS_HALF_MM,
  };
}

/**
 * Makes the PDF of the pass.
 *
 * @param input - Visit, branding, photo and labels.
 * @returns The PDF file.
 * @throws Error when the browser cannot draw it (no canvas, unreadable photo).
 */
export async function makeBadgePdf(input: BadgePdfInput): Promise<Blob> {
  const { visit, labels, template } = input;
  const paper = PASS_PAPERS[template.paper];
  const WIDTH = paper.widthMm * MM;
  const colors = passColors(template.definition, visit.visitorType.color);
  const sections = planPass(
    template.definition,
    answerReader(visit.customData, labels.yes, labels.no),
    input.signatureLines,
  );
  const [photo, logo, qr] = await Promise.all([
    input.photoUrl ? loadImage(input.photoUrl) : null,
    // The logo is decoration: a host that refuses it must not stop the pass.
    input.logoUrl ? loadImage(input.logoUrl).catch(() => null) : null,
    visit.qrToken
      ? import('qrcode')
          .then((mod) =>
            mod.toDataURL(visit.qrToken as string, {
              margin: 1,
              width: 420,
              errorCorrectionLevel: 'M',
            }),
          )
          .then(loadImage)
      : null,
  ]);

  // The app's own font, so the PDF and the printed pass look alike.
  const font = getComputedStyle(document.body).fontFamily || 'sans-serif';
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(WIDTH * SCALE);
  canvas.height = MAX_HEIGHT * SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas');
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, WIDTH, MAX_HEIGHT);
  ctx.textBaseline = 'top';

  let y = 0;
  /** Writes wrapped text at `y` and moves `y` below it. */
  const text = (
    value: string,
    size: number,
    weight: number,
    color: string,
    {
      x = WIDTH / 2,
      max = WIDTH - 2 * PAD,
      align = 'center',
    }: { x?: number; max?: number; align?: CanvasTextAlign } = {},
  ) => {
    ctx.font = `${weight} ${size}px ${font}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    for (const line of wrap(ctx, value, max)) {
      ctx.fillText(line, x, y);
      y += size * LINE;
    }
  };
  const rule = (x1: number, x2: number, color: string, width = 1, dash: number[] = []) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x1, y);
    ctx.lineTo(x2, y);
    ctx.stroke();
    ctx.setLineDash([]);
  };

  const MUTED = colors.muted;
  /** Where a line of text goes. */
  interface Box {
    x: number;
    max: number;
    align: CanvasTextAlign;
  }
  const centred: Box = { x: WIDTH / 2, max: WIDTH - 2 * PAD, align: 'center' };

  /** Name (with the mobile), company, host or free text. */
  const drawLine = (line: PassLine, box: Box, divider: boolean) => {
    const s = line.scale;
    if (line.kind === 'name') {
      text(visit.visitor.fullName, 26 * s, 800, colors.text, box);
      const mobile = passMobileOf(visit);
      if (mobile) text(mobile, 14 * s, 400, MUTED, box);
    } else if (line.kind === 'host') {
      if (divider) {
        y += 6;
        const left = box.align === 'left' ? box.x : box.x - box.max / 2;
        rule(left, left + box.max, '#bbb');
        y += 7;
      }
      text(labels.host.toUpperCase(), 12 * s, 400, MUTED, box);
      text(visit.host.name, 18 * s, 700, colors.text, box);
      if (visit.host.department) text(visit.host.department, 14 * s, 400, MUTED, box);
    } else {
      text(line.text, 16 * s, line.kind === 'company' ? 600 : 400, colors.text, box);
    }
  };

  const drawBand = (scale: number) => {
    // Measured first, because its height depends on how the type name wraps.
    const type = visit.visitorType.name.toUpperCase();
    const size = 28 * scale;
    ctx.letterSpacing = '2px';
    ctx.font = `800 ${size}px ${font}`;
    const height = wrap(ctx, type, WIDTH - 2 * PAD).length * size * LINE + 24;
    const bandTop = y;
    ctx.fillStyle = colors.band;
    ctx.fillRect(0, y, WIDTH, height);
    // Glyphs sit high in their line box, so start a little lower to look centred.
    y += 15;
    text(type, size, 800, '#fff');
    ctx.letterSpacing = '0px';
    y = bandTop + height + 1.5;
    rule(0, WIDTH, DARK, 3);
    y += 1.5;
  };

  const drawLogo = (scale: number) => {
    const size = 18 * scale;
    y += 7;
    ctx.font = `600 ${12 * scale}px ${font}`;
    const gap = logo ? size + 6 : 0;
    const left = Math.max(PAD, (WIDTH - ctx.measureText(input.appName).width - gap) / 2);
    const rowTop = y;
    if (logo) ctx.drawImage(logo, left, y, size, size);
    y += 2;
    text(input.appName, 12 * scale, 600, MUTED, {
      x: left + gap,
      max: WIDTH - PAD - left - gap,
      align: 'left',
    });
    y = Math.max(y, rowTop + size);
  };

  /** The photo, cropped to a square from the middle, or the initials. */
  const drawPhoto = (px: number, size: number) => {
    const photoTop = y;
    if (photo) {
      const side = Math.min(photo.naturalWidth, photo.naturalHeight);
      const sx = (photo.naturalWidth - side) / 2;
      const sy = (photo.naturalHeight - side) / 2;
      ctx.drawImage(photo, sx, sy, side, side, px, y, size, size);
    } else {
      ctx.fillStyle = '#bbb';
      ctx.fillRect(px, y, size, size);
      y += size / 2 - 26;
      text(initials(visit.visitor.fullName), 44, 700, '#fff', { x: px + size / 2, max: size });
    }
    ctx.strokeStyle = DARK;
    ctx.lineWidth = 2;
    ctx.strokeRect(px, photoTop, size, size);
    y = photoTop + size;
  };

  const drawHero = (scale: number, beside: PassLine[]) => {
    y += 3 * MM;
    const size = 34 * MM * scale;
    if (paper.narrow || beside.length === 0) {
      drawPhoto((WIDTH - size) / 2, size);
      if (beside.length > 0) y += 2 * MM;
      beside.forEach((line, i) => drawLine(line, centred, i > 0));
    } else {
      const heroTop = y;
      drawPhoto(3 * MM, size);
      const x = 3 * MM + size + 3 * MM;
      const box: Box = { x, max: WIDTH - 3 * MM - x, align: 'left' };
      const lines = () => beside.forEach((line, i) => drawLine(line, box, i > 0));
      // Centred against the photo. Drawn twice: the first pass measures.
      y = heroTop;
      lines();
      const height = y - heroTop;
      ctx.fillStyle = colors.background;
      ctx.fillRect(x - 2, heroTop, WIDTH - x + 2, height + 10);
      y = heroTop + Math.max(0, (size - height) / 2);
      lines();
      y = heroTop + Math.max(size, height);
    }
    y += 2 * MM;
  };

  const drawFacts = (facts: PassFact[], qrScale: number | null) => {
    y += 12;
    const top = y;
    const qrSize = qrScale === null ? 0 : 30 * MM * qrScale;
    const beside = !paper.narrow && facts.length > 0 && qrScale !== null;
    const width = WIDTH - 2 * PAD - (beside ? qrSize + 12 : 0);
    const fact = (label: string, value: string, s: number, x = PAD, max = width) => {
      text(label.toUpperCase(), 12 * s, 400, MUTED, { x, max, align: 'left' });
      text(value, 16 * s, 700, colors.text, { x, max, align: 'left' });
    };
    facts.forEach(({ kind, scale }, i) => {
      if (i > 0) y += 8;
      if (kind === 'badgeNo') {
        fact(labels.badgeNo, visit.badgeNo ?? '—', scale);
        return;
      }
      const half = (width - 12) / 2;
      if (half >= MIN_FACT) {
        const rowTop = y;
        fact(labels.date, formatDate(visit.checkInAt), scale, PAD, half);
        const dateEnd = y;
        y = rowTop;
        fact(labels.inTime, formatTime(visit.checkInAt), scale, PAD + half + 12, half);
        y = Math.max(y, dateEnd);
      } else {
        fact(labels.date, formatDate(visit.checkInAt), scale);
        y += 8;
        fact(labels.inTime, formatTime(visit.checkInAt), scale);
      }
      // No maximum stay (ADR-065): nothing to print.
      if (visit.expectedOutAt) {
        y += 8;
        fact(labels.validUntil, formatDateTime(visit.expectedOutAt), scale);
      }
    });
    if (qrScale === null) return;
    if (!beside && facts.length > 0) y += 12;
    const qrTop = Math.round(beside ? top : y);
    if (qr) {
      // Whole canvas pixels and no smoothing keep the code sharp for the scanner.
      ctx.imageSmoothingEnabled = false;
      const x = beside ? WIDTH - PAD - qrSize : (WIDTH - qrSize) / 2;
      ctx.drawImage(qr, x, qrTop, qrSize, qrSize);
      ctx.imageSmoothingEnabled = true;
    }
    y = Math.max(y, qrTop + qrSize);
  };

  const drawSignatures = () => {
    y += 48;
    const width = (WIDTH - 2 * PAD - 16) / 2;
    const lineY = y;
    let end = y;
    [labels.signVisitor, labels.signEmployee].forEach((label, i) => {
      const x = PAD + i * (width + 16);
      y = lineY;
      rule(x, x + width, colors.text);
      y += 4;
      text(label, 12, 400, MUTED, { x: x + width / 2, max: width });
      end = Math.max(end, y);
    });
    y = end;
  };

  const drawOrg = (scale: number, footer: boolean) => {
    if (!footer) {
      y += 8;
      text(input.orgName || input.appName, 14 * scale, 600, colors.text);
      y += 8;
      return;
    }
    y += 12;
    rule(0, WIDTH, '#888', 1, [4, 3]);
    y += 8;
    const org = input.orgName ? `${input.orgName} · ` : '';
    text(`${org}${input.appName} · ${labels.returnNote}`, 12 * scale, 400, MUTED);
  };

  const draw = (section: PassSection) => {
    switch (section.kind) {
      case 'band':
        return drawBand(section.scale);
      case 'logo':
        return drawLogo(section.scale);
      case 'hero':
        return drawHero(section.scale, section.beside);
      case 'line':
        y += 8;
        return drawLine(section.line, centred, false);
      case 'facts':
        return drawFacts(section.facts, section.qr);
      case 'signatures':
        return drawSignatures();
      case 'org':
        return drawOrg(section.scale, section.footer);
    }
  };
  sections.forEach(draw);
  // Space below the last section, unless the pass ends with the coloured band.
  if (sections.at(-1)?.kind !== 'band') y += 8;

  // Cut the page to the part that was used.
  const page = document.createElement('canvas');
  page.width = canvas.width;
  page.height = Math.min(canvas.height, Math.ceil(y * SCALE));
  const pageCtx = page.getContext('2d');
  if (!pageCtx) throw new Error('No canvas');
  pageCtx.fillStyle = '#fff';
  pageCtx.fillRect(0, 0, page.width, page.height);
  // The thin rounded outline of the printed pass; half of the line falls outside, hence the inset.
  pageCtx.beginPath();
  pageCtx.roundRect(SCALE / 2, SCALE / 2, page.width - SCALE, page.height - SCALE, 3 * MM * SCALE);
  pageCtx.save();
  pageCtx.clip();
  pageCtx.drawImage(canvas, 0, 0);
  pageCtx.restore();
  pageCtx.strokeStyle = '#000';
  pageCtx.lineWidth = SCALE;
  pageCtx.stroke();
  const pass: ImagePdfInput = {
    jpeg: await toJpeg(page),
    widthPx: page.width,
    heightPx: page.height,
    widthMm: paper.widthMm * (template.paper.startsWith('THERMAL') ? 1 : A4_ZOOM),
    maxHeightMm: MAX_HEIGHT_MM,
    topMm: PASS_MARGIN_MM,
  };
  return input.instructions.length > 0
    ? imageToPdf(pass, await drawInstructions(labels.instructions, input.instructions, font))
    : imageToPdf(pass);
}
