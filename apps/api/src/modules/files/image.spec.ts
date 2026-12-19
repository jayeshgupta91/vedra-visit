/**
 * @file image.spec.ts
 * @module files
 *
 * Unit tests of photo normalisation: resize, JPEG output, refusal of non-images and of
 * decompression bombs (SECURITY_PLAN A2).
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { NotAnImageError, PHOTO_MAX_INPUT_PIXELS, normalisePhoto } from './image.js';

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

  it('refuses a decompression bomb from its header, before decoding (A2)', async () => {
    // 7000 x 4000 = 28 MP of one colour: a ~90 KB PNG that decodes to ~84 MB of RGB.
    const bomb = await sharp({
      create: { width: 7000, height: 4000, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(7000 * 4000).toBeGreaterThan(PHOTO_MAX_INPUT_PIXELS);
    const started = Date.now();
    const err: unknown = await normalisePhoto(bomb).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotAnImageError);
    expect((err as NotAnImageError).reason).toBe('TOO_MANY_PIXELS');
    // Refused from the header: no decode, so it is fast.
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('still accepts a full-resolution 12 MP camera photo', async () => {
    const photo = await sharp({
      create: { width: 4000, height: 3000, channels: 3, background: { r: 90, g: 90, b: 90 } },
    })
      .jpeg()
      .toBuffer();
    const meta = await sharp(await normalisePhoto(photo)).metadata();
    expect(meta.width).toBe(640);
  });
});
