/**
 * @file lib/download.spec.ts
 * @module web/lib
 *
 * Unit tests of the Content-Disposition file name parser.
 */
import { describe, expect, it } from 'vitest';
import { contentDispositionFilename } from './download';

describe('contentDispositionFilename', () => {
  it('reads a quoted file name', () => {
    expect(
      contentDispositionFilename('attachment; filename="audit-2026-12-01-to-2026-12-17.csv"', 'x'),
    ).toBe('audit-2026-12-01-to-2026-12-17.csv');
  });

  it('prefers the RFC 5987 form', () => {
    expect(
      contentDispositionFilename(
        `attachment; filename="fallback.csv"; filename*=UTF-8''audit%20log.xlsx`,
        'x',
      ),
    ).toBe('audit log.xlsx');
  });

  it('falls back when the header is missing or has no name, and never keeps a path', () => {
    expect(contentDispositionFilename(null, 'audit.csv')).toBe('audit.csv');
    expect(contentDispositionFilename('attachment', 'audit.csv')).toBe('audit.csv');
    expect(contentDispositionFilename('attachment; filename="../../evil.csv"', 'x')).toBe(
      '.._.._evil.csv',
    );
  });
});
