/**
 * @file api/mock/mockWatchlistStore.ts
 * @module web/api/mock
 *
 * DEV ONLY. The mock watchlist: ONE source of truth for both the supervisor's Watchlist screen
 * (`mockSecurity.ts`) and the mock gate check (`mockVisits.ts`: visitor lookup and check-in), so an
 * entry added or deactivated on the screen immediately changes what the guard sees. State lives in
 * localStorage (`eg.mock.watchlist`, demo data only; ID numbers are kept masked only, as the real
 * API does) so a supervisor window and a guard window share it. The two seed entries are the
 * documented mock test numbers: 9000000001 (ALERT) and 9000000002 (BLOCK).
 */
import type { WatchlistActionType, WatchlistEntry } from '@entrygate/shared';

const KEY = 'eg.mock.watchlist';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SUPERVISOR = { id: uuid(102), name: 'Sanjay Security' };
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

/** The mock stores the full mobile in the entry (the contract returns it to the supervisor). */
export type MockWatchlistEntry = WatchlistEntry;

function seed(): MockWatchlistEntry[] {
  return [
    {
      id: uuid(1100),
      name: 'Suresh Kumar',
      mobile: '9000000001',
      idNumberMasked: null,
      action: 'ALERT',
      reason:
        'Argued with reception staff in March. Warn the guard; admit only with the host present.',
      isActive: true,
      createdBy: SUPERVISOR,
      createdAt: daysAgo(40),
      updatedAt: daysAgo(40),
    },
    {
      id: uuid(1101),
      name: 'Ravi Malhotra',
      mobile: '9000000002',
      idNumberMasked: 'XXXXXXXX4321',
      action: 'BLOCK',
      reason: 'Banned after a security incident. Do not admit; call the security supervisor.',
      isActive: true,
      createdBy: SUPERVISOR,
      createdAt: daysAgo(12),
      updatedAt: daysAgo(12),
    },
  ];
}

/** Reads the watchlist (seeds it on first use). */
export function loadWatchlist(): MockWatchlistEntry[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as MockWatchlistEntry[];
  } catch {
    // fall through to the seed
  }
  const entries = seed();
  saveWatchlist(entries);
  return entries;
}

/** Saves the watchlist. */
export function saveWatchlist(entries: readonly MockWatchlistEntry[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    // storage full or blocked: the mock just forgets
  }
}

/**
 * What the gate check says about a mobile number: the strongest ACTIVE entry (BLOCK beats ALERT).
 *
 * @param mobile - Normalised 10-digit mobile.
 * @returns `BLOCK`, `ALERT` or `NONE`.
 */
export function matchWatchlist(mobile: string): WatchlistActionType | 'NONE' {
  const hits = loadWatchlist().filter((e) => e.isActive && e.mobile === mobile);
  if (hits.some((e) => e.action === 'BLOCK')) return 'BLOCK';
  return hits.length > 0 ? 'ALERT' : 'NONE';
}
