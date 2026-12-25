/**
 * @file lib/imagePdf.ts
 * @module web/lib
 *
 * Wraps one JPEG picture in a one-page PDF. Used for the shared visitor pass (ADR-064), which the
 * browser draws itself so that every script (Hindi names) prints correctly. A PDF can carry a JPEG
 * as it is, so this needs a few lines instead of a PDF library in the guard's download.
 */

/** PDF points per millimetre. */
const PT_PER_MM = 72 / 25.4;

/** The picture and the page it fills. */
export interface ImagePdfInput {
  /** Baseline RGB JPEG bytes (what `canvas.toBlob('image/jpeg')` makes). */
  jpeg: Uint8Array;
  /** Picture size in pixels. */
  widthPx: number;
  heightPx: number;
  /** Page width in millimetres; the height follows the picture's shape. */
  pageWidthMm: number;
}

/**
 * Builds the PDF.
 *
 * @param input - Picture and page width.
 * @returns The PDF file.
 */
export function imageToPdf({ jpeg, widthPx, heightPx, pageWidthMm }: ImagePdfInput): Blob {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const add = (chunk: string | Uint8Array) => {
    const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    parts.push(bytes);
    length += bytes.length;
  };
  /** Starts numbered object n (called in order 1, 2, …) and remembers where it is. */
  const object = (body: string) => {
    offsets.push(length);
    add(`${offsets.length} 0 obj\n${body}`);
  };

  const w = (pageWidthMm * PT_PER_MM).toFixed(2);
  const h = ((pageWidthMm * PT_PER_MM * heightPx) / widthPx).toFixed(2);
  const draw = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;

  add('%PDF-1.4\n');
  object('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  object(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] ` +
      '/Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>\nendobj\n',
  );
  object(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream\nendobj\n`);
  object(
    `<< /Type /XObject /Subtype /Image /Width ${widthPx} /Height ${heightPx} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
  );
  add(jpeg);
  add('\nendstream\nendobj\n');

  const xref = length;
  // Each cross-reference line must be exactly 20 bytes, hence the space before the line break.
  const rows = offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  add(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${rows}`);
  add(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}
