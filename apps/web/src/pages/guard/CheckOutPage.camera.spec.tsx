/**
 * @file pages/guard/CheckOutPage.camera.spec.tsx
 * @module web/pages/guard
 *
 * The badge scanner is switched off safely: `html5-qrcode`'s `stop()` throws at once while the
 * camera is not scanning, and a camera that starts after the guard left must be stopped.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MOCK_IDS, renderWithUser, userOf } from '@/test/renderWithUser';
import CheckOutPage from './CheckOutPage';

const camera = vi.hoisted(() => ({
  scanning: false,
  started: vi.fn(),
  stopped: vi.fn(),
  finishStart: () => undefined as void,
}));

vi.mock('html5-qrcode', () => ({
  Html5Qrcode: class {
    start() {
      camera.started();
      return new Promise<void>((resolve) => {
        camera.finishStart = () => {
          camera.scanning = true;
          resolve();
        };
      });
    }
    stop() {
      // The real library throws a string, synchronously.
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      if (!camera.scanning) throw 'Cannot stop, scanner is not running or paused.';
      camera.scanning = false;
      camera.stopped();
      return Promise.resolve();
    }
    clear() {}
  },
}));

/** Opens check-out and taps "Scan badge with camera"; the camera is then still starting. */
async function startScanner() {
  const view = renderWithUser(
    <CheckOutPage />,
    userOf('GUARD', MOCK_IDS.guard),
    '/guard/check-out',
  );
  await userEvent.click(await screen.findByRole('button', { name: /Scan badge with camera/ }));
  await waitFor(() => expect(camera.started).toHaveBeenCalled());
  return view;
}

beforeEach(() => {
  camera.scanning = false;
  camera.started.mockClear();
  camera.stopped.mockClear();
});

describe('CheckOutPage camera', () => {
  it('survives leaving while the camera is starting, then stops it', async () => {
    const view = await startScanner();

    expect(() => view.unmount()).not.toThrow();
    camera.finishStart();

    await waitFor(() => expect(camera.stopped).toHaveBeenCalledTimes(1));
  });
});
