/**
 * @file features/admin7/Admin7Screens.spec.tsx
 * @module web/features/admin7
 *
 * Component tests of the Step 5-7 admin screens against the in-app mock API (same contract as the
 * real API): approval policy list, editor warning and publish, notification rules / channels /
 * message text rules, presets with a dry-run plan, a bad import file, background jobs and saved
 * reports.
 */
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { resetAdmin7Mock } from '@/api/mock/mockAdmin7';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import ApprovalPoliciesTab from './ApprovalPoliciesTab';
import { ChannelsPanel } from './ChannelsPanel';
import { JobsView } from './JobsView';
import { NotificationRulesPanel } from './NotificationRulesPanel';
import PresetsTab from './PresetsTab';
import { SavedReportsBar } from './SavedReportsBar';
import { TemplatesPanel } from './TemplatesPanel';

const admin = userOf('ADMIN', MOCK_IDS.admin);

/** Returns list[index] or fails the test; keeps strict index access happy without casts. */
function nth<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new Error(`Expected an element at index ${index}`);
  return item;
}

afterEach(() => {
  localStorage.clear();
  resetAdmin7Mock();
  resetTestApi();
});

describe('Approval policies tab', () => {
  it('lists the policies, warns that a role cannot approve, and publishes a new version after confirming', async () => {
    const user = userEvent.setup();
    renderWithUser(<ApprovalPoliciesTab />, admin);
    expect(await screen.findByText('Host approval')).toBeInTheDocument();
    const row = (await screen.findAllByText('Restricted floor (two steps)'))[0];
    expect(row).toBeInTheDocument();

    // Edit the two-step policy: its security step names a role without approval.decide.
    const editButtons = await screen.findAllByRole('button', { name: 'Edit' });
    await user.click(nth(editButtons, 1));
    expect(
      await screen.findByText(/These roles cannot approve: SECURITY_ADMIN/),
    ).toBeInTheDocument();

    // Nothing changed yet: publishing is disabled.
    expect(screen.getByRole('button', { name: 'Publish version 2' })).toBeDisabled();
    const name = screen.getByDisplayValue('Restricted floor (two steps)');
    await user.clear(name);
    await user.type(name, 'Restricted floor');
    await user.click(screen.getByRole('button', { name: 'Publish version 2' }));

    // The confirmation says what a publish does; confirm it.
    const body = await screen.findByText(/keep the version they started with/);
    const modal = body.closest('.ant-modal') as HTMLElement;
    await user.click(within(modal).getByRole('button', { name: 'Publish version 2' }));
    expect(await screen.findByText('"Restricted floor" saved as version 2.')).toBeInTheDocument();
  });

  it('asks before switching a policy off', async () => {
    const user = userEvent.setup();
    renderWithUser(<ApprovalPoliciesTab />, admin);
    const toggles = await screen.findAllByRole('switch', { name: /Host approval: On/ });
    await user.click(nth(toggles, 0));
    expect(await screen.findByText('Switch off "Host approval"?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('Policy switched off.')).toBeInTheDocument();
  });
});

describe('Notification screens', () => {
  it('lists rules with the ladder in plain words', async () => {
    renderWithUser(<NotificationRulesPanel />, admin);
    expect(await screen.findAllByText('Ask the host')).not.toHaveLength(0);
    expect(
      (await screen.findAllByText(/At once: Push notification \+ In-app inbox/))[0],
    ).toBeInTheDocument();
  });

  it('marks channels without a delivery adapter as not available yet', async () => {
    renderWithUser(<ChannelsPanel />, admin);
    expect(await screen.findByText('Email')).toBeInTheDocument();
    expect((await screen.findAllByText('Not available yet')).length).toBeGreaterThanOrEqual(4);
  });

  it('refuses placeholders the server does not allow', async () => {
    const user = userEvent.setup();
    renderWithUser(<TemplatesPanel />, admin);
    const title = await screen.findByDisplayValue('Visitor waiting at {{gate}}');
    await user.type(title, ' {{{{visitorName}}');
    expect(await screen.findByText(/Not allowed: visitorName/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  });
});

describe('Presets and import', () => {
  it('previews a preset, applies it, and then has nothing left to apply', async () => {
    const user = userEvent.setup();
    renderWithUser(<PresetsTab />, admin);
    // Choose the card by name: the order of the cards is not what this test is about.
    const preview = async () => {
      const card = (await screen.findByText('Corporate office')).closest(
        '.ant-card',
      ) as HTMLElement;
      await user.click(within(card).getByRole('button', { name: 'Preview changes' }));
    };
    await preview();
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText('Would be added')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Apply these changes' }));
    expect(await screen.findByText(/Applied: \d+ added, \d+ changed\./)).toBeInTheDocument();

    // A second preview of the same preset changes nothing.
    // Start over on a fresh screen (the first dialog animates out slowly in jsdom); the mock
    // state is kept in localStorage, so the applied preset is still there.
    cleanup();
    renderWithUser(<PresetsTab />, admin);
    await preview();
    expect((await screen.findAllByText(/nothing to apply/)).length).toBeGreaterThan(0);
    // The closing dialog of the first apply may still be animating out: the newest button is ours.
    const applyButtons = screen.getAllByRole('button', { name: 'Apply these changes' });
    expect(applyButtons[applyButtons.length - 1]).toBeDisabled();
  });

  it('shows what is wrong with a file the server refuses, and says import never deletes', async () => {
    const user = userEvent.setup();
    renderWithUser(<PresetsTab />, admin);
    expect(screen.getByText(/never deletes anything you already have/)).toBeInTheDocument();
    const input = screen.getByTestId<HTMLInputElement>('bundle-file');
    const bad = new File([JSON.stringify({ format: 'nope', version: 1 })], 'bad.json', {
      type: 'application/json',
    });
    await user.upload(input, bad);
    expect(await screen.findByText('The file is not a valid configuration.')).toBeInTheDocument();
    expect(screen.getByText(/format/)).toBeInTheDocument();
  });

  it('refuses a file that is not JSON before calling the server', async () => {
    const user = userEvent.setup();
    renderWithUser(<PresetsTab />, admin);
    const input = screen.getByTestId<HTMLInputElement>('bundle-file');
    await user.upload(input, new File(['not json'], 'x.json', { type: 'application/json' }));
    expect(await screen.findByText(/not valid JSON/)).toBeInTheDocument();
  });
});

describe('Background jobs', () => {
  it('shows the scheduler, and runs a job after confirming', async () => {
    const user = userEvent.setup();
    renderWithUser(<JobsView />, admin);
    expect(
      await screen.findByText(/The scheduler is running\. It looks for work every 5 seconds\./),
    ).toBeInTheDocument();
    const runButtons = screen.getAllByRole('button', { name: /Run now/ });
    await user.click(nth(runButtons, 0));
    // The popconfirm repeats the button name; the last one confirms.
    const confirm = await screen.findAllByRole('button', { name: /Run now/ });
    await user.click(nth(confirm, confirm.length - 1));
    expect(await screen.findByText('Queued. It starts within a few seconds.')).toBeInTheDocument();
  });
});

describe('Saved reports', () => {
  it('saves the current view under a name and offers it again', async () => {
    const user = userEvent.setup();
    renderWithUser(
      <SavedReportsBar
        view={{ range: '7', from: '2026-12-12', to: '2026-12-18' }}
        valid
        onApply={() => undefined}
      />,
      admin,
    );
    await user.click(await screen.findByRole('button', { name: /Save this view/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'Weekly');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('"Weekly" saved.')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Rename or share/ })).toBeInTheDocument(),
    );
  });

  it('hides the organisation-wide switch without config.manage', async () => {
    const user = userEvent.setup();
    renderWithUser(
      <SavedReportsBar
        view={{ range: '30', from: '2026-11-19', to: '2026-12-18' }}
        valid
        onApply={() => undefined}
      />,
      userOf('SECURITY_ADMIN', MOCK_IDS.security),
    );
    await user.click(await screen.findByRole('button', { name: /Save this view/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByText('Everyone in the organisation')).not.toBeInTheDocument();
    expect(within(dialog).getByText(/Share with other people/)).toBeInTheDocument();
  });
});
