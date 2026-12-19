/**
 * @file image.ts
 * @module files
 *
 * Normalises an uploaded visitor photo with sharp (CONVENTIONS §9 "uploads: size limit + MIME
 * sniffing", SYSTEM_DESIGN §12 storage budget):
 *   - only JPEG, PNG and WebP are accepted (SECURITY_PLAN A8, ADR-047), recognised by their
 *     magic bytes before sharp sees them, so the client's Content-Type and file name are never
 *     trusted and the HEIF/AVIF/TIFF/GIF decoders (libheif, libtiff: a history of CVEs) are never
 *     reached. sharp's own format detection must agree with the magic bytes. The in-app camera
 *     sends JPEG; an iPhone HEIC picked from the gallery is refused with UNSUPPORTED_FORMAT;
 *   - auto-rotated by its EXIF orientation, then resized to fit 640×640 and re-encoded as JPEG
 *     quality 70 (~30–60 KB), which also drops all metadata (EXIF GPS, camera serial…).
 *
 * Decompression-bomb guard (SECURITY_PLAN A2): a 5 MB PNG can declare 100+ megapixels and decode
 * to more than 1 GB of RAM, which would crash the API and squeeze the other apps on the shared
 * server. The header's dimensions are checked against {@link PHOTO_MAX_INPUT_PIXELS} BEFORE any
 * pixel is decoded, and sharp's own `limitInputPixels` enforces the same cap during decoding.
 * sharp's operation cache is off and libvips uses one thread per image, so idle memory stays low
 * (the number of images processed at once is limited by FilesService).
 */
import sharp, { type Sharp } from 'sharp';

// Process-wide sharp settings, applied once when this module is first imported (the only place
// the API uses sharp). The cache would keep decoded images around after a request; one libvips
// thread per image keeps CPU for the other work on the 2 vCPU server.
sharp.cache(false);
sharp.concurrency(1);

/** Formats accepted as input (A8): what the in-app camera and browsers produce. */
export type PhotoFormat = 'jpeg' | 'png' | 'webp';

/** The 8-byte PNG signature. */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Recognises an accepted photo format by its magic bytes (never by the client's MIME type).
 *
 * @param bytes - Raw upload.
 * @returns The format, or null when the bytes do not start like a JPEG, PNG or WebP file.
 */
export function sniffPhotoFormat(bytes: Buffer): PhotoFormat | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  // RIFF container (bytes 0-3), "WEBP" form type (bytes 8-11).
  if (
    bytes.length >= 12 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/**
 * True when the bytes look like an image format we deliberately refuse (HEIC/HEIF/AVIF, GIF,
 * TIFF, BMP), so the refusal can say "unsupported format" instead of "not an image".
 */
function looksLikeOtherImage(bytes: Buffer): boolean {
  const head = bytes.toString('latin1', 0, 12);
  return (
    head.slice(4, 8) === 'ftyp' || // ISO-BMFF: HEIC, HEIF, AVIF
    head.startsWith('GIF8') ||
    head.startsWith('II*\0') ||
    head.startsWith('MM\0*') ||
    head.startsWith('BM')
  );
}
/** Longest side of the stored image. */
export const PHOTO_MAX_PX = 640;
/** JPEG quality of the stored image. */
export const PHOTO_QUALITY = 70;
/**
 * Largest accepted input in pixels (width × height). 24 MP covers every current phone and
 * tablet camera at full resolution (a 48 MP sensor saves 12 MP by default) and caps the decoded
 * size at roughly 100 MB (24 M × 4 bytes).
 */
export const PHOTO_MAX_INPUT_PIXELS = 24_000_000;

/** Why an upload was refused (recorded in the SECURITY.UPLOAD_BLOCKED audit row). */
export type ImageRejectReason = 'NOT_AN_IMAGE' | 'UNSUPPORTED_FORMAT' | 'TOO_MANY_PIXELS';

/** Thrown when the upload is not an image sharp can (or may) decode. */
export class NotAnImageError extends Error {
  /** @param reason - Why the upload was refused. */
  constructor(readonly reason: ImageRejectReason = 'NOT_AN_IMAGE') {
    super('Upload is not a supported image');
    this.name = 'NotAnImageError';
  }
}

/**
 * Decodes, orients, resizes and re-encodes an image.
 *
 * @param input - Raw upload bytes.
 * @returns JPEG bytes without metadata.
 * @throws NotAnImageError when the bytes are not a JPEG, PNG or WebP image
 *         (`UNSUPPORTED_FORMAT` for other image formats such as HEIC) or exceed
 *         {@link PHOTO_MAX_INPUT_PIXELS}.
 */
export async function normalisePhoto(input: Buffer): Promise<Buffer> {
  const sniffed = sniffPhotoFormat(input);
  if (!sniffed) {
    throw new NotAnImageError(looksLikeOtherImage(input) ? 'UNSUPPORTED_FORMAT' : 'NOT_AN_IMAGE');
  }
  let meta: Awaited<ReturnType<Sharp['metadata']>>;
  try {
    // Reads the header only: no pixels are decoded here.
    meta = await sharp(input).metadata();
  } catch {
    throw new NotAnImageError();
  }
  // Defence in depth: libvips must read the same format the magic bytes announced.
  if (meta.format !== sniffed) throw new NotAnImageError('UNSUPPORTED_FORMAT');
  // Checked here as well as by limitInputPixels below, because the header is all we need to
  // refuse a bomb, and refusing before the decoder starts costs no memory at all.
  const pixels = (meta.width ?? 0) * (meta.height ?? 0);
  if (pixels <= 0 || pixels > PHOTO_MAX_INPUT_PIXELS) throw new NotAnImageError('TOO_MANY_PIXELS');
  try {
    return await sharp(input, { failOn: 'error', limitInputPixels: PHOTO_MAX_INPUT_PIXELS })
      .rotate()
      .resize(PHOTO_MAX_PX, PHOTO_MAX_PX, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: PHOTO_QUALITY, mozjpeg: true })
      .toBuffer();
  } catch {
    throw new NotAnImageError();
  }
}
