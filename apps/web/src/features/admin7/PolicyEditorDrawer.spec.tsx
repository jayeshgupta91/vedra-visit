/**
 * @file features/admin7/PolicyEditorDrawer.spec.tsx
 * @module web/features/admin7
 *
 * Saving a new approval policy whose visitor type link fails: saving again only repeats the link,
 * it does not create the policy a second time.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { PolicyEditorDrawer } from './PolicyEditorDrawer';

afterEach(resetTestApi);

describe('PolicyEditorDrawer retry', () => {
  it('does not create the policy twice when a type link failed', async () => {
    const user = userEvent.setup();
    const posts: string[] = [];
    let linkFails = true;
    const onSaved = vi.fn();
    renderWithUser(
      <PolicyEditorDrawer open onClose={() => undefined} onSaved={onSaved} />,
      userOf('ADMIN', MOCK_IDS.admin),
      '/',
      (mock) => (input, init) => {
        if (init?.method === 'POST' && input.endsWith('/admin/approval-policies')) {
          posts.push(input);
        }
        if (init?.method === 'PUT' && input.endsWith('/approval-policy') && linkFails) {
          linkFails = false;
          return Promise.reject(new TypeError('down'));
        }
        return mock(input, init);
      },
    );

    await user.type(await screen.findByRole('textbox', { name: 'Name' }), 'Night shift');
    await user.click(screen.getByRole('combobox', { name: /Visitor types/ }));
    await user.click(await screen.findByTitle(/Vendor/));
    await user.keyboard('{Escape}');

    /** Presses "Create policy" and confirms. */
    const create = async () => {
      // The drawer's button; a closing confirmation may still be on the page.
      await user.click(screen.getAllByRole('button', { name: 'Create policy' })[0] as HTMLElement);
      const body = await screen.findByText(/The policy starts at version 1/);
      const modal = body.closest('.ant-modal') as HTMLElement;
      await user.click(within(modal).getByRole('button', { name: 'Create policy' }));
    };
    await create();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await create();

    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
    expect(posts).toHaveLength(1);
  });
});
