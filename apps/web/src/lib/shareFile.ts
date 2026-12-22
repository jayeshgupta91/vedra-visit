/**
 * @file lib/shareFile.ts
 * @module web/lib
 *
 * Hands a file to the device's share sheet (Web Share API level 2: WhatsApp, e-mail, Drive…) when
 * the browser can share files, else saves it as a download. Used for the host's invite-list PDF
 * (ADR-055). Android Chrome, iPhone/iPad Safari and Chrome/Edge on Windows and macOS can share
 * files; Firefox and desktop Linux cannot, so they download.
 *
 * `navigator.share` needs a fresh tap (user activation): call {@link shareOrSaveFile} directly in a
 * click handler, not after a network wait. That is why the invite dialog first makes the PDF and
 * then offers a separate "Share" button.
 */
import { saveBlob } from './download';

/** What happened to the file. */
export type ShareOutcome = 'shared' | 'saved' | 'cancelled';

/**
 * Whether this browser can put a file of this type in the share sheet.
 *
 * @param fileName - Name with extension.
 * @param type     - MIME type.
 * @returns true when `navigator.share` accepts such a file.
 */
export function canShareFile(fileName: string, type: string): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  if (typeof navigator.canShare !== 'function' || typeof File === 'undefined') return false;
  try {
    return navigator.canShare({ files: [new File([''], fileName, { type })] });
  } catch {
    return false;
  }
}

/**
 * Shares the file through the share sheet, or saves it when sharing is not possible.
 *
 * @param blob     - The file content.
 * @param fileName - File name shown to the receiver.
 * @param title    - Share title (some apps show it as the message).
 * @returns `shared`, `cancelled` (the user closed the sheet) or `saved` (downloaded instead).
 */
export async function shareOrSaveFile(
  blob: Blob,
  fileName: string,
  title: string,
): Promise<ShareOutcome> {
  const type = blob.type || 'application/octet-stream';
  if (canShareFile(fileName, type)) {
    const file = new File([blob], fileName, { type });
    try {
      await navigator.share({ files: [file], title });
      return 'shared';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
      // NotAllowedError (tap expired) or a share target failure: fall back to a download.
    }
  }
  saveBlob(blob, fileName);
  return 'saved';
}
