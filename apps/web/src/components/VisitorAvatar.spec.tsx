/**
 * @file components/VisitorAvatar.spec.tsx
 * @module web/components
 *
 * The zoomable photo: a tap opens it full screen without triggering the row around it, and there is
 * nothing to open without a photo.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useFileUrl } from '@/api/useFileUrl';
import { VisitorAvatar } from './VisitorAvatar';

vi.mock('@/api/useFileUrl', () => ({ useFileUrl: vi.fn() }));

const openRow = vi.fn();
const show = () =>
  render(
    <div onClick={openRow}>
      <VisitorAvatar fileId="f1" name="Kavita Joshi" zoomable />
    </div>,
  );

beforeEach(() => openRow.mockClear());

describe('VisitorAvatar zoom', () => {
  it('opens the photo full screen, closes it, and leaves the row alone', async () => {
    vi.mocked(useFileUrl).mockReturnValue('blob:photo');
    show();
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: 'Enlarge the photo of Kavita Joshi' }),
    );
    // The viewer is loaded on demand.
    const dialog = await screen.findByRole('dialog', {}, { timeout: 10_000 });
    expect(dialog.querySelector('img')).toHaveAttribute('src', 'blob:photo');
    await userEvent.keyboard('{Escape}');
    // jsdom never ends the closing animation, so the start of it counts as closed.
    await waitFor(() => expect(dialog.className).toMatch(/-leave/));
    expect(openRow).not.toHaveBeenCalled();
  });

  it('is plain initials without a photo', () => {
    vi.mocked(useFileUrl).mockReturnValue(null);
    show();
    expect(screen.getByText('KJ')).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
