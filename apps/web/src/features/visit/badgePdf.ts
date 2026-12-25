/**
 * @file features/visit/badgePdf.ts
 * @module web/features/visit
 *
 * Draws the visitor pass on a canvas and returns it as a one-page PDF to share (ADR-064). It shows
 * the same details as the printed pass (BadgeCard.tsx): keep the two in step. Drawn in the browser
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

/** Layout width, the same as the pass on screen. */
const WIDTH = 380;
/** Canvas pixels per layout pixel: about 275 dpi on the A6-wide page. */
const SCALE = 3;
/** Drawing height; the page is cut to what was used. */
const MAX_HEIGHT = 1400;
const PAD = 16;
const PAGE_WIDTH_MM = 105;
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans Devanagari', sans-serif";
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

  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * SCALE;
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
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    for (const line of wrap(ctx, value, max)) {
      ctx.fillText(line, x, y);
      y += size * 1.3;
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
  ctx.font = `800 28px ${FONT}`;
  const bandHeight = wrap(ctx, type, WIDTH - 2 * PAD).length * 28 * 1.3 + 22;
  ctx.fillStyle = visit.visitorType.color;
  ctx.fillRect(0, 0, WIDTH, bandHeight);
  y = 12;
  text(type, 28, 800, '#fff');
  y = bandHeight + 1.5;
  rule(0, WIDTH, DARK, 3);
  y += 9;

  if (logo) {
    ctx.font = `600 12px ${FONT}`;
    const left = (WIDTH - ctx.measureText(input.appName).width - 24) / 2;
    ctx.drawImage(logo, left, y, 18, 18);
    y += 2;
    text(input.appName, 12, 600, MUTED, { x: left + 24, align: 'left' });
    y += 6;
  }

  // Photo, cropped to a square from the middle.
  const size = 176;
  const px = (WIDTH - size) / 2;
  if (photo) {
    const side = Math.min(photo.naturalWidth, photo.naturalHeight);
    const sx = (photo.naturalWidth - side) / 2;
    const sy = (photo.naturalHeight - side) / 2;
    ctx.drawImage(photo, sx, sy, side, side, px, y, size, size);
  } else {
    ctx.fillStyle = '#bbb';
    ctx.fillRect(px, y, size, size);
    const top = y;
    y += size / 2 - 32;
    text(initials(visit.visitor.fullName), 56, 700, '#fff', { max: size });
    y = top;
  }
  ctx.strokeStyle = DARK;
  ctx.lineWidth = 2;
  ctx.strokeRect(px, y, size, size);
  y += size + 10;

  text(visit.visitor.fullName, 26, 800, DARK);
  text(visit.visitor.mobileMasked, 14, 400, MUTED);
  y += 6;
  rule(PAD, WIDTH - PAD, '#bbb');
  y += 7;
  text(labels.host.toUpperCase(), 12, 400, MUTED);
  text(visit.host.name, 18, 700, DARK);
  if (visit.host.department) text(visit.host.department, 14, 400, MUTED);
  y += 12;

  // Facts on the left, QR code on the right.
  const top = y;
  const qrSize = 140;
  const factsWidth = WIDTH - 2 * PAD - qrSize - 12;
  const fact = (label: string, value: string) => {
    text(label.toUpperCase(), 12, 400, MUTED, { x: PAD, max: factsWidth, align: 'left' });
    text(value, 16, 700, DARK, { x: PAD, max: factsWidth, align: 'left' });
    y += 5;
  };
  fact(labels.date, formatDate(visit.checkInAt));
  fact(labels.inTime, formatTime(visit.checkInAt));
  fact(labels.validUntil, formatDateTime(visit.expectedOutAt));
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
  pageCtx.drawImage(canvas, 0, 0);
  const jpeg = await new Promise<Blob | null>((resolve) =>
    page.toBlob(resolve, 'image/jpeg', 0.92),
  );
  if (!jpeg) throw new Error('No picture');
  return imageToPdf({
    jpeg: new Uint8Array(await jpeg.arrayBuffer()),
    widthPx: page.width,
    heightPx: page.height,
    pageWidthMm: PAGE_WIDTH_MM,
  });
}
