/**
 * @file image.spec.ts
 * @module files
 *
 * Unit tests of photo normalisation: resize, JPEG output, refusal of non-images.
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { NotAnImageError, normalisePhoto } from './image.js';

describe('normalisePhoto', () => {
  it('resizes a large PNG to a ≤ 640 px JPEG', async () => {
    const png = await sharp({
      create: { width: 1600, height: 1200, channels: 3, background: { r: 200, g: 50, b: 50 } },
    })
      .png()
      .toBuffer();
    const out = await normalisePhoto(png);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(640);
    expect(meta.height).toBe(480);
    expect(meta.exif).toBeUndefined();
  });

  it('refuses bytes that are not an image', async () => {
    await expect(normalisePhoto(Buffer.from('%PDF-1.7 not an image'))).rejects.toBeInstanceOf(
      NotAnImageError,
    );
  });
});
