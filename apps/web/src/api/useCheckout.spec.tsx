/**
 * @file api/useCheckout.spec.tsx
 * @module web/api
 *
 * A check-out that gets no answer is queued on the device once, even when the guard has already
 * left the screen (TanStack Query then skips the per-call callbacks).
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setFetchImplementation } from './client';
import { createQueryClient } from './queryClient';
import { CheckoutQueuedError, useCheckout } from './visits';

const { queueCheckout } = vi.hoisted(() => ({
  queueCheckout: vi.fn(() => Promise.resolve({ pending: 1 })),
}));
vi.mock('@/offline/offlineSync', () => ({ queueCheckout }));

function hook() {
  const client = createQueryClient();
  return renderHook(() => useCheckout(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

afterEach(() => {
  setFetchImplementation(null);
  queueCheckout.mockClear();
});

describe('useCheckout offline', () => {
  it('queues the check-out although the screen is gone when the request fails', async () => {
    let fail: (reason: Error) => void = () => undefined;
    const fetchMock = vi.fn(() => new Promise<Response>((_, reject) => (fail = reject)));
    setFetchImplementation(fetchMock);
    const { result, unmount } = hook();
    const onError = vi.fn();

    result.current.mutate({ visitId: 'v1', badgeNo: 'HQ-7' }, { onError });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    unmount();
    fail(new TypeError('connection lost'));

    await waitFor(() => expect(queueCheckout).toHaveBeenCalledTimes(1));
    expect(queueCheckout).toHaveBeenCalledWith({ body: { visitId: 'v1' }, badgeNo: 'HQ-7' });
    expect(onError).not.toHaveBeenCalled();
  });

  it('tells a screen that is still open that the check-out was queued', async () => {
    setFetchImplementation(() => Promise.reject(new TypeError('down')));
    const { result } = hook();
    const onError = vi.fn();

    result.current.mutate({ qrToken: 'token' }, { onError });

    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(CheckoutQueuedError);
    expect(onError.mock.calls[0]?.[0]).toMatchObject({ status: 0, pending: 1 });
    expect(queueCheckout).toHaveBeenCalledTimes(1);
  });

  it('does not queue a check-out the server refused', async () => {
    setFetchImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ code: 'INVALID_STATE' }), { status: 409 })),
    );
    const { result } = hook();

    await expect(result.current.mutateAsync({ visitId: 'v1' })).rejects.toMatchObject({
      code: 'INVALID_STATE',
    });
    expect(queueCheckout).not.toHaveBeenCalled();
  });
});
