/**
 * @file photo-grants.service.ts
 * @module files
 *
 * Short-lived permission to open one photo, given by the visitor lookup. Photos are limited to
 * the sites a user works at (files.service.ts), but visitors belong to the whole organisation: a
 * guard who types the number of somebody who only visited another site must still see the face
 * that goes with the auto-filled name. So the lookup notes "this user was just shown this photo"
 * here, and FilesService accepts that for {@link PHOTO_GRANT_MS}.
 *
 * In memory on purpose: one API process (SYSTEM_DESIGN §12), bounded, and losing it on a restart
 * only means looking the visitor up again.
 */
import { Injectable } from '@nestjs/common';

/** How long a looked-up photo stays open to the guard: longer than any check-in takes. */
export const PHOTO_GRANT_MS = 30 * 60_000;
/** Most grants kept at once (about 100 bytes each); the oldest go first. */
export const PHOTO_GRANT_MAX = 5_000;

/** Which user may open which photo until when. */
@Injectable()
export class PhotoGrants {
  /** `userId|fileId` → expiry (ms). Insertion order = age: a renewed grant is re-inserted. */
  private readonly until = new Map<string, number>();

  /** @returns Grants kept now (for tests). */
  get size(): number {
    return this.until.size;
  }

  /**
   * Lets a user open a photo for {@link PHOTO_GRANT_MS}.
   *
   * @param userId - The user who was just shown the visitor.
   * @param fileId - The visitor's photo.
   * @param nowMs  - Current time in ms.
   */
  allow(userId: string, fileId: string, nowMs = Date.now()): void {
    const key = `${userId}|${fileId}`;
    this.until.delete(key);
    this.until.set(key, nowMs + PHOTO_GRANT_MS);
    // All grants live equally long, so the oldest entries are also the first to expire.
    for (const [k, expires] of this.until) {
      if (expires > nowMs && this.until.size <= PHOTO_GRANT_MAX) break;
      this.until.delete(k);
    }
  }

  /**
   * @param userId - The user asking for the photo.
   * @param fileId - The photo.
   * @param nowMs  - Current time in ms.
   * @returns Whether a grant is still valid.
   */
  isAllowed(userId: string, fileId: string, nowMs = Date.now()): boolean {
    return (this.until.get(`${userId}|${fileId}`) ?? 0) > nowMs;
  }
}
