/**
 * @file bounded-dedupe.spec.ts
 * @module common/rate-limit
 *
 * Unit tests of the "audit once per window" filter: one record per key per window, and a hard
 * cap on tracked keys so a wide attack cannot grow memory.
 */
import { describe, expect, it } from 'vitest';
import { BoundedDedupe } from './bounded-dedupe.js';

describe('BoundedDedupe', () => {
  it('records once per key per window', () => {
    const d = new BoundedDedupe(10);
    expect(d.shouldRecord('ip:a', 60_000, 0)).toBe(true);
    expect(d.shouldRecord('ip:a', 60_000, 59_999)).toBe(false);
    expect(d.shouldRecord('ip:b', 60_000, 1)).toBe(true);
    expect(d.shouldRecord('ip:a', 60_000, 60_000)).toBe(true);
  });

  it('never tracks more than maxKeys, and frees expired keys when full', () => {
    const d = new BoundedDedupe(100);
    for (let i = 0; i < 1_000; i++) d.shouldRecord(`k${i}`, 60_000, 0);
    expect(d.size).toBe(100);
    // All fresh: a new key is not recorded (and not tracked).
    expect(d.shouldRecord('new', 60_000, 1)).toBe(false);
    expect(d.size).toBe(100);
    // After the window the expired keys are swept on the next insert.
    expect(d.shouldRecord('new', 60_000, 60_000)).toBe(true);
    expect(d.size).toBe(1);
  });
});
