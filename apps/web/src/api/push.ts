/**
 * @file api/push.ts
 * @module web/api
 *
 * Hooks for "Notifications on this device" (contract notifications.ts, ADR-034):
 *   GET    /push/public-key      `{ enabled, publicKey }` (enabled false = no VAPID keys on the server)
 *   GET    /push/subscriptions   the user's registered devices
 *   POST   /push/subscriptions   `PushSubscription.toJSON()` + `deviceId`; 400 PUSH_ENDPOINT_NOT_ALLOWED
 *   DELETE /push/subscriptions   `{ endpoint }` (204)
 *   POST   /push/test            202; 409 PUSH_NOT_CONFIGURED
 * Available to every signed-in user. The browser side (permission, PushManager) is in
 * `features/push/pushClient.ts`.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PushDevice, PushPublicKey, PushSubscribe, PushTestResult } from '@entrygate/shared';
import { apiRequest } from './client';

const PUSH_KEY = ['push'] as const;

/** The server's push switch and VAPID public key. */
export function usePushPublicKey() {
  return useQuery({
    queryKey: [...PUSH_KEY, 'public-key'],
    queryFn: ({ signal }) => apiRequest<PushPublicKey>('/push/public-key', { signal }),
    staleTime: 5 * 60_000,
  });
}

/** The signed-in user's registered devices (the endpoint URL itself is never returned). */
export function usePushDevices() {
  return useQuery({
    queryKey: [...PUSH_KEY, 'devices'],
    queryFn: async ({ signal }) =>
      (await apiRequest<{ items: PushDevice[] }>('/push/subscriptions', { signal })).items,
    staleTime: 0,
  });
}

/** Registers this browser's subscription. */
export function useRegisterPush() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: PushSubscribe) =>
      apiRequest<PushDevice>('/push/subscriptions', { method: 'POST', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...PUSH_KEY, 'devices'] }),
  });
}

/** Removes this browser's subscription from the server. */
export function useUnregisterPush() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (endpoint: string) =>
      apiRequest<void>('/push/subscriptions', { method: 'DELETE', body: { endpoint } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...PUSH_KEY, 'devices'] }),
  });
}

/** Sends a test alert to the user's own devices and inbox. */
export function useSendPushTest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest<PushTestResult>('/push/test', { method: 'POST' }),
    // The test also lands in the inbox.
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}
