/**
 * @file features/audit/IntegrityView.spec.tsx
 * @module web/features/audit
 *
 * The Integrity screen against the in-app mock: the never-verified empty state, a first
 * verification (OK banner, chain hash, last-check card), the BROKEN state in plain words, and the
 * 429 RATE_LIMITED case after three runs in a minute (explanation, countdown on the disabled
 * button), plus `retryAfterSeconds`.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiRequestError } from '@/api/client';
import { retryAfterSeconds } from '@/api/errors';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { IntegrityView } from './IntegrityView';

const auditor = () => userOf('AUDITOR', MOCK_IDS.auditor);

beforeEach(() => localStorage.clear());
afterEach(resetTestApi);

describe('IntegrityView', () => {
  it('invites the first check when the log was never verified', async () => {
    renderWithUser(<IntegrityView />, auditor());
    expect(await screen.findByText('The log has not been checked yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Verify now/ })).toBeInTheDocument();
  });

  it('verifies: shows the OK state, the hash and the 3-per-minute note', async () => {
    renderWithUser(<IntegrityView />, auditor());
    await userEvent.click(await screen.findByRole('button', { name: /Verify now/ }));
    expect(await screen.findByText('All good: the log is intact')).toBeInTheDocument();
    expect(screen.getByText('Last check')).toBeInTheDocument();
    expect(screen.getByText('Chain hash')).toBeInTheDocument();
    expect(screen.getByText(/at most 3 times per minute/)).toBeInTheDocument();
  });

  it('shows a BROKEN checkpoint with what to do next, with words and not colour alone', async () => {
    const broken = {
      id: '00000000-0000-4000-8000-000000000990',
      status: 'BROKEN',
      uptoSeq: '40',
      hash: 'ab12',
      brokenAtSeq: '17',
      verifiedAt: new Date().toISOString(),
    };
    renderWithUser(
      <IntegrityView />,
      auditor(),
      '/',
      (mock) => async (input, init) =>
        input.endsWith('/audit/integrity') && (init?.method ?? 'GET') === 'GET'
          ? new Response(JSON.stringify(broken), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            })
          : mock(input, init),
    );
    expect(await screen.findByText('Problem found: the log was altered')).toBeInTheDocument();
    expect(screen.getByText(/Record number 17 does not match/)).toBeInTheDocument();
    expect(screen.getByText(/Do not delete anything/)).toBeInTheDocument();
  });

  it('explains a 429 and counts down instead of letting the person hammer the button', async () => {
    renderWithUser(<IntegrityView />, auditor());
    const verify = async () =>
      userEvent.click(await screen.findByRole('button', { name: /Verify now|Wait/ }));
    await verify();
    await screen.findByText('All good: the log is intact');
    await verify();
    await verify();
    await verify();
    expect(
      await screen.findByText('The check was run 3 times in the last minute'),
    ).toBeInTheDocument();
    expect(screen.getByText(/You can check again in \d+ seconds/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: /Wait \d+ s/ })).toBeDisabled());
  });
});

describe('retryAfterSeconds', () => {
  it('reads details.retryAfterSeconds of a RATE_LIMITED error', () => {
    const error = new ApiRequestError(429, 'RATE_LIMITED', 'x', { retryAfterSeconds: 42 });
    expect(retryAfterSeconds(error)).toBe(42);
  });
  it('defaults to a minute when the body does not say, and ignores other errors', () => {
    expect(retryAfterSeconds(new ApiRequestError(429, 'RATE_LIMITED', 'x'))).toBe(60);
    expect(retryAfterSeconds(new ApiRequestError(500, 'SERVICE_UNAVAILABLE', 'x'))).toBeNull();
    expect(retryAfterSeconds(new Error('x'))).toBeNull();
  });
});
