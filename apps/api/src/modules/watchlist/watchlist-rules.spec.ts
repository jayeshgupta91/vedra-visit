/**
 * @file watchlist-rules.spec.ts
 * @module watchlist
 *
 * Unit tests of the watchlist audit rules (ADR-026): once diffed, a create/update/status change
 * mentions only field names plus the action and isActive values; names, mobiles, ID numbers and
 * the free-text reason never appear. Also the label and the match kinds.
 */
import { describe, expect, it } from 'vitest';
import { diff } from '../audit/audit-diff.js';
import {
  WATCHLIST_REDACTED_FIELDS,
  watchlistAuditLabel,
  watchlistAuditSnapshot,
  watchlistMatchKinds,
} from './watchlist-rules.js';

const entry = {
  name: 'Suresh Kumar',
  mobile: '9000000001',
  idNumberHash: 'a'.repeat(64),
  action: 'ALERT',
  reason: 'Misbehaved with staff',
  isActive: true,
};

describe('watchlistAuditSnapshot + diff', () => {
  it('a create records field names, the action and isActive, never personal values', () => {
    const changes = diff(null, watchlistAuditSnapshot(entry), {
      redact: WATCHLIST_REDACTED_FIELDS,
    });
    expect(changes).toEqual([
      { field: 'action', from: null, to: 'ALERT' },
      { field: 'idNumber', from: null, to: '[changed]' },
      { field: 'isActive', from: null, to: true },
      { field: 'mobile', from: null, to: '[changed]' },
      { field: 'name', from: null, to: '[changed]' },
      { field: 'reason', from: null, to: '[changed]' },
    ]);
    const text = JSON.stringify(changes);
    for (const secret of ['Suresh', '9000000001', 'aaaa', 'Misbehaved']) {
      expect(text).not.toContain(secret);
    }
  });

  it('an entry without an ID records no idNumber field', () => {
    const changes = diff(null, watchlistAuditSnapshot({ ...entry, idNumberHash: null }), {
      redact: WATCHLIST_REDACTED_FIELDS,
    });
    expect(changes.map((c) => c.field)).not.toContain('idNumber');
  });

  it('an update shows the action change with values and a renamed person as [changed]', () => {
    const changes = diff(
      watchlistAuditSnapshot(entry),
      watchlistAuditSnapshot({ ...entry, name: 'Suresh K.', action: 'BLOCK' }),
      { redact: WATCHLIST_REDACTED_FIELDS },
    );
    expect(changes).toEqual([
      { field: 'action', from: 'ALERT', to: 'BLOCK' },
      { field: 'name', from: '[changed]', to: '[changed]' },
    ]);
  });

  it('an unchanged save produces no changes', () => {
    expect(
      diff(watchlistAuditSnapshot(entry), watchlistAuditSnapshot({ ...entry }), {
        redact: WATCHLIST_REDACTED_FIELDS,
      }),
    ).toEqual([]);
  });
});

describe('labels and match kinds', () => {
  it('labels an entry by its action only', () => {
    expect(watchlistAuditLabel('BLOCK')).toBe('Watchlist entry (BLOCK)');
  });

  it('lists the kinds of identifiers, never their values', () => {
    expect(watchlistMatchKinds(entry)).toEqual(['mobile', 'idNumber']);
    expect(watchlistMatchKinds({ mobile: null, idNumberHash: 'x' })).toEqual(['idNumber']);
    expect(watchlistMatchKinds({ mobile: '9000000001', idNumberHash: null })).toEqual(['mobile']);
  });
});
