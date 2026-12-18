/**
 * @file components/EmptyState.spec.tsx
 * @module web/components
 *
 * The shared empty and error views: the empty state shows what the list is plus ONE action that
 * works, and the error state uses the plain-language message of the error and a Try again button
 * that calls the refetch (ADR-028 messages, SYSTEM_DESIGN §9.1).
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/api/client';
import { LabelProvider } from '@/i18n/LabelProvider';
import { EmptyState } from './EmptyState';
import { ErrorState } from './ErrorState';

const wrap = (ui: React.ReactNode) => render(<LabelProvider>{ui}</LabelProvider>);

describe('EmptyState', () => {
  it('says what is missing, why, and offers one action', async () => {
    const onClick = vi.fn();
    wrap(
      <EmptyState
        title="No staff logins yet."
        description="Staff logins are for guards."
        action={{ label: 'Add user', onClick }}
      />,
    );
    expect(screen.getByText('No staff logins yet.')).toBeInTheDocument();
    expect(screen.getByText('Staff logins are for guards.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add user' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('shows no button without an action', () => {
    wrap(<EmptyState title="Nothing here" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('ErrorState', () => {
  it('shows the offline message and retries on Try again', async () => {
    const onRetry = vi.fn();
    wrap(<ErrorState error={new ApiRequestError(0, 'OFFLINE', 'x')} onRetry={onRetry} />);
    expect(screen.getByText(/offline|No internet|not connected/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('has no button when there is nothing to retry', () => {
    wrap(<ErrorState error={new Error('x')} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
