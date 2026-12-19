/**
 * @file auth/lastArea.ts
 * @module web/auth
 *
 * Remembers which area (admin, host, gate, auditor) a user was last in, so reopening the app
 * (the PWA starts at `/`) brings them back there instead of always to their default area. Kept in
 * `localStorage` under `eg.area.v1.<userId>`: the user id is an opaque UUID and the value is an
 * area name, so no personal data is stored (CONVENTIONS §7). Keyed per user so people sharing a
 * device each get their own screen. `<RememberArea>` (auth/RememberArea.tsx) is mounted by every
 * area route (app/routes.tsx); `homePathFor` (auth/roles.ts) reads the value back, and ignores it
 * when the user may no longer open that area.
 */
import type { RoleArea } from './roles';

const AREAS: readonly RoleArea[] = ['guard', 'host', 'admin', 'auditor'];
const keyOf = (userId: string) => `eg.area.v1.${userId}`;

/**
 * The area this user was last in on this device, if any.
 *
 * @param userId - Id of the logged-in user.
 * @returns The area, or `null` when none is stored or storage is unavailable.
 */
export function lastAreaOf(userId: string): RoleArea | null {
  try {
    const v = localStorage.getItem(keyOf(userId));
    return AREAS.find((a) => a === v) ?? null;
  } catch {
    return null;
  }
}

/**
 * Records the area the user is in now.
 *
 * @param userId - Id of the logged-in user.
 * @param area - The area being shown.
 */
export function rememberArea(userId: string, area: RoleArea): void {
  try {
    localStorage.setItem(keyOf(userId), area);
  } catch {
    // Storage unavailable (private mode): the default area is used next time.
  }
}
