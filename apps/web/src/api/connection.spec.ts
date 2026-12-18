/**
 * @file api/connection.spec.ts
 * @module web/api
 *
 * Connection failures: an offline device fails before anything is sent (OFFLINE), a request with no
 * answer times out (TIMEOUT), the caller's cancel is never turned into an error message, and each
 * connection code maps to its own plain-language message and retry rule.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, apiRequest, isConnectionError, setFetchImplementation } from './client';
import { errorLabelKey } from './errors';
import { shouldRetry } from './queryClient';

/** Sets `navigator.onLine` for one test (jsdom always reports online by default). */
function setOnline(value: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => value });
}

beforeEach(() => setOnline(true));
afterEach(() => {
  setOnline(true);
  setFetchImplementation(null);
});

describe('connection errors', () => {
  it('fails at once with OFFLINE and sends nothing while the device is offline', async () => {
    setOnline(false);
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
    setFetchImplementation(fetchMock);

    await expect(apiRequest('/gates')).rejects.toMatchObject({ status: 0, code: 'OFFLINE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives up after the time limit with TIMEOUT', async () => {
    // A connection that never answers: the fetch only ends when its signal aborts.
    setFetchImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );

    await expect(apiRequest('/gates', { timeoutMs: 10 })).rejects.toMatchObject({
      status: 0,
      code: 'TIMEOUT',
    });
  });

  it('rethrows the caller cancel unchanged, so no error message is shown for it', async () => {
    setFetchImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );
    const caller = new AbortController();
    const pending = apiRequest('/gates', { signal: caller.signal, timeoutMs: 60_000 });
    caller.abort();

    const error = await pending.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DOMException);
    expect(error).not.toBeInstanceOf(ApiRequestError);
  });

  it('is recognised as a connection error only for status 0', () => {
    expect(isConnectionError(new ApiRequestError(0, 'OFFLINE', 'x'))).toBe(true);
    expect(isConnectionError(new ApiRequestError(0, 'TIMEOUT', 'x'))).toBe(true);
    expect(isConnectionError(new ApiRequestError(0, 'NETWORK_ERROR', 'x'))).toBe(true);
    expect(isConnectionError(new ApiRequestError(503, 'SERVICE_UNAVAILABLE', 'x'))).toBe(false);
    expect(isConnectionError(new Error('x'))).toBe(false);
  });

  it('gives each connection code its own message', () => {
    expect(errorLabelKey(new ApiRequestError(0, 'OFFLINE', 'x'))).toBe('error.OFFLINE');
    expect(errorLabelKey(new ApiRequestError(0, 'TIMEOUT', 'x'))).toBe('error.TIMEOUT');
    expect(errorLabelKey(new ApiRequestError(0, 'NETWORK_ERROR', 'x'))).toBe('error.NETWORK_ERROR');
  });

  it('does not retry an offline device, but retries a timeout once', () => {
    expect(shouldRetry(0, new ApiRequestError(0, 'OFFLINE', 'x'))).toBe(false);
    expect(shouldRetry(0, new ApiRequestError(0, 'TIMEOUT', 'x'))).toBe(true);
    expect(shouldRetry(1, new ApiRequestError(0, 'TIMEOUT', 'x'))).toBe(false);
    expect(shouldRetry(0, new ApiRequestError(404, 'NOT_FOUND', 'x'))).toBe(false);
  });
});
