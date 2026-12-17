/**
 * @file features/audit/AuditExportModal.spec.tsx
 * @module web/features/audit
 *
 * Component tests of the audit export dialog against the in-app mock API: default range and the
 * "recorded in the audit trail" note, the download (file named by Content-Disposition, CSV and
 * Excel), the viewer's filters being repeated, range validation, and the plain-language message
 * for a server refusal. The browser's save-file step is stubbed.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFetchImplementation, tokenStore } from '@/api/client';
import { createQueryClient } from '@/api/queryClient';
import { createMockFetch } from '@/api/mock/mockServer';
import { daysAgoIso, todayIso } from '@/lib/format';
import { AuditExportModal } from './AuditExportModal';

const AUDITOR_ID = '00000000-0000-4000-8000-000000000104';
const downloads: string[] = [];

function renderModal(filters = {}, onClose = () => undefined) {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <AuditExportModal open onClose={onClose} filters={filters} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  downloads.length = 0;
  setFetchImplementation(createMockFetch({ latencyMs: 0 }));
  tokenStore.set(`mock.${AUDITOR_ID}.${Date.now()}`);
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  tokenStore.clear();
  setFetchImplementation(null);
});

describe('AuditExportModal', () => {
  it('defaults to the last 30 days and tells the user the export is audited', async () => {
    renderModal();
    expect(await screen.findByLabelText('From date')).toHaveValue(daysAgoIso(30));
    expect(screen.getByLabelText('To date')).toHaveValue(todayIso());
    expect(screen.getByText('The export is recorded in the audit trail.')).toBeInTheDocument();
    expect(screen.getByText(/None: every record/)).toBeInTheDocument();
  });

  it('uses the current filter range and shows the current filters', async () => {
    renderModal({ from: '2026-12-01', to: '2026-12-10', category: 'VISIT', q: 'Imran' });
    expect(await screen.findByLabelText('From date')).toHaveValue('2026-12-01');
    expect(screen.getByLabelText('To date')).toHaveValue('2026-12-10');
    expect(screen.getByText('Category: VISIT')).toBeInTheDocument();
  });

  it('downloads Excel under the name the server sends', async () => {
    const onClose = vi.fn();
    renderModal({ from: '2026-12-01', to: '2026-12-10' }, onClose);
    await userEvent.click(await screen.findByRole('button', { name: /Download/ }));
    await waitFor(() => expect(downloads).toEqual(['audit-2026-12-01-to-2026-12-10.xlsx']));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('downloads CSV when chosen', async () => {
    renderModal({ from: '2026-12-01', to: '2026-12-10' });
    await userEvent.click(await screen.findByText('CSV (.csv)'));
    await userEvent.click(screen.getByRole('button', { name: /Download/ }));
    await waitFor(() => expect(downloads).toEqual(['audit-2026-12-01-to-2026-12-10.csv']));
  });

  it('blocks a range that is reversed or longer than a year', async () => {
    renderModal({ from: '2026-12-01', to: '2026-12-10' });
    fireEvent.change(await screen.findByLabelText('From date'), {
      target: { value: '2025-01-01' },
    });
    expect(await screen.findByText(/at most one year/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Download/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('From date'), { target: { value: '2026-12-20' } });
    expect(await screen.findByText(/start must not be after the end/)).toBeInTheDocument();
  });

  it('explains a server refusal in plain language', async () => {
    // A guard-like token: the mock refuses the export with 403.
    tokenStore.set(`mock.00000000-0000-4000-8000-000000000103.${Date.now()}`);
    renderModal({ from: '2026-12-01', to: '2026-12-10' });
    await userEvent.click(await screen.findByRole('button', { name: /Download/ }));
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
    expect(downloads).toEqual([]);
  });
});
