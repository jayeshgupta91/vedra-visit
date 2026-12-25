/**
 * @file lib/imagePdf.spec.ts
 * @module web/lib
 *
 * The one-picture PDF: the JPEG is inside unchanged, the page is A4 with the picture centred at the top and the
 * cross-reference table points at the real objects (strict readers refuse the file otherwise).
 */
import { describe, expect, it } from 'vitest';
import { imageToPdf } from './imagePdf';

/** Reads a blob as one character per byte, so string positions equal byte offsets. */
async function binaryText(blob: Blob): Promise<string> {
  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(new Error('Blob could not be read'));
    reader.readAsArrayBuffer(blob);
  });
  return Array.from(new Uint8Array(buffer), (b) => String.fromCharCode(b)).join('');
}

describe('imageToPdf', () => {
  it('writes a valid one-page file around the JPEG', async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0x00, 0x80, 0xfe, 0xff, 0xd9]);
    const pdf = imageToPdf({
      jpeg,
      widthPx: 100,
      heightPx: 200,
      widthMm: 50.8,
      maxHeightMm: 50.8,
      topMm: 0,
    });
    expect(pdf.type).toBe('application/pdf');
    const text = await binaryText(pdf);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/MediaBox [0 0 595.28 841.89]');
    // Too tall at 50.8 mm wide, so it is 25.4 x 50.8 mm: centred, against the top edge.
    expect(text).toContain('q 72.00 0 0 144.00 261.64 697.89 cm');
    expect(text).toContain(String.fromCharCode(...jpeg));

    const xref = Number(/startxref\n(\d+)/.exec(text)?.[1]);
    expect(text.slice(xref, xref + 4)).toBe('xref');
    const offsets = [...text.slice(xref).matchAll(/(\d{10}) 00000 n /g)].map((m) => Number(m[1]));
    expect(offsets).toHaveLength(5);
    offsets.forEach((o, i) => expect(text.slice(o, o + 7)).toBe(`${i + 1} 0 obj`));
  });
});
