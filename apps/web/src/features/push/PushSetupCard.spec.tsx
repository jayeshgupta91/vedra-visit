/**
 * @file features/push/PushSetupCard.spec.tsx
 * @module web/features/push
 *
 * Component tests of "Notifications on this device": the plain-language blockers (push off on the
 * server, a browser without Web Push) instead of a dead button. jsdom has no service worker, no
 * PushManager and no Notification API, which is exactly the "unsupported browser" case.
 */
import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { resetTestApi, renderWithUser, userOf } from '@/test/renderWithUser';
import { PushSetupCard } from './PushSetupCard';

const host = () => userOf('HOST', '00000000-0000-4000-8000-000000000201');

afterEach(() => resetTestApi());

describe('PushSetupCard', () => {
  it('says push is off on this server when the server has no VAPID keys', async () => {
    renderWithUser(
      <PushSetupCard />,
      host(),
      '/',
      (mock) => (input, init) =>
        input.endsWith('/push/public-key')
          ? Promise.resolve(
              new Response(JSON.stringify({ enabled: false, publicKey: null }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              }),
            )
          : mock(input, init),
    );
    expect(await screen.findByText(/switched off on this server/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Turn on notifications/ })).toBeNull();
  });

  it('explains a browser without Web Push instead of offering a dead button', async () => {
    renderWithUser(<PushSetupCard />, host());
    expect(
      await screen.findByText(/cannot show alerts when the app is closed/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Turn on notifications/ })).toBeNull();
  });
});
