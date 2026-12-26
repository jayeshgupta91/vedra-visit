/**
 * @file photo-grants.spec.ts
 * @module files
 *
 * Unit tests of the short-lived photo grants of the visitor lookup: per user and photo, expiry,
 * renewal and the size limit.
 */
import { describe, expect, it } from 'vitest';
import { PHOTO_GRANT_MAX, PHOTO_GRANT_MS, PhotoGrants } from './photo-grants.service.js';

describe('PhotoGrants', () => {
  it('is for one user and one photo, for 30 minutes', () => {
    const grants = new PhotoGrants();
    grants.allow('guard', 'photo', 0);
    expect(grants.isAllowed('guard', 'photo', PHOTO_GRANT_MS - 1)).toBe(true);
    expect(grants.isAllowed('guard', 'photo', PHOTO_GRANT_MS)).toBe(false);
    expect(grants.isAllowed('other', 'photo', 0)).toBe(false);
    expect(grants.isAllowed('guard', 'other', 0)).toBe(false);
  });

  it('is renewed by a second lookup', () => {
    const grants = new PhotoGrants();
    grants.allow('guard', 'photo', 0);
    grants.allow('guard', 'photo', 1000);
    expect(grants.size).toBe(1);
    expect(grants.isAllowed('guard', 'photo', PHOTO_GRANT_MS + 500)).toBe(true);
  });

  it('forgets expired grants and stays within its limit, oldest first', () => {
    const grants = new PhotoGrants();
    grants.allow('guard', 'old', 0);
    grants.allow('guard', 'new', PHOTO_GRANT_MS + 1);
    expect(grants.size).toBe(1);
    for (let i = 0; i < PHOTO_GRANT_MAX + 10; i += 1) grants.allow('g', `p${i}`, PHOTO_GRANT_MS + 2);
    expect(grants.size).toBe(PHOTO_GRANT_MAX);
    expect(grants.isAllowed('g', 'p0', PHOTO_GRANT_MS + 3)).toBe(false);
    expect(grants.isAllowed('g', `p${PHOTO_GRANT_MAX + 9}`, PHOTO_GRANT_MS + 3)).toBe(true);
  });
});
