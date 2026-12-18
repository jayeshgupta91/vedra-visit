/**
 * @file features/studio/StudioScreens.spec.tsx
 * @module web/features/studio
 *
 * Component tests of the Config Studio tabs against the in-app mock API (same contract as the real
 * API): the generated settings page (set, inheritance badge, reset), history with rollback reason
 * rules, flows (create, edit, publish), lookups (add an item), labels (rename and restore) and the
 * badge designer (preview with the tenant's number format).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import BadgeTab from './BadgeTab';
import FlowsTab from './FlowsTab';
import HistoryTab from './HistoryTab';
import LabelsTab from './LabelsTab';
import LookupsTab from './LookupsTab';
import SettingsTab from './SettingsTab';

const admin = userOf('ADMIN', MOCK_IDS.admin);

afterEach(() => {
  localStorage.clear();
  resetTestApi();
});

describe('Settings tab', () => {
  it('saves a value, shows where it is set and goes back to the default', async () => {
    const user = userEvent.setup();
    renderWithUser(<SettingsTab />, admin);
    const row = await screen.findByTestId('setting-approval.callHostAfterSeconds');
    expect(within(row).getByText('Built-in default')).toBeInTheDocument();

    const input = within(row).getByRole('spinbutton');
    await user.clear(input);
    await user.type(input, '45');
    await user.click(within(row).getByRole('button', { name: 'Save' }));

    // The row is re-keyed by its new value: query again.
    const saved = await screen.findByTestId('setting-approval.callHostAfterSeconds');
    await waitFor(() => expect(within(saved).getByText('Set here')).toBeInTheDocument());
    expect(within(saved).getByRole('spinbutton')).toHaveValue('45');

    await user.click(within(saved).getByRole('button', { name: /Use inherited value/ }));
    // The confirmation popover has its own button with the same name.
    const buttons = await screen.findAllByRole('button', { name: /Use inherited value/ });
    await user.click(buttons[buttons.length - 1] as HTMLElement);
    const reset = await screen.findByTestId('setting-approval.callHostAfterSeconds');
    await waitFor(() => expect(within(reset).getByText('Built-in default')).toBeInTheDocument());
  });

  it('refuses a value the registry schema rejects, without calling the server', async () => {
    const user = userEvent.setup();
    renderWithUser(<SettingsTab />, admin);
    const row = await screen.findByTestId('setting-live.pollSeconds');
    const input = within(row).getByRole('spinbutton');
    await user.clear(input);
    await user.type(input, '1');
    await user.click(within(row).getByRole('button', { name: 'Save' }));
    expect(await within(row).findByRole('alert')).toBeInTheDocument();
    expect(within(row).queryByText('Set here')).not.toBeInTheDocument();
  });
});

describe('History tab', () => {
  it('lists a change and needs a reason of at least 5 characters to go back', async () => {
    const user = userEvent.setup();
    const { unmount } = renderWithUser(<SettingsTab />, admin);
    const row = await screen.findByTestId('setting-approval.callHostAfterSeconds');
    const input = within(row).getByRole('spinbutton');
    await user.clear(input);
    await user.type(input, '50');
    await user.click(within(row).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByText('Set here')).toBeInTheDocument());
    unmount();

    renderWithUser(<HistoryTab />, admin);
    expect(await screen.findByText('approval.callHostAfterSeconds')).toBeInTheDocument();
    await user.click(screen.getByText('approval.callHostAfterSeconds'));
    await user.click(await screen.findByRole('button', { name: /Go back to this/ }));
    const dialog = await screen.findByRole('dialog');
    const confirm = within(dialog).getByRole('button', { name: 'Go back to this' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox'), 'abc');
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox'), 'def');
    expect(confirm).toBeEnabled();
  });
});

describe('Flows tab', () => {
  it('creates a flow, edits it and publishes the next version', async () => {
    const user = userEvent.setup();
    renderWithUser(<FlowsTab />, admin);
    await user.click(
      (await screen.findAllByRole('button', { name: /New flow/ }))[0] as HTMLElement,
    );
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Night flow');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('heading', { name: 'Night flow' })).toBeInTheDocument();
    // Turn "Can skip" on for the photo step, then publish.
    await user.click(screen.getByRole('switch', { name: /Can skip: Photo/ }));
    await user.click(screen.getByRole('button', { name: /Publish new version/ }));
    expect(
      await screen.findByText('Version 2'.replace('Version', 'Published: version')),
    ).toBeInTheDocument();
  });
});

describe('Lookups tab', () => {
  it('shows the purposes and adds an item', async () => {
    const user = userEvent.setup();
    renderWithUser(<LookupsTab />, admin);
    expect(await screen.findByText('MEETING')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Code' }), 'VIP_TOUR');
    await user.type(screen.getByRole('textbox', { name: 'Text shown' }), 'VIP tour');
    await user.click(screen.getByRole('button', { name: /Add item/ }));
    expect(await screen.findByText('VIP_TOUR')).toBeInTheDocument();
  });
});

describe('Labels tab', () => {
  it('renames a text and restores the built-in one', async () => {
    const user = userEvent.setup();
    renderWithUser(<LabelsTab />, admin);
    await user.type(
      await screen.findByRole('textbox', { name: 'Search text or key' }),
      'login.submit',
    );
    const box = await screen.findByRole('textbox', { name: /Your text: login.submit/ });
    await user.type(box, 'Guest');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Renamed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Use built-in text/ }));
    await waitFor(() => expect(screen.queryByText('Renamed')).not.toBeInTheDocument());
  });
});

describe('Badge designer', () => {
  it('shows the default template with a preview that uses the number format', async () => {
    renderWithUser(<BadgeTab />, admin);
    expect(await screen.findByRole('img', { name: /Badge preview/ })).toBeInTheDocument();
    expect(screen.getByText(/HQ-\d{6}-0007/)).toBeInTheDocument();
  });
});
