/**
 * @file features/push/pushModel.spec.ts
 * @module web/features/push
 *
 * Unit tests: push support decision (iOS first), VAPID key conversion, stable device id.
 */
import { describe, expect, it } from 'vitest';
import {
  DEVICE_ID_KEY,
  detectPushSupport,
  getDeviceId,
  urlBase64ToUint8Array,
  type PushEnvironment,
} from './pushModel';

const env = (over: Partial<PushEnvironment> = {}): PushEnvironment => ({
  hasServiceWorker: true,
  hasPushManager: true,
  hasNotification: true,
  permission: 'default',
  isIos: false,
  isStandalone: false,
  ...over,
});

describe('detectPushSupport', () => {
  it('asks iPhone users in Safari to install first, even though PushManager is missing there', () => {
    expect(detectPushSupport(env({ isIos: true, hasPushManager: false }))).toBe('ios-install');
  });
  it('treats an installed iOS app like any other browser', () => {
    expect(detectPushSupport(env({ isIos: true, isStandalone: true }))).toBe('prompt');
  });
  it('reports browsers without the APIs', () => {
    expect(detectPushSupport(env({ hasPushManager: false }))).toBe('unsupported');
    expect(detectPushSupport(env({ hasServiceWorker: false }))).toBe('unsupported');
    expect(detectPushSupport(env({ hasNotification: false }))).toBe('unsupported');
  });
  it('maps the permission states', () => {
    expect(detectPushSupport(env({ permission: 'denied' }))).toBe('denied');
    expect(detectPushSupport(env({ permission: 'granted' }))).toBe('granted');
    expect(detectPushSupport(env())).toBe('prompt');
  });
});

describe('urlBase64ToUint8Array', () => {
  it('decodes URL-safe base64 without padding', () => {
    // "hello?>" in standard base64 is "aGVsbG8/Pg==", URL-safe without padding "aGVsbG8_Pg".
    const bytes = urlBase64ToUint8Array('aGVsbG8_Pg');
    expect(new TextDecoder().decode(bytes)).toBe('hello?>');
  });
});

describe('getDeviceId', () => {
  const memory = () => {
    const map = new Map<string, string>();
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      map,
    };
  };
  it('creates the id once and keeps it', () => {
    const storage = memory();
    const first = getDeviceId(storage);
    expect(first.length).toBeGreaterThanOrEqual(8);
    expect(storage.map.get(DEVICE_ID_KEY)).toBe(first);
    expect(getDeviceId(storage)).toBe(first);
  });
  it('still returns an id when storage throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(getDeviceId(broken).length).toBeGreaterThanOrEqual(8);
  });
});
