/**
 * @file config/badge-number.ts
 * @module shared/config
 *
 * Badge number patterns (registry key `badge.numberFormat`, SYSTEM_DESIGN §5.4 "Numbering").
 * A pattern such as `{SITE}-{YYMMDD}-{SEQ:4}` is filled with the site code, the site-local date
 * and the per-site daily counter (`counters`, max 9999 per day). Shared so the Config Studio can
 * preview a pattern exactly as the API will print it.
 *
 * Uniqueness: badge numbers are UNIQUE per tenant and the counter restarts every day per site,
 * so a valid pattern must contain the site code, a full day (year, month, day) and the sequence.
 */

/** Tokens a pattern may contain. */
export const BADGE_NUMBER_TOKENS = ['SITE', 'YYYY', 'YY', 'MM', 'DD', 'YYMMDD', 'SEQ'] as const;

/** The default pattern: today's fixed format, e.g. `HQ-261218-0007`. */
export const DEFAULT_BADGE_NUMBER_FORMAT = '{SITE}-{YYMMDD}-{SEQ:4}';

const TOKEN_RE = /\{([A-Z]+)(?::(\d))?\}/g;

/**
 * Checks a badge number pattern.
 *
 * @param pattern - e.g. `{SITE}/{YYYY}{MM}{DD}/{SEQ:5}`.
 * @returns A message describing the first problem, or null when the pattern is valid.
 */
export function badgeNumberFormatProblem(pattern: string): string | null {
  if (pattern.length < 6 || pattern.length > 60) return 'Use 6 to 60 characters';
  const literal = pattern.replace(TOKEN_RE, '');
  if (/[{}]/.test(literal)) return 'Unknown or malformed {TOKEN}';
  if (!/^[A-Za-z0-9/_.-]*$/.test(literal)) return 'Only letters, digits and - / _ . between tokens';
  const tokens = [...pattern.matchAll(TOKEN_RE)].map((m) => ({ name: m[1], width: m[2] }));
  for (const t of tokens) {
    if (!(BADGE_NUMBER_TOKENS as readonly string[]).includes(t.name ?? '')) {
      return `Unknown token {${t.name}}`;
    }
    if (t.width !== undefined && t.name !== 'SEQ') return `Only {SEQ} takes a width`;
  }
  const names = new Set(tokens.map((t) => t.name));
  const seq = tokens.filter((t) => t.name === 'SEQ');
  if (seq.length !== 1) return 'Include {SEQ} (or {SEQ:n}) exactly once';
  const width = Number(seq[0]?.width ?? 4);
  if (width < 4 || width > 6) return '{SEQ:n} needs a width of 4 to 6 (up to 9999 badges a day)';
  if (!names.has('SITE')) return 'Include {SITE}: the counter restarts per site';
  const hasDay =
    names.has('YYMMDD') || ((names.has('YYYY') || names.has('YY')) && names.has('MM') && names.has('DD'));
  if (!hasDay) return 'Include the full date ({YYMMDD} or year, {MM} and {DD}): the counter restarts daily';
  return null;
}

/**
 * Fills a badge number pattern.
 *
 * @param pattern  - A valid pattern (see {@link badgeNumberFormatProblem}).
 * @param siteCode - Site code, e.g. `HQ`.
 * @param day      - Site-local date `YYYY-MM-DD`.
 * @param seq      - Daily counter value (1…9999).
 * @returns The badge number, e.g. `HQ-261218-0007`.
 */
export function formatBadgeNumber(
  pattern: string,
  siteCode: string,
  day: string,
  seq: number,
): string {
  const [yyyy = '', mm = '', dd = ''] = day.split('-');
  return pattern.replace(TOKEN_RE, (_all, name: string, width?: string) => {
    switch (name) {
      case 'SITE':
        return siteCode;
      case 'YYYY':
        return yyyy;
      case 'YY':
        return yyyy.slice(2);
      case 'MM':
        return mm;
      case 'DD':
        return dd;
      case 'YYMMDD':
        return `${yyyy.slice(2)}${mm}${dd}`;
      case 'SEQ':
        return String(seq).padStart(Number(width ?? 4), '0');
      default:
        return '';
    }
  });
}
