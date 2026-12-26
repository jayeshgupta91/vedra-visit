/**
 * @file features/studio/BadgeTab.spec.tsx
 * @module web/features/studio
 *
 * The badge designer keeps unsaved edits when the server list changes, says "Saved" after a new
 * version, names the colour it cannot show and warns about a field no form has.
 */
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { BadgeTemplate } from '@entrygate/shared';
import { apiRequest } from '@/api/client';
import { createQueryClient } from '@/api/queryClient';
import { useAnyFormInProgress } from '@/pwa/busy';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import BadgeTab from './BadgeTab';

const admin = userOf('ADMIN', MOCK_IDS.admin);

afterEach(resetTestApi);

function Probe() {
  return <output data-testid="busy">{useAnyFormInProgress() ? 'busy' : 'idle'}</output>;
}

async function open() {
  const client = createQueryClient();
  renderWithUser(
    <>
      <BadgeTab />
      <Probe />
    </>,
    admin,
    '/',
    undefined,
    client,
  );
  const name = await screen.findByRole('textbox', { name: 'Template name' });
  return { client, name };
}

describe('BadgeTab editing', () => {
  it('keeps unsaved edits when another save makes a new version', async () => {
    const { client, name } = await open();
    await userEvent.type(name, ' draft');
    const typed = (name as HTMLInputElement).value;
    expect(screen.getByTestId('busy')).toHaveTextContent('busy');

    // Somebody else saves the same template; the list is then refetched.
    const { items } = await apiRequest<{ items: BadgeTemplate[] }>('/admin/badge-templates');
    const first = items[0] as BadgeTemplate;
    await apiRequest(`/admin/badge-templates/${first.id}`, {
      method: 'PUT',
      body: {
        name: 'Changed elsewhere',
        paper: first.paper,
        copies: first.copies,
        definition: first.definition,
      },
    });
    await act(() => client.refetchQueries());

    expect(await screen.findByText(`v${first.version + 1}`)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Template name' })).toHaveValue(typed);
  });

  it('says it saved, and is then no longer unsaved work', async () => {
    const { name } = await open();
    await userEvent.type(name, ' 2');

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/saved.*version|version.*saved/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('busy')).toHaveTextContent('idle'));
  });

  it('says that an unset accent is the visitor type’s colour, and flags an unknown field', async () => {
    await open();
    expect(screen.getByText("Accent (visitor type's colour)")).toBeInTheDocument();
    const field = screen.getByRole('textbox', { name: 'Form field key' });
    expect(screen.queryByText(/nothing will print here/)).not.toBeInTheDocument();

    await userEvent.type(field, 'x');

    expect(await screen.findByText(/nothing will print here/)).toBeInTheDocument();
  });
});
