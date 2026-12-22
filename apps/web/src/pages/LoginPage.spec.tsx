/**
 * @file pages/LoginPage.spec.tsx
 * @module web/pages
 *
 * Login page against the in-app mock API: the one form (email or mobile number + password;
 * ADR-041), success landing per role, no organisation field by default, the organisation field
 * that appears on 409 TENANT_REQUIRED (remembered afterwards) and plain-language errors for the
 * contract error codes. There is no PIN form and no user ID.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { renderApp, resetApiState } from '@/test/renderApp';

// The login route is lazy-loaded (app/routes.tsx). Its first import transforms the page and its
// antd form, which outlasted findBy's 10 s wait when the machine was busy, so the first test
// failed (2026-12-22; same cause as FirstRunTour.spec.tsx). Load it once up front, so the tests
// measure the page and not the module transform.
beforeAll(async () => {
  await import('./LoginPage');
}, 60_000);
beforeEach(() => localStorage.clear());
afterEach(resetApiState);

/** Fills the form (the organisation field is not on screen unless the API asked for it). */
async function signIn(login: string, password: string) {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Email or mobile number'), login);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  return user;
}

describe('LoginPage: one form', () => {
  it('has no PIN or staff/employee tabs', async () => {
    renderApp('/login');
    expect(await screen.findByLabelText('Email or mobile number')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByText(/PIN/)).toBeNull();
    // No organisation and no user ID field by default.
    expect(screen.queryByLabelText('Organisation')).toBeNull();
    expect(screen.queryByLabelText(/user ID/i)).toBeNull();
  });

  it('logs an admin in by email and lands on the admin area', async () => {
    const { router } = renderApp('/login');
    await signIn('admin@demo.local', 'Demo@1234');
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });

  it('lands a guard on the guard home with the four big tiles', async () => {
    const { router } = renderApp('/login');
    await signIn('guard@demo.local', 'Demo@1234');
    await waitFor(() => expect(router.state.location.pathname).toBe('/guard'));
    expect(await screen.findByText('Check-in')).toBeInTheDocument();
    expect(screen.getByText('Check-out')).toBeInTheDocument();
    expect(screen.getByText('Inside now')).toBeInTheDocument();
    expect(screen.getByText("Today's log")).toBeInTheDocument();
  });

  it('shows a plain-language message for a wrong password', async () => {
    renderApp('/login');
    await signIn('admin@demo.local', 'wrong-password');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The email, mobile number or password is not correct',
    );
  });

  it('explains the growing delay with the wait in minutes for a long one', async () => {
    renderApp('/login');
    await signIn('locked@demo.local', 'whatever');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many wrong passwords. Please wait 4 minutes',
    );
  });

  it('explains rate limiting', async () => {
    renderApp('/login');
    await signIn('ratelimit@demo.local', 'whatever');
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts');
  });

  it('asks to wait (in seconds) after five wrong passwords', async () => {
    renderApp('/login');
    for (let i = 0; i < 5; i++) {
      const user = userEvent.setup();
      await user.clear(await screen.findByLabelText('Email or mobile number'));
      await user.type(screen.getByLabelText('Email or mobile number'), 'security@demo.local');
      await user.clear(screen.getByLabelText('Password'));
      await user.type(screen.getByLabelText('Password'), 'nope');
      await user.click(screen.getByRole('button', { name: 'Log in' }));
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('not correct'));
    }
    const user = userEvent.setup();
    await user.clear(screen.getByLabelText('Password'));
    await user.type(screen.getByLabelText('Password'), 'Demo@1234');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Please wait 30 seconds'),
    );
  });
});

describe('LoginPage: email or mobile', () => {
  it('logs a host in by email and lands on the host area', async () => {
    const { router } = renderApp('/login');
    await signIn('Asha@Demo.local', 'Demo@1234');
    await waitFor(() => expect(router.state.location.pathname).toBe('/host'));
  });

  it('logs a host in by mobile number, in any common spelling', async () => {
    const { router } = renderApp('/login');
    await signIn('+91 98200 11002', 'Demo@1234');
    await waitFor(() => expect(router.state.location.pathname).toBe('/host'));
  });

  it('lands a director (admin who receives visitors) on the host area', async () => {
    const { router } = renderApp('/login');
    await signIn('9820011006', 'Demo@1234');
    await waitFor(() => expect(router.state.location.pathname).toBe('/host'));
  });

  it('rejects something that is neither an email nor a mobile number', async () => {
    const { router } = renderApp('/login');
    await signIn('12345', 'Demo@1234');
    expect(await screen.findByRole('alert')).toHaveTextContent('check the details');
    expect(router.state.location.pathname).toBe('/login');
  });

  it('sends the organisation this device remembers', async () => {
    localStorage.setItem('eg.tenant', 'demo');
    const { router } = renderApp('/login');
    // Still no organisation field: it is only sent, not asked.
    expect(await screen.findByLabelText('Email or mobile number')).toBeInTheDocument();
    expect(screen.queryByLabelText('Organisation')).toBeNull();
    await signIn('shared@demo.local', 'Demo@1234');
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });
});

describe('LoginPage: shared email (409 TENANT_REQUIRED)', () => {
  it('asks for the organisation, focuses the field, and logs in once it is filled', async () => {
    const { router } = renderApp('/login');
    const user = await signIn('shared@demo.local', 'Demo@1234');

    // The API refused to guess: plain-language hint and the organisation field appears, focused.
    expect(await screen.findByRole('alert')).toHaveTextContent('more than one organisation');
    const org = await screen.findByLabelText('Organisation');
    expect(org).toHaveFocus();
    expect(router.state.location.pathname).toBe('/login');

    // Resend with the organisation (same email and password stay in the form).
    await user.type(org, 'demo');
    // The button keeps a hidden "loading" icon after the first submit in jsdom (no animation end).
    await user.click(screen.getByRole('button', { name: /Log in/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
    expect(localStorage.getItem('eg.tenant')).toBe('demo');
  });
});
