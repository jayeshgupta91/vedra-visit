/**
 * @file components/InstallButton.spec.tsx
 * @module web/components
 *
 * The install button shows only when the app can be installed, and its header form (used in
 * every signed-in top bar) is hidden on a phone, where the account menu offers it instead.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { InstallState } from '@/pwa/install';

const state: { install: InstallState; mobile: boolean } = {
  install: { installed: false, canPrompt: true, needsIosGuide: false, prompt: vi.fn() },
  mobile: false,
};
vi.mock('@/pwa/install', () => ({ useInstall: () => state.install }));
vi.mock('@/lib/useMediaQuery', () => ({ useIsMobile: () => state.mobile }));

const { InstallButton } = await import('./InstallButton');

describe('InstallButton', () => {
  beforeEach(() => {
    state.install = { installed: false, canPrompt: true, needsIosGuide: false, prompt: vi.fn() };
    state.mobile = false;
  });

  it('renders nothing when the app is already installed', () => {
    state.install.installed = true;
    const { container } = render(<InstallButton variant="header" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders nothing when the browser cannot install the app', () => {
    state.install.canPrompt = false;
    const { container } = render(<InstallButton variant="header" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('header form on a wide screen shows the text and opens the install dialog', async () => {
    render(<InstallButton variant="header" />);
    const button = screen.getByRole('button', { name: /Install app/ });
    expect(button).toHaveTextContent('Install app');
    await userEvent.click(button);
    expect(state.install.prompt).toHaveBeenCalledOnce();
  });

  it('header form is hidden on a phone (it is in the account menu there)', () => {
    state.mobile = true;
    const { container } = render(<InstallButton variant="header" />);
    expect(container).toBeEmptyDOMElement();
  });

  it('the default form still shows on a phone (login page, Host settings)', () => {
    state.mobile = true;
    render(<InstallButton />);
    expect(screen.getByRole('button', { name: /Install app/ })).toBeInTheDocument();
  });
});
