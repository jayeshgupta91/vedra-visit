/**
 * @file lib/imagePdf.ts
 * @module web/lib
 *
 * Puts JPEG pictures on one A4 page as a PDF. Used for the shared visitor pass (ADR-064), which the
 * browser draws itself so that every script (Hindi names) prints correctly. A PDF can carry a JPEG
 * as it is, so this needs a few lines instead of a PDF library in the guard's download.
 */

/** PDF points per millimetre. */
const PT_PER_MM = 72 / 25.4;

/** A4 paper in millimetres. */
const A4 = { width: 210, height: 297 };

/** The picture and its place on the page. */
export interface ImagePdfInput {
  /** Baseline RGB JPEG bytes (what `canvas.toBlob('image/jpeg')` makes). */
  jpeg: Uint8Array;
  /** Picture size in pixels. */
  widthPx: number;
  heightPx: number;
  /** Printed width of the picture in millimetres; the height follows its shape. */
  widthMm: number;
  /** A taller picture is made smaller to fit this height. */
  maxHeightMm: number;
  /** Space above the picture, which is centred from left to right. */
  topMm: number;
}

/**
 * Builds the PDF.
 *
 * @param pictures - Each picture with its printed size and position.
 * @returns The PDF file.
 */
export function imageToPdf(...pictures: ImagePdfInput[]): Blob {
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

  const pt = (mm: number) => (mm * PT_PER_MM).toFixed(2);
  const draw = pictures
    .map(({ widthPx, heightPx, widthMm, maxHeightMm, topMm }, i) => {
      const width = Math.min(widthMm, (maxHeightMm * widthPx) / heightPx);
      const height = (width * heightPx) / widthPx;
      // PDF positions are measured from the bottom left corner of the page.
      const left = pt((A4.width - width) / 2);
      const bottom = pt(A4.height - topMm - height);
      return `q ${pt(width)} 0 0 ${pt(height)} ${left} ${bottom} cm /Im${i} Do Q`;
    })
    .join('\n');
  // Objects 1-4 are the catalog, page list, page and drawing; the pictures follow.
  const names = pictures.map((_, i) => `/Im${i} ${i + 5} 0 R`).join(' ');

  add('%PDF-1.4\n');
  object('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  object(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pt(A4.width)} ${pt(A4.height)}] ` +
      `/Resources << /XObject << ${names} >> >> /Contents 4 0 R >>\nendobj\n`,
  );
  object(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream\nendobj\n`);
  for (const { jpeg, widthPx, heightPx } of pictures) {
    object(
      `<< /Type /XObject /Subtype /Image /Width ${widthPx} /Height ${heightPx} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
    );
    add(jpeg);
    add('\nendstream\nendobj\n');
  }

  const xref = length;
  // Each cross-reference line must be exactly 20 bytes, hence the space before the line break.
  const rows = offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  add(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${rows}`);
  add(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts as BlobPart[], { type: 'application/pdf' });
}
