/**
 * @file features/security/watchlistModel.spec.ts
 * @module web/features/security
 *
 * Unit tests of the Watchlist form logic: the shared schema rule "a mobile number or an ID number",
 * normalisation of the ID number, the edit and status bodies, and the mapping of server errors.
 */
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/api/client';
import {
  EMPTY_WATCHLIST_FORM,
  validateWatchlistCreate,
  validateWatchlistStatus,
  validateWatchlistUpdate,
  watchlistServerError,
  type WatchlistFormValues,
} from './watchlistModel';

const form = (over: Partial<WatchlistFormValues> = {}): WatchlistFormValues => ({
  ...EMPTY_WATCHLIST_FORM,
  name: 'Karan Bhatia',
  reason: 'Caused a disturbance at the gate',
  ...over,
});

describe('validateWatchlistCreate', () => {
  it('needs a mobile number or an ID number', () => {
    const r = validateWatchlistCreate(form());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.mobile).toBe('watchlist.err.identifier');
  });

  it('accepts a mobile alone', () => {
    const r = validateWatchlistCreate(form({ mobile: '9811122233' }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.mobile).toBe('9811122233');
      expect(r.data.idNumber).toBeUndefined();
      expect(r.data.action).toBe('ALERT');
    }
  });

  it('accepts an ID number alone and normalises it (upper-case, no spaces or dashes)', () => {
    const r = validateWatchlistCreate(form({ idNumber: ' ab-12 34 cd ', action: 'BLOCK' }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.idNumber).toBe('AB1234CD');
      expect(r.data.action).toBe('BLOCK');
    }
  });

  it('rejects a bad mobile, a short ID, a short name and a missing reason, each on its field', () => {
    const r = validateWatchlistCreate(form({ name: 'K', mobile: '12345', reason: '' }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.name).toBe('watchlist.err.name');
      expect(r.errors.mobile).toBe('watchlist.err.mobile');
      expect(r.errors.reason).toBe('watchlist.err.reason');
    }
    const id = validateWatchlistCreate(form({ idNumber: 'A1' }));
    expect(id.ok).toBe(false);
    if (!id.ok) expect(id.errors.idNumber).toBe('watchlist.err.idNumber');
  });
});

describe('validateWatchlistUpdate and status', () => {
  it('edits name, action and reason only', () => {
    const r = validateWatchlistUpdate({ name: 'Suresh K', action: 'BLOCK', reason: 'Escalated' });
    expect(r).toEqual({
      ok: true,
      data: { name: 'Suresh K', action: 'BLOCK', reason: 'Escalated' },
    });
  });

  it('needs a reason to deactivate or reactivate', () => {
    const none = validateWatchlistStatus(false, '  ');
    expect(none.ok).toBe(false);
    if (!none.ok) expect(none.errors.reason).toBe('watchlist.err.reason');
    expect(validateWatchlistStatus(false, 'Resolved with the host')).toEqual({
      ok: true,
      data: { isActive: false, reason: 'Resolved with the host' },
    });
  });
});

describe('watchlistServerError', () => {
  const api = (code: string) => new ApiRequestError(409, code, code);

  it('puts a duplicate on the mobile field', () => {
    expect(watchlistServerError(api('WATCHLIST_DUPLICATE'), 'error.UNKNOWN')).toEqual({
      field: 'mobile',
      key: 'error.WATCHLIST_DUPLICATE',
    });
  });

  it('explains the missing identifier and a vanished entry', () => {
    expect(watchlistServerError(api('WATCHLIST_IDENTIFIER_REQUIRED'), 'error.UNKNOWN').key).toBe(
      'error.WATCHLIST_IDENTIFIER_REQUIRED',
    );
    const gone = watchlistServerError(api('WATCHLIST_NOT_FOUND'), 'error.UNKNOWN');
    expect(gone.key).toBe('error.WATCHLIST_NOT_FOUND');
    expect(gone.gone).toBe(true);
  });

  it('falls back for anything else', () => {
    expect(watchlistServerError(new Error('x'), 'error.NETWORK_ERROR')).toEqual({
      key: 'error.NETWORK_ERROR',
    });
  });
});
