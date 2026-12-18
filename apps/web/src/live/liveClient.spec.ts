/**
 * @file live/liveClient.spec.ts
 * @module web/live
 *
 * The live stream client (ADR-028/031): a NEW single-use ticket for every connection, back-off with
 * a ceiling on failure, nothing sent while the device is offline (no reconnect storm) and a
 * restart after the `online` event, and `ready` / config events reach the caller.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { backoffDelay, startLiveClient, type StreamLike } from './liveClient';

class FakeStream implements StreamLike {
  onerror: ((event: Event) => void) | null = null;
  closed = false;
  private listeners = new Map<string, ((event: MessageEvent<string>) => void)[]>();
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close(): void {
    this.closed = true;
  }
  emit(type: string, data: unknown = {}): void {
    for (const l of this.listeners.get(type) ?? []) {
      l({ data: JSON.stringify(data) } as MessageEvent<string>);
    }
  }
}

describe('backoffDelay', () => {
  it('doubles from 2 s up to a 60 s ceiling (jitter within 20 %)', () => {
    const mid = () => 0.5;
    expect(backoffDelay(0, mid)).toBe(2000);
    expect(backoffDelay(1, mid)).toBe(4000);
    expect(backoffDelay(3, mid)).toBe(16000);
    expect(backoffDelay(10, mid)).toBe(60000);
    expect(backoffDelay(10, () => 0)).toBe(48000);
    expect(backoffDelay(10, () => 1)).toBe(72000);
  });
});

describe('startLiveClient', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(online = () => true) {
    const streams: FakeStream[] = [];
    let n = 0;
    const getTicket = vi.fn(() => Promise.resolve(`t${++n}`));
    const statuses: string[] = [];
    const events: string[] = [];
    const stop = startLiveClient({
      getTicket,
      openStream: () => {
        const s = new FakeStream();
        streams.push(s);
        return s;
      },
      onEvent: (name) => events.push(name),
      onStatus: (s) => statuses.push(s),
      isOnline: online,
    });
    return { streams, getTicket, statuses, events, stop };
  }

  it('connects, reports live on ready and forwards events', async () => {
    const { streams, statuses, events, stop } = setup();
    await vi.advanceTimersByTimeAsync(0);
    streams[0]?.emit('ready');
    streams[0]?.emit('config.changed', { version: 2, siteId: null });
    expect(statuses).toEqual(['connecting', 'live']);
    expect(events).toEqual(['ready', 'config.changed']);
    stop();
    expect(statuses.at(-1)).toBe('off');
    expect(streams[0]?.closed).toBe(true);
  });

  it('asks for a new ticket after an error, with growing delays', async () => {
    const { streams, getTicket, stop } = setup();
    await vi.advanceTimersByTimeAsync(0);
    streams[0]?.onerror?.(new Event('error'));
    expect(streams[0]?.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(2500);
    expect(getTicket).toHaveBeenCalledTimes(2);
    streams[1]?.onerror?.(new Event('error'));
    await vi.advanceTimersByTimeAsync(2500);
    expect(getTicket).toHaveBeenCalledTimes(2); // second delay is about 4 s
    await vi.advanceTimersByTimeAsync(2500);
    expect(getTicket).toHaveBeenCalledTimes(3);
    stop();
  });

  it('does not ask for tickets while offline and restarts when the network is back', async () => {
    let online = false;
    const { getTicket, statuses, stop } = setup(() => online);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(getTicket).not.toHaveBeenCalled();
    expect(statuses).toContain('failed');
    online = true;
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(2500);
    expect(getTicket).toHaveBeenCalledTimes(1);
    stop();
  });
});
