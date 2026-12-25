/**
 * @file features/visit/badgePdf.ts
 * @module web/features/visit
 *
 * Draws the visitor pass on a canvas and returns it as a one-page PDF to share (ADR-064). It shows
 * the same pass in the same place as "Print badge" does on A4: photo on the left, on the top half of
 * the sheet (BadgeCard.tsx + the print rules in features/badge.css): keep them in step. Drawn in the browser
 * so that names in any script look right and the photo never has to be sent anywhere again.
 * Loaded only when the guard taps "Share PDF". The mobile number is always masked (ADR-049).
 */
import type { VisitSummary } from '@entrygate/shared';
import { formatDate, formatDateTime, formatTime, initials } from '@/lib/format';
import { imageToPdf } from '@/lib/imagePdf';

/** Texts of the pass, already in the user's language. */
export interface BadgePdfLabels {
  host: string;
  date: string;
  inTime: string;
  validUntil: string;
  badgeNo: string;
  returnNote: string;
  signVisitor: string;
  signEmployee: string;
}

/** Everything the pass shows. */
export interface BadgePdfInput {
  visit: VisitSummary;
  orgName: string;
  appName: string;
  logoUrl?: string;
  /** Object URL of the visitor's photo; null = initials, as on the printed pass. */
  photoUrl: string | null;
  /** `badge.signatureLines`. */
  signatureLines: boolean;
  labels: BadgePdfLabels;
}

/** CSS pixels per millimetre: the drawing uses the pixel sizes of the printed pass. */
const MM = 96 / 25.4;
/** Printed pass width (97 mm, badge.css), and how much A4 paper enlarges it (`zoom` there). */
const WIDTH_MM = 97;
const A4_ZOOM = 1.2;
const WIDTH = WIDTH_MM * MM;
/** The `@page` margin of the printed pass. */
const PAGE_MARGIN_MM = 4;
/** Down to the middle of the sheet: a pass with very long names still stays on the top half. */
const MAX_HEIGHT_MM = 297 / 2 - PAGE_MARGIN_MM;
/** Canvas pixels per layout pixel: about 320 dpi on paper. */
const SCALE = 4;
/** Drawing height; the picture is cut to what was used. */
const MAX_HEIGHT = 1200;
const PAD = 16;
/** Line height of the pass. */
const LINE = 1.25;
const DARK = '#111';
const MUTED = '#444';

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

/**
 * Makes the PDF of the pass.
 *
 * @param input - Visit, branding, photo and labels.
 * @returns The PDF file.
 * @throws Error when the browser cannot draw it (no canvas, unreadable photo).
 */
export async function makeBadgePdf(input: BadgePdfInput): Promise<Blob> {
  const { visit, labels } = input;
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
  ctx.fillStyle = '#fff';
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

  // Type band. Measured first, because its height depends on how the type name wraps.
  const type = visit.visitorType.name.toUpperCase();
  ctx.letterSpacing = '2px';
  ctx.font = `800 28px ${font}`;
  const bandHeight = wrap(ctx, type, WIDTH - 2 * PAD).length * 28 * LINE + 24;
  ctx.fillStyle = visit.visitorType.color;
  ctx.fillRect(0, 0, WIDTH, bandHeight);
  y = 12;
  // Glyphs sit high in their line box, so start a little lower to look centred.
  y += 3;
  text(type, 28, 800, '#fff');
  ctx.letterSpacing = '0px';
  y = bandHeight + 1.5;
  rule(0, WIDTH, DARK, 3);
  y += 9;

  if (logo) {
    ctx.font = `600 12px ${font}`;
    const left = (WIDTH - ctx.measureText(input.appName).width - 24) / 2;
    ctx.drawImage(logo, left, y, 18, 18);
    y += 2;
    text(input.appName, 12, 600, MUTED, { x: left + 24, align: 'left' });
    y += 6;
  }

  // Photo on the left, cropped to a square from the middle.
  y += 3 * MM;
  const size = 34 * MM;
  const px = 3 * MM;
  const heroTop = y;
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
    y = heroTop;
  }
  ctx.strokeStyle = DARK;
  ctx.lineWidth = 2;
  ctx.strokeRect(px, y, size, size);

  // Name and host on the right, centred against the photo. Drawn twice: the first pass measures.
  const nameX = px + size + 3 * MM;
  const beside = { x: nameX, max: WIDTH - 3 * MM - nameX, align: 'left' as const };
  const person = () => {
    text(visit.visitor.fullName, 26, 800, DARK, beside);
    text(visit.visitor.mobileMasked, 14, 400, MUTED, beside);
    y += 6;
    rule(nameX, WIDTH - 3 * MM, '#bbb');
    y += 7;
    text(labels.host.toUpperCase(), 12, 400, MUTED, beside);
    text(visit.host.name, 18, 700, DARK, beside);
    if (visit.host.department) text(visit.host.department, 14, 400, MUTED, beside);
  };
  person();
  const personHeight = y - heroTop;
  ctx.fillStyle = '#fff';
  ctx.fillRect(nameX - 2, heroTop, WIDTH - nameX + 2, personHeight + 10);
  y = heroTop + Math.max(0, (size - personHeight) / 2);
  person();
  y = heroTop + Math.max(size, personHeight) + 2 * MM + 12;

  // Facts on the left (date and time side by side), QR code on the right.
  const top = y;
  const qrSize = 30 * MM;
  const factsWidth = WIDTH - 2 * PAD - qrSize - 12;
  const half = (factsWidth - 12) / 2;
  const fact = (label: string, value: string, x = PAD, max = factsWidth) => {
    text(label.toUpperCase(), 12, 400, MUTED, { x, max, align: 'left' });
    text(value, 16, 700, DARK, { x, max, align: 'left' });
  };
  fact(labels.date, formatDate(visit.checkInAt), PAD, half);
  const dateEnd = y;
  y = top;
  fact(labels.inTime, formatTime(visit.checkInAt), PAD + half + 12, half);
  y = Math.max(y, dateEnd) + 8;
  fact(labels.validUntil, formatDateTime(visit.expectedOutAt));
  y += 8;
  fact(labels.badgeNo, visit.badgeNo ?? '—');
  if (qr) {
    // Whole canvas pixels and no smoothing keep the code sharp for the scanner.
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(qr, WIDTH - PAD - qrSize, Math.round(top), qrSize, qrSize);
    ctx.imageSmoothingEnabled = true;
  }
  y = Math.max(y, top + qrSize);

  if (input.signatureLines) {
    y += 48;
    const width = (WIDTH - 2 * PAD - 16) / 2;
    const lineY = y;
    let end = y;
    [labels.signVisitor, labels.signEmployee].forEach((label, i) => {
      const x = PAD + i * (width + 16);
      y = lineY;
      rule(x, x + width, DARK);
      y += 4;
      text(label, 12, 400, MUTED, { x: x + width / 2, max: width });
      end = Math.max(end, y);
    });
    y = end;
  }

  y += 12;
  rule(0, WIDTH, '#888', 1, [4, 3]);
  y += 8;
  const org = input.orgName ? `${input.orgName} · ` : '';
  text(`${org}${input.appName} · ${labels.returnNote}`, 12, 400, MUTED);
  y += 8;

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
  const jpeg = await new Promise<Blob | null>((resolve) =>
    page.toBlob(resolve, 'image/jpeg', 0.92),
  );
  if (!jpeg) throw new Error('No picture');
  return imageToPdf({
    jpeg: new Uint8Array(await jpeg.arrayBuffer()),
    widthPx: page.width,
    heightPx: page.height,
    widthMm: WIDTH_MM * A4_ZOOM,
    maxHeightMm: MAX_HEIGHT_MM,
    topMm: PAGE_MARGIN_MM,
  });
}
