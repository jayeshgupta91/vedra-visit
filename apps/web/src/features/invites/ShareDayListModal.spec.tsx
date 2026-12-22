/**
 * @file features/invites/ShareDayListModal.spec.tsx
 * @module web/features/invites
 *
 * Component tests of the host's "Share day list" dialog (ADR-055) against the in-app mock API:
 * the day defaults to today, "Create PDF" fetches the file named by Content-Disposition, then
 * "Share" hands it to the share sheet when the browser can share files, else only "Download"
 * is offered (and saves it); a day without visitors shows "Nothing to share" and no file.
 * The share sheet and the save-file step are stubbed.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFetchImplementation, tokenStore } from '@/api/client';
import { createQueryClient } from '@/api/queryClient';
import { createMockFetch } from '@/api/mock/mockServer';
import { ShareDayListModal } from './ShareDayListModal';
import { localDate } from './inviteFormat';

/** Asha Rao, a mock host (E001). */
const HOST_ID = '00000000-0000-4000-8000-000000000201';
const downloads: string[] = [];

function renderModal() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ShareDayListModal open onClose={() => undefined} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  downloads.length = 0;
  setFetchImplementation(createMockFetch({ latencyMs: 0 }));
  tokenStore.set(`mock.${HOST_ID}.${Date.now()}`);
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  tokenStore.clear();
  setFetchImplementation(null);
});

describe('ShareDayListModal', () => {
  it('makes the PDF for the chosen day and shares it through the share sheet', async () => {
    const share = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { ...navigator, share, canShare: () => true });
    renderModal();
    expect(screen.getByLabelText('Day')).toHaveValue(localDate());
    await userEvent.click(screen.getByRole('button', { name: /Create PDF/ }));
    const file = `invites_${localDate()}.pdf`;
    expect(await screen.findByText(`${file} is ready.`)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Share/ }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const data = (share.mock.calls[0] as unknown as [ShareData])[0];
    expect(data.files?.[0]?.name).toBe(file);
    expect(data.files?.[0]?.type).toBe('application/pdf');
    expect(downloads).toEqual([]);
  });

  it('offers only Download when the browser cannot share files', async () => {
    vi.stubGlobal('navigator', { ...navigator, share: undefined, canShare: undefined });
    renderModal();
    await userEvent.click(screen.getByRole('button', { name: /Create PDF/ }));
    const download = await screen.findByRole('button', { name: /Download/ });
    expect(screen.queryByRole('button', { name: /Share/ })).not.toBeInTheDocument();
    await userEvent.click(download);
    expect(downloads).toEqual([`invites_${localDate()}.pdf`]);
    expect(await screen.findByText('PDF saved to your downloads.')).toBeInTheDocument();
  });

  it('says there is nothing to share on a day without visitors, and offers no download', async () => {
    renderModal();
    const day = screen.getByLabelText('Day');
    await userEvent.clear(day);
    await userEvent.type(day, '2099-01-05');
    await userEvent.click(screen.getByRole('button', { name: /Create PDF/ }));
    expect(
      await screen.findByText('No visitors on this day. Nothing to share.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Download/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Share/ })).not.toBeInTheDocument();
    expect(downloads).toEqual([]);
  });
});
