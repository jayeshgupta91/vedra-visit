/**
 * @file image.ts
 * @module files
 *
 * Normalises an uploaded visitor photo with sharp (CONVENTIONS §9 "uploads: size limit + MIME
 * sniffing", SYSTEM_DESIGN §12 storage budget):
 *   - the bytes are decoded by sharp, so the client's Content-Type is never trusted: anything
 *     that is not a real raster image is refused;
 *   - auto-rotated by its EXIF orientation, then resized to fit 640×640 and re-encoded as JPEG
 *     quality 70 (~30–60 KB), which also drops all metadata (EXIF GPS, camera serial…).
 */
import sharp from 'sharp';

/** Formats accepted as input (what phone/tablet cameras and browsers produce). */
const ACCEPTED_FORMATS = new Set(['jpeg', 'png', 'webp', 'heif', 'avif', 'gif', 'tiff']);
/** Longest side of the stored image. */
export const PHOTO_MAX_PX = 640;
/** JPEG quality of the stored image. */
export const PHOTO_QUALITY = 70;

/** Thrown when the upload is not an image sharp can decode. */
export class NotAnImageError extends Error {
  constructor() {
    super('Upload is not a supported image');
    this.name = 'NotAnImageError';
  }
}

/**
 * Decodes, orients, resizes and re-encodes an image.
 *
 * @param input - Raw upload bytes.
 * @returns JPEG bytes without metadata.
 * @throws NotAnImageError when the bytes are not a supported image.
 */
export async function normalisePhoto(input: Buffer): Promise<Buffer> {
  let format: string | undefined;
  try {
    format = (await sharp(input).metadata()).format;
  } catch {
    throw new NotAnImageError();
  }
  if (!format || !ACCEPTED_FORMATS.has(format)) throw new NotAnImageError();
  try {
    return await sharp(input, { failOn: 'error' })
      .rotate()
      .resize(PHOTO_MAX_PX, PHOTO_MAX_PX, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: PHOTO_QUALITY, mozjpeg: true })
      .toBuffer();
  } catch {
    throw new NotAnImageError();
  }
}
