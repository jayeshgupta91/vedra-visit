/**
 * @file invite-day-pdf.ts
 * @module invites
 *
 * Builds the "visitors of the day" PDF a host shares (for example on WhatsApp with the head of
 * the company), ADR-055. Deliberately minimal (owner's choice): a title line, then one list of who
 * is coming and when (time, name, mobile, company), sorted by time. People taken off an invite
 * (and cancelled invites) are left out: they are not coming.
 *
 * Pure: it takes invites that `InvitesService` already loaded and masked (the full mobile is
 * present only for `visitor.mobile_view` holders, ADR-053) and returns the PDF bytes. No database,
 * no audit: the service audits `DATA_ACCESS.INVITE_LIST_EXPORTED`.
 *
 * Fonts: the PDF standard Helvetica (no font file to ship, small output). It covers Western
 * European characters only, so {@link pdfSafe} swaps typographic punctuation for plain ASCII and
 * any other character (e.g. Devanagari) for "?". Embedding a Unicode font is a later option.
 */
import PDFDocument from 'pdfkit';
import { type Invite, type TimeFormat, formatClockTime, isAllDayWindow } from '@entrygate/shared';

/** Everything the PDF shows. */
export interface InviteDayPdfInput {
  /** Brand colour (`branding.primaryColor`, #rrggbb) for the list header. */
  primaryColor: string;
  /** The day, YYYY-MM-DD (site-local, as the list was filtered). */
  date: string;
  /** The host who made it (the signed-in user's name), shown in the title. */
  hostName: string;
  /** Whether mobiles are full (`visitor.mobile_view`), stated in the footer note. */
  fullMobiles: boolean;
  /** `i18n.timeFormat` (ADR-063). */
  timeFormat: TimeFormat;
  /** The invites of the day, by `expectedFrom`. */
  invites: readonly Invite[];
}

/** One line of the list. */
export interface InviteDayRow {
  time: string;
  name: string;
  mobile: string;
  company: string;
}

const PAGE_MARGIN = 40;
const A4_WIDTH = 595.28;
const CONTENT_WIDTH = A4_WIDTH - 2 * PAGE_MARGIN;
/** Space kept free at the bottom of each page for the footer. */
const FOOTER_SPACE = 28;
const CELL_PAD = 4;
const FONT_SIZE = 10;
const TEXT_DARK = '#1f2937';
const TEXT_MUTED = '#6b7280';
const LINE = '#d1d5db';

/** List columns (widths add up to {@link CONTENT_WIDTH}). */
const COLUMNS: ReadonlyArray<{ key: keyof InviteDayRow; width: number }> = [
  { key: 'time', width: 115 },
  { key: 'name', width: 150 },
  { key: 'mobile', width: 90 },
  { key: 'company', width: CONTENT_WIDTH - 355 },
];

/** The list header row. */
const HEADER: InviteDayRow = { time: 'Time', name: 'Name', mobile: 'Mobile', company: 'Company' };

/**
 * Makes text printable with the standard PDF fonts (WinAnsi): typographic quotes, dashes and the
 * rupee sign become ASCII, control characters spaces, anything else outside Latin-1 "?".
 *
 * @param text - Any user text.
 * @returns Text Helvetica can draw.
 */
export function pdfSafe(text: string): string {
  return (
    text
      .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
      .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
      .replace(/[\u2013\u2014\u2212]/g, '-')
      .replace(/\u2026/g, '...')
      .replace(/\u20B9/g, 'Rs.')
      // Tabs, line breaks and other control characters would break the list rows.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/[^\u0020-\u007E\u00A0-\u00FF]/gu, '?')
  );
}

/** `Tue, 22 Dec 2026` for a YYYY-MM-DD day (calendar date, no zone shift). */
export function fmtDay(date: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));
}

/**
 * The window in the site's zone: `10:00 am-12:00 pm` (or `10:00-12:00`), with dates when it spans
 * several days.
 *
 * @param invite     - The invite.
 * @param timeFormat - `i18n.timeFormat`.
 * @returns Printable window text.
 */
export function fmtInviteWindow(
  invite: Pick<Invite, 'expectedFrom' | 'expectedTo' | 'site'>,
  timeFormat: TimeFormat,
): string {
  const timeZone = invite.site.timezone;
  const time = (at: Date) => formatClockTime(at, timeFormat, timeZone);
  const dayMonth = new Intl.DateTimeFormat('en-IN', { timeZone, day: '2-digit', month: 'short' });
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone });
  const from = new Date(invite.expectedFrom);
  const to = new Date(invite.expectedTo);
  if (isAllDayWindow(from, to, timeZone)) return 'Any time';
  if (ymd.format(from) === ymd.format(to)) return `${time(from)}-${time(to)}`;
  return `${dayMonth.format(from)} ${time(from)} - ${dayMonth.format(to)} ${time(to)}`;
}

/**
 * The list lines: every person still on an invite (not CANCELLED, invite not CANCELLED), in
 * invite time order, then by name (the order the service loads them in).
 *
 * @param invites    - The day's invites, by `expectedFrom`.
 * @param timeFormat - `i18n.timeFormat`.
 * @returns One row per person.
 */
export function inviteDayRows(invites: readonly Invite[], timeFormat: TimeFormat): InviteDayRow[] {
  return invites
    .filter((invite) => invite.status !== 'CANCELLED')
    .flatMap((invite) => {
      const time = fmtInviteWindow(invite, timeFormat);
      return invite.visitors
        .filter((p) => p.state !== 'CANCELLED')
        .map((p) => ({
          time,
          // An anonymised visit (retention) has no name left.
          name: p.name || '(removed)',
          // Full for visitor.mobile_view holders, masked otherwise: decided by the service (ADR-053).
          mobile: p.mobile ?? p.mobileMasked,
          company: p.company ?? '',
        }));
    });
}

/**
 * Renders the PDF.
 *
 * @param input - Title data and the (already masked) invites.
 * @returns The PDF file.
 */
export function buildInviteDayPdf(input: InviteDayPdfInput): Promise<Buffer> {
  const title = `Visitors - ${fmtDay(input.date)}${input.hostName ? ` (${input.hostName})` : ''}`;
  const doc = new PDFDocument({
    size: 'A4',
    margins: {
      top: PAGE_MARGIN,
      bottom: PAGE_MARGIN + FOOTER_SPACE,
      left: PAGE_MARGIN,
      right: PAGE_MARGIN,
    },
    // Footers ("Page x of y") are written once the page count is known.
    bufferPages: true,
    info: { Title: pdfSafe(title), Author: pdfSafe(input.hostName) },
  });
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const brand = /^#[0-9a-fA-F]{6}$/.test(input.primaryColor) ? input.primaryColor : '#1d4ed8';
  const left = PAGE_MARGIN;
  const bottom = () => doc.page.height - doc.page.margins.bottom;

  doc
    .fillColor(TEXT_DARK)
    .font('Helvetica-Bold')
    .fontSize(15)
    .text(pdfSafe(title), left, PAGE_MARGIN, { width: CONTENT_WIDTH });
  doc.moveDown(0.8);

  const rowHeight = (cells: InviteDayRow, bold: boolean): number => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(FONT_SIZE);
    return (
      Math.max(
        ...COLUMNS.map((c) =>
          doc.heightOfString(pdfSafe(cells[c.key]), { width: c.width - 2 * CELL_PAD }),
        ),
      ) +
      2 * CELL_PAD
    );
  };

  const drawRow = (cells: InviteDayRow, header: boolean): void => {
    const h = rowHeight(cells, header);
    const y = doc.y;
    if (header) doc.rect(left, y, CONTENT_WIDTH, h).fill(brand);
    let x = left;
    doc
      .font(header ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(FONT_SIZE)
      .fillColor(header ? '#ffffff' : TEXT_DARK);
    for (const c of COLUMNS) {
      doc.text(pdfSafe(cells[c.key]), x + CELL_PAD, y + CELL_PAD, {
        width: c.width - 2 * CELL_PAD,
      });
      x += c.width;
    }
    doc
      .moveTo(left, y + h)
      .lineTo(left + CONTENT_WIDTH, y + h)
      .lineWidth(0.5)
      .strokeColor(LINE)
      .stroke();
    doc.x = left;
    doc.y = y + h;
  };

  const rows = inviteDayRows(input.invites, input.timeFormat);
  if (rows.length === 0) {
    doc.fillColor(TEXT_MUTED).font('Helvetica').fontSize(11).text('No visitors on this day.');
  } else {
    drawRow(HEADER, true);
    for (const row of rows) {
      if (doc.y + rowHeight(row, false) > bottom()) {
        doc.addPage();
        drawRow(HEADER, true);
      }
      drawRow(row, false);
    }
  }

  const range = doc.bufferedPageRange();
  const notice = input.fullMobiles
    ? 'Contains personal data (full mobile numbers). Share only with people who need it.'
    : 'Contains personal data. Share only with people who need it.';
  for (let p = range.start; p < range.start + range.count; p++) {
    doc.switchToPage(p);
    // Writing inside the bottom margin would otherwise make pdfkit start a new page.
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - PAGE_MARGIN - 10;
    doc.fillColor(TEXT_MUTED).font('Helvetica').fontSize(7.5);
    doc.text(notice, left, y, { width: CONTENT_WIDTH - 80, lineBreak: false });
    doc.text(`Page ${p - range.start + 1} of ${range.count}`, left + CONTENT_WIDTH - 80, y, {
      width: 80,
      align: 'right',
      lineBreak: false,
    });
    doc.page.margins.bottom = savedBottom;
  }

  doc.end();
  return done;
}
