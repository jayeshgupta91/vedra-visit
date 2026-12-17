/**
 * @file lib/download.ts
 * @module web/lib
 *
 * Helpers to hand a downloaded file to the browser: `contentDispositionFilename` reads the file name
 * the server chose from a `Content-Disposition` header, and `saveBlob` triggers the "save file"
 * action for a blob fetched with the Bearer token (a plain link could not send the token).
 */

/**
 * Extracts the file name from a `Content-Disposition` header value.
 *
 * Understands `filename*=UTF-8''...` (RFC 5987) and `filename="..."`. Path separators are
 * stripped so a server-chosen name can never point outside the downloads folder.
 *
 * @param header - The header value, or null when absent.
 * @param fallback - Name to use when the header is missing or has no file name.
 * @returns A safe file name.
 */
export function contentDispositionFilename(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const encoded = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)?.[1];
  let name: string | undefined;
  if (encoded) {
    try {
      name = decodeURIComponent(encoded.trim());
    } catch {
      name = undefined;
    }
  }
  name ??=
    /filename\s*=\s*"([^"]+)"/.exec(header)?.[1] ??
    /filename\s*=\s*([^;]+)/.exec(header)?.[1]?.trim();
  const safe = name?.replace(/[\\/]/g, '_').trim();
  return safe ? safe : fallback;
}

/**
 * Saves a blob as a file through a temporary link.
 *
 * @param blob - The file content.
 * @param filename - Name offered in the save dialog.
 */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
