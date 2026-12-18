/**
 * @file lib/initials.ts
 * @module web/lib
 *
 * The initials shown in the avatar of the account menus (the antd `AccountMenu` of the admin and
 * host headers, the light `LightAccountMenu` of the guard header). Kept in its own tiny module so
 * the guard route can use it without importing antd's Dropdown/Avatar (CONVENTIONS §7).
 */

/** Up to two initials of a name ("Demo Director" gives "DD"). */
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = [parts[0], parts.length > 1 ? parts[parts.length - 1] : undefined]
    .map((p) => (p ? Array.from(p)[0] : ''))
    .join('');
  return (letters || '?').toUpperCase();
}
