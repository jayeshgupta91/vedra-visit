/**
 * @file live/gatePrompts.spec.ts
 * @module web/live
 *
 * Unit tests of the call-host request store: refresh instead of duplicate, dismiss, expiry.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  clearCallHostRequests,
  dismissCallHost,
  requestCallHost,
  useCallHostRequested,
  useCallHostRequests,
} from './gatePrompts';

beforeEach(() => act(() => clearCallHostRequests()));

describe('gatePrompts', () => {
  it('records a request once per visit and shows it again after a repeat', () => {
    const { result } = renderHook(() => useCallHostRequests());
    act(() => requestCallHost('v1', 1000));
    act(() => requestCallHost('v1', 2000));
    expect(result.current).toEqual([{ visitId: 'v1', at: 2000, dismissed: false }]);
    act(() => dismissCallHost('v1'));
    expect(result.current[0]?.dismissed).toBe(true);
    act(() => requestCallHost('v1', 3000));
    expect(result.current[0]?.dismissed).toBe(false);
  });

  it('keeps the waiting screen informed even after the prompt was dismissed', () => {
    const { result } = renderHook(() => useCallHostRequested('v2'));
    expect(result.current).toBe(false);
    act(() => requestCallHost('v2'));
    act(() => dismissCallHost('v2'));
    expect(result.current).toBe(true);
  });

  it('forgets requests older than two hours when a new one arrives', () => {
    const { result } = renderHook(() => useCallHostRequests());
    act(() => requestCallHost('old', 0));
    act(() => requestCallHost('new', 3 * 60 * 60_000));
    expect(result.current.map((r) => r.visitId)).toEqual(['new']);
  });
});
