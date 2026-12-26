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
  // jsdom pages are not a secure context; the camera needs one (https or localhost).
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  // jsdom: <video>.play() is not implemented.
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  // Remove the Permissions API mock so other tests see a browser without it.
  Reflect.deleteProperty(navigator, 'permissions');
});

function mockPermission(state: PermissionState) {
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: { query: vi.fn(() => Promise.resolve({ state, onchange: null })) },
  });
}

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

  it('asks for permission with an "Allow camera" tap when it was never asked', async () => {
    mockPermission('prompt');
    const getUserMedia = mockCamera(1);
    render(<PhotoCapture onAccept={() => undefined} />);
    const allow = await screen.findByRole('button', { name: /Allow camera/ });
    expect(getUserMedia).not.toHaveBeenCalled();
    await userEvent.click(allow);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
  });

  it('explains how to unblock when the camera is blocked, and keeps the camera-app fallback', async () => {
    mockPermission('denied');
    mockCamera(1);
    render(<PhotoCapture onAccept={() => undefined} />);
    expect(await screen.findByText('The camera is blocked for this site')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Try again/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Use camera app/ })).toBeInTheDocument();
  });

  it('shows the blocked help when the browser refuses access', async () => {
    const getUserMedia = mockCamera(1);
    getUserMedia.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    render(<PhotoCapture onAccept={() => undefined} />);
    expect(await screen.findByText('The camera is blocked for this site')).toBeInTheDocument();
  });
});

describe('PhotoCapture leaving the step', () => {
  it('stops a camera that only opens after the step was left', async () => {
    const getUserMedia = mockCamera(1);
    const track = { stop: vi.fn() };
    let open: () => void = () => undefined;
    getUserMedia.mockImplementationOnce(
      () => new Promise((resolve) => (open = () => resolve({ getTracks: () => [track] }))),
    );
    const view = render(<PhotoCapture onAccept={() => undefined} />);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());

    view.unmount();
    open();

    await waitFor(() => expect(track.stop).toHaveBeenCalled());
  });
});
