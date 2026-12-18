/**
 * @file api/mock/mockEvents.ts
 * @module web/api/mock
 *
 * DEV ONLY. A stand-in for the server's event stream (`GET /events`, SYSTEM_DESIGN §8.3) so the
 * live updates can be clicked through without a server. Events travel over a `BroadcastChannel`,
 * so a change made in one browser tab (an admin saving a setting, a guard checking someone in)
 * reaches every other tab of the same browser, which is how the guard screen "updates within
 * seconds" in mock mode. `MockEventSource` implements the part of `EventSource` that
 * `live/liveClient.ts` uses. Installed by `installMockApi`; absent from production bundles.
 */
import type { StreamLike } from '@/live/liveClient';

const CHANNEL = 'eg.mock.events';

interface Message {
  name: string;
  data: unknown;
}

let sender: BroadcastChannel | null = null;

/**
 * Sends an event to every open mock stream (all tabs).
 *
 * @param name - `config.changed`, `visit.updated` or `approval.requested`.
 * @param data - The event payload (ids and status only).
 */
export function emitMockEvent(name: string, data: unknown): void {
  if (typeof BroadcastChannel === 'undefined') return;
  sender ??= new BroadcastChannel(CHANNEL);
  const message: Message = { name, data };
  sender.postMessage(message);
}

/** A fake `EventSource` fed by the broadcast channel. It announces `ready` right after opening. */
export class MockEventSource implements StreamLike {
  onerror: ((event: Event) => void) | null = null;
  private readonly listeners = new Map<string, ((event: MessageEvent<string>) => void)[]>();
  private channel: BroadcastChannel | null = null;
  private closed = false;

  constructor(_url: string) {
    if (typeof BroadcastChannel !== 'undefined') {
      // A receiver of its own: a channel object never hears its own posts, a sibling object does.
      this.channel = new BroadcastChannel(CHANNEL);
      this.channel.onmessage = (event: MessageEvent<Message>) =>
        this.dispatch(event.data.name, event.data.data);
    }
    setTimeout(() => this.dispatch('ready', { connectionId: 'mock', heartbeatSeconds: 25 }), 50);
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close(): void {
    this.closed = true;
    this.channel?.close();
    this.channel = null;
  }

  private dispatch(name: string, data: unknown): void {
    if (this.closed) return;
    const event = { data: JSON.stringify(data) } as MessageEvent<string>;
    this.listeners.get(name)?.forEach((listener) => listener(event));
  }
}
