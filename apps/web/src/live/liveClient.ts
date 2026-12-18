/**
 * @file live/liveClient.ts
 * @module web/live
 *
 * The connection logic of the live-update stream (SYSTEM_DESIGN §5.9, §8.3; ADR-032), free of
 * React so it can be tested with fake timers. One call to {@link startLiveClient} keeps ONE
 * `EventSource` open for as long as it is not stopped:
 *
 *   1. get a single-use ticket (`POST /events/ticket`, Bearer token; EventSource cannot send
 *      headers), 2. open `GET /events?ticket=`, 3. on `ready` the stream is live, 4. forward the
 *      named events to the caller.
 *
 * Reconnect (the part that goes wrong in production):
 *   - A failed stream is closed by us, never left to the browser's own retry: that would reuse the
 *     consumed ticket and loop on 401. Every attempt asks for a NEW ticket.
 *   - Exponential backoff with jitter (2 s doubling to 60 s), reset when `ready` arrives, so a
 *     server restart does not bring every tablet back in the same second.
 *   - Offline (`navigator.onLine === false`) means no attempt and no timer: it waits for the
 *     `online` event (ADR-028/031: no reconnect storm while the device has no network).
 *   - 429 SSE_TOO_MANY_CONNECTIONS (another tab holds the slots) and 404 (an API without a stream)
 *     wait the maximum delay.
 * While the stream is not live the screens poll (`liveStatus.ts`), so a failure never leaves a
 * guard screen stale.
 */
import type { LiveStatus } from './liveStatus';

/** The part of `EventSource` the client uses (also implemented by the mock API's stream). */
export interface StreamLike {
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

/** Everything {@link startLiveClient} needs from its environment. */
export interface LiveClientOptions {
  /** Asks the API for a fresh single-use ticket. Rejects when the API says no. */
  getTicket: () => Promise<string>;
  /** Opens the stream for a ticket. */
  openStream: (ticket: string) => StreamLike;
  /** Called for every named event with its parsed JSON payload. */
  onEvent: (name: string, data: unknown) => void;
  /** Called when the stream state changes. */
  onStatus: (status: LiveStatus) => void;
  /** True when the browser reports a connection. */
  isOnline?: () => boolean;
}

/** Event names forwarded to `onEvent` (`ready` is handled here). */
export const LIVE_EVENTS = [
  'config.changed',
  'visit.updated',
  'approval.requested',
  // Step 5: an approval moved up the ladder or the guard should call the host (visit data changed).
  'approval.escalated',
  'approval.callHost',
  // Step 5: a new in-app notification for this user (inbox and bell refresh; ids only).
  'notification.created',
  // Step 8: an invite or one of its people changed (host lists and the guard's expected list refetch).
  'invite.updated',
] as const;

/** First and last reconnect delay, ms. */
const MIN_DELAY_MS = 2_000;
const MAX_DELAY_MS = 60_000;

/**
 * The delay before reconnect attempt number `attempt` (0 = first retry): 2 s, 4 s, … 60 s, with
 * ±20 % jitter so tablets that lost the server together do not return together.
 *
 * @param attempt - Failed attempts since the last good connection.
 * @param random - Random source in [0, 1) (injectable for tests).
 * @returns Milliseconds.
 */
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(MAX_DELAY_MS, MIN_DELAY_MS * 2 ** attempt);
  return Math.round(base * (0.8 + random() * 0.4));
}

/**
 * Starts the live client.
 *
 * @param options - See {@link LiveClientOptions}.
 * @returns `stop()`: closes the stream, cancels timers and listeners; idempotent.
 */
export function startLiveClient(options: LiveClientOptions): () => void {
  const isOnline = options.isOnline ?? (() => navigator.onLine !== false);
  let stopped = false;
  let attempt = 0;
  let stream: StreamLike | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Bumped per connection so a late callback of an old attempt is ignored.
  let generation = 0;

  const clearTimer = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const closeStream = (): void => {
    if (stream) {
      stream.onerror = null;
      stream.close();
      stream = null;
    }
  };

  /** Records a failed attempt and schedules the next one (or waits for the network). */
  const fail = (minDelay = 0): void => {
    if (stopped) return;
    closeStream();
    options.onStatus('failed');
    clearTimer();
    if (!isOnline()) return; // the `online` listener restarts it
    timer = setTimeout(connect, Math.max(minDelay, backoffDelay(attempt)));
    attempt += 1;
  };

  const connect = (): void => {
    if (stopped) return;
    clearTimer();
    if (!isOnline()) {
      options.onStatus('failed');
      return;
    }
    options.onStatus('connecting');
    const mine = ++generation;
    options.getTicket().then(
      (ticket) => {
        if (stopped || mine !== generation) return;
        let next: StreamLike;
        try {
          next = options.openStream(ticket);
        } catch {
          fail();
          return;
        }
        stream = next;
        next.addEventListener('ready', () => {
          if (mine !== generation) return;
          attempt = 0;
          options.onStatus('live');
          // Events may have been missed while we were down: tell the caller to refresh everything.
          options.onEvent('ready', null);
        });
        for (const name of LIVE_EVENTS) {
          next.addEventListener(name, (event) => {
            if (mine !== generation) return;
            try {
              options.onEvent(name, JSON.parse(event.data) as unknown);
            } catch {
              // A malformed payload is ignored; the safety poll still repairs the screen.
            }
          });
        }
        next.onerror = () => {
          if (mine === generation) fail();
        };
      },
      (error: unknown) => {
        if (stopped || mine !== generation) return;
        const { code, status } = (error ?? {}) as { code?: string; status?: number };
        // 404: an API without the stream (older server); no point asking every few seconds.
        fail(code === 'SSE_TOO_MANY_CONNECTIONS' || status === 404 ? MAX_DELAY_MS : 0);
      },
    );
  };

  const onOnline = (): void => {
    if (stopped || stream || timer !== null) return;
    // A random pause (0–2 s) keeps many tablets from reconnecting the moment Wi-Fi returns.
    timer = setTimeout(connect, Math.round(Math.random() * 2_000));
  };
  window.addEventListener('online', onOnline);

  connect();

  return () => {
    if (stopped) return;
    stopped = true;
    generation += 1;
    window.removeEventListener('online', onOnline);
    clearTimer();
    closeStream();
    options.onStatus('off');
  };
}

type StreamFactory = (url: string) => StreamLike;

let customFactory: StreamFactory | null = null;

/**
 * Replaces how streams are opened. Used by the dev-only mock API (no real server to stream from)
 * and by tests; production code never calls it.
 *
 * @param factory - A function returning a stream, or `null` for the browser's `EventSource`.
 */
export function setStreamFactory(factory: StreamFactory | null): void {
  customFactory = factory;
}

/** True when a stream can be opened here (a custom factory, or the browser has `EventSource`). */
export function streamsAvailable(): boolean {
  return customFactory !== null || typeof EventSource !== 'undefined';
}

/** Opens a stream through the current factory. */
export function openStream(url: string): StreamLike {
  return customFactory ? customFactory(url) : new EventSource(url);
}
