/**
 * @file lib/shareFile.spec.ts
 * @module web/lib
 *
 * Unit tests of the share-or-save helper (ADR-055): share sheet when files can be shared,
 * "cancelled" when the user closes it, and a download when sharing is missing or refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canShareFile, shareOrSaveFile } from './shareFile';

const saved: string[] = [];
const pdf = () => new Blob(['%PDF-1.4'], { type: 'application/pdf' });

beforeEach(() => {
  saved.length = 0;
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    saved.push(this.download);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('shareOrSaveFile', () => {
  it('shares when the browser can share files', async () => {
    const share = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
    expect(canShareFile('a.pdf', 'application/pdf')).toBe(true);
    expect(await shareOrSaveFile(pdf(), 'a.pdf', 'Invites')).toBe('shared');
    expect(share).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([]);
  });

  it('reports a closed share sheet as cancelled, without a download', async () => {
    const share = vi.fn(() => Promise.reject(new DOMException('closed', 'AbortError')));
    vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
    expect(await shareOrSaveFile(pdf(), 'a.pdf', 'Invites')).toBe('cancelled');
    expect(saved).toEqual([]);
  });

  it('downloads when sharing is refused or not available', async () => {
    const share = vi.fn(() => Promise.reject(new DOMException('no tap', 'NotAllowedError')));
    vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
    expect(await shareOrSaveFile(pdf(), 'a.pdf', 'Invites')).toBe('saved');
    vi.stubGlobal('navigator', { ...navigator, share: undefined, canShare: undefined });
    expect(canShareFile('a.pdf', 'application/pdf')).toBe(false);
    expect(await shareOrSaveFile(pdf(), 'b.pdf', 'Invites')).toBe('saved');
    expect(saved).toEqual(['a.pdf', 'b.pdf']);
  });
});
