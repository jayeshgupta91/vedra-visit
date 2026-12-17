/**
 * @file pages/guard/checkin/PhotoCapture.spec.tsx
 * @module web/pages/guard/checkin
 *
 * The camera step's front/back switch: the button only appears on devices with more than one
 * camera, reopens the camera with the other `facingMode`, and remembers the choice per device.
 * `getUserMedia` / `enumerateDevices` are mocked (jsdom has no camera).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PhotoCapture } from './PhotoCapture';

type Constraints = { video: { facingMode: { ideal: string } } };

function mockCamera(cameras: number) {
  const track = { stop: vi.fn() };
  const getUserMedia = vi.fn((_c: Constraints) => Promise.resolve({ getTracks: () => [track] }));
  const enumerateDevices = vi.fn(() =>
    Promise.resolve(Array.from({ length: cameras }, () => ({ kind: 'videoinput' }))),
  );
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia, enumerateDevices },
  });
  return getUserMedia;
}

beforeEach(() => {
  localStorage.clear();
  // jsdom: <video>.play() is not implemented.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PhotoCapture camera switch', () => {
  it('switches between front and back camera and remembers the choice', async () => {
    localStorage.setItem('eg.camera.facing', 'user');
    const getUserMedia = mockCamera(2);
    render(<PhotoCapture onAccept={() => undefined} />);

    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    expect(getUserMedia.mock.calls[0]?.[0].video.facingMode).toEqual({ ideal: 'user' });

    await userEvent.click(await screen.findByRole('button', { name: /Switch camera/ }));
    await waitFor(() =>
      expect(getUserMedia.mock.calls.at(-1)?.[0].video.facingMode).toEqual({
        ideal: 'environment',
      }),
    );
    expect(localStorage.getItem('eg.camera.facing')).toBe('environment');
  });

  it('hides the switch on a device with one camera', async () => {
    const getUserMedia = mockCamera(1);
    render(<PhotoCapture onAccept={() => undefined} />);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
    // Give enumerateDevices a tick to resolve.
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole('button', { name: /Switch camera/ })).not.toBeInTheDocument();
  });
});
