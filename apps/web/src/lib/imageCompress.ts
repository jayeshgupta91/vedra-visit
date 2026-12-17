/**
 * @file lib/imageCompress.ts
 * @module web/lib
 *
 * Client-side photo compression: scales an image or video frame so its longest side is at most
 * 640 px and encodes it as JPEG (~60-90 KB), so a check-in photo uploads quickly on a weak gate
 * network. The API resizes again and strips EXIF (contracts/visits.ts); this just saves bandwidth.
 */

/** Longest side of the uploaded photo in pixels. */
export const PHOTO_MAX_SIDE = 640;

/**
 * Computes the scaled size that fits `maxSide`, never upscaling.
 *
 * @param width - Source width.
 * @param height - Source height.
 * @param maxSide - Longest allowed side.
 */
export function fitSize(width: number, height: number, maxSide = PHOTO_MAX_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Draws a video frame or image onto a canvas and encodes it as a JPEG blob.
 *
 * @param source - A playing `<video>`, an `<img>` or an `ImageBitmap`.
 * @param width - Natural width of the source.
 * @param height - Natural height of the source.
 * @param quality - JPEG quality 0..1 (default 0.82).
 * @returns The JPEG blob.
 */
export function compressToJpeg(
  source: CanvasImageSource,
  width: number,
  height: number,
  quality = 0.82,
): Promise<Blob> {
  const size = fitSize(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.reject(new Error('Canvas not supported'));
  ctx.drawImage(source, 0, 0, size.width, size.height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Could not encode the photo'))),
      'image/jpeg',
      quality,
    );
  });
}

/** Loads an image `File` (from the file-input fallback) and compresses it. */
export async function compressFile(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    return await compressToJpeg(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}
