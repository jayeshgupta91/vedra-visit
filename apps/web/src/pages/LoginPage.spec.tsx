/**
 * @file pages/LoginPage.spec.tsx
 * @module web/pages
 *
 * Login page against the in-app mock API: both tabs, success landing per role, and plain-language
 * errors for the contract error codes.
 */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { renderApp, resetApiState } from '@/test/renderApp';

afterEach(resetApiState);

async function loginAsStaff(email: string, password: string) {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Email'), email);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  return user;
}

async function pinLogin(code: string, pin: string, tenant?: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('tab', { name: 'Employee PIN' }));
  if (tenant) {
    await user.type(await screen.findByLabelText('Organisation code'), tenant);
  }
  const codeInput = screen.getByLabelText('Employee code');
  await user.clear(codeInput);
  await user.type(codeInput, code);
  const pinInput = screen.getByLabelText('PIN');
  await user.clear(pinInput);
  await user.type(pinInput, pin);
  await user.click(screen.getByRole('button', { name: 'Log in', hidden: false }));
}

describe('LoginPage: staff tab', () => {
  it('logs an admin in and lands on the admin area', async () => {
    const { router } = renderApp('/login');
    await loginAsStaff('admin@demo.local', 'Demo@1234');
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });

  it('lands a guard on the guard home with the four big tiles', async () => {
    const { router } = renderApp('/login');
    await loginAsStaff('guard@demo.local', 'Demo@1234');
    await waitFor(() => expect(router.state.location.pathname).toBe('/guard'));
    expect(await screen.findByText('Check-in')).toBeInTheDocument();
    expect(screen.getByText('Check-out')).toBeInTheDocument();
    expect(screen.getByText('Inside now')).toBeInTheDocument();
    expect(screen.getByText("Today's log")).toBeInTheDocument();
  });

  it('shows a plain-language message for a wrong password', async () => {
    renderApp('/login');
    await loginAsStaff('admin@demo.local', 'wrong-password');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The email or password is not correct',
    );
  });

  it('explains a locked account', async () => {
    renderApp('/login');
    await loginAsStaff('locked@demo.local', 'whatever');
    expect(await screen.findByRole('alert')).toHaveTextContent('locked');
  });

  it('explains rate limiting', async () => {
    renderApp('/login');
    await loginAsStaff('ratelimit@demo.local', 'whatever');
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts');
  });
});

describe('LoginPage: ambiguous email (409 ACCOUNT_AMBIGUOUS)', () => {
  it('asks for the organisation code, pre-filled from this device, and logs in with it', async () => {
    localStorage.setItem('eg.tenant', 'demo');
    const { router } = renderApp('/login');
    const user = await loginAsStaff('shared@demo.local', 'Demo@1234');

    // The API refused to guess: plain-language hint + the organisation field appears, pre-filled.
    expect(await screen.findByRole('alert')).toHaveTextContent('more than one organisation');
    const org = await screen.findByLabelText('Organisation code');
    expect(org).toHaveValue('demo');
    expect(router.state.location.pathname).toBe('/login');

    // Resend with the code (same email and password stay in the form).
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });

  it('does not show the organisation field for an ordinary login', async () => {
    renderApp('/login');
    await loginAsStaff('admin@demo.local', 'wrong-password');
    await screen.findByRole('alert');
    expect(screen.queryByLabelText('Organisation code')).not.toBeInTheDocument();
  });

  it('lets the user type a different organisation code when none is remembered', async () => {
    const { router } = renderApp('/login');
    const user = await loginAsStaff('shared@demo.local', 'Demo@1234');
    const org = await screen.findByLabelText('Organisation code');
    expect(org).toHaveValue('');
    await user.type(org, 'demo');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
    expect(localStorage.getItem('eg.tenant')).toBe('demo');
  });
});

describe('LoginPage: Employee PIN tab', () => {
  it('logs a host in with code + PIN and lands on the host area, remembering the organisation', async () => {
    const { router } = renderApp('/login');
    await pinLogin('E001', '1234', 'demo');
    await waitFor(() => expect(router.state.location.pathname).toBe('/host'));
    expect(localStorage.getItem('eg.tenant')).toBe('demo');
  });

  it('shows a wrong PIN as plain language and clears the PIN field', async () => {
    renderApp('/login');
    await pinLogin('E002', '9999', 'demo');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The employee code or PIN is not correct',
    );
    expect(screen.getByLabelText('PIN')).toHaveValue('');
  });

  it('locks after five wrong PINs', async () => {
    renderApp('/login');
    for (let i = 0; i < 5; i++) {
      await pinLogin('E003', '0000', i === 0 ? 'demo' : undefined);
      await screen.findByRole('alert');
    }
    await pinLogin('E003', '1234');
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('locked'));
  });

  it('does not enable Log in before the minimum PIN length, and keeps digits only', async () => {
    renderApp('/login');
    const user = userEvent.setup();
    await user.click(await screen.findByRole('tab', { name: 'Employee PIN' }));
    await user.type(screen.getByLabelText('Employee code'), 'E001');
    await user.type(screen.getByLabelText('PIN'), '1');
    expect(screen.getByRole('button', { name: 'Log in' })).toBeDisabled();
    // Letters are ignored: the field keeps digits only.
    await user.type(screen.getByLabelText('PIN'), 'ab23');
    expect(screen.getByLabelText('PIN')).toHaveValue('123');
  });
});
