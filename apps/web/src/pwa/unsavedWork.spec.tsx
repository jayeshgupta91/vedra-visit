/**
 * @file pwa/unsavedWork.spec.tsx
 * @module web/pwa
 *
 * Editors and dialogs report unsaved input (so the automatic reload of idleUpdate.ts waits), only
 * while there really is some.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import LabelsTab from '@/features/studio/LabelsTab';
import LookupsTab from '@/features/studio/LookupsTab';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { useAnyFormInProgress, useUnsavedChanges } from './busy';

const admin = userOf('ADMIN', MOCK_IDS.admin);

afterEach(resetTestApi);

/** Shows whether anything on the page holds unsaved work. */
function Probe() {
  return <output data-testid="busy">{useAnyFormInProgress() ? 'busy' : 'idle'}</output>;
}

const busy = () => screen.getByTestId('busy').textContent;

describe('useUnsavedChanges', () => {
  function Form({ values, saved }: { values: unknown; saved?: unknown }) {
    useUnsavedChanges(values, saved);
    return null;
  }
  const page = (values: unknown, saved?: unknown) => (
    <>
      <Form values={values} saved={saved} />
      <Probe />
    </>
  );

  it('is busy only while the values differ from the ones the form opened with', () => {
    const view = render(page({ name: 'a' }));
    expect(busy()).toBe('idle');
    view.rerender(page({ name: 'b' }));
    expect(busy()).toBe('busy');
    view.rerender(page({ name: 'a' }));
    expect(busy()).toBe('idle');
  });

  it('compares with the saved values when they are given', () => {
    const view = render(page({ name: 'b' }, { name: 'a' }));
    expect(busy()).toBe('busy');
    view.rerender(page({ name: 'b' }, { name: 'b' }));
    expect(busy()).toBe('idle');
  });
});

describe('studio editors', () => {
  it('a renamed label is unsaved work until it is saved', async () => {
    const user = userEvent.setup();
    renderWithUser(
      <>
        <LabelsTab />
        <Probe />
      </>,
      admin,
    );
    await user.type(
      await screen.findByRole('textbox', { name: 'Search text or key' }),
      'login.submit',
    );
    const box = await screen.findByRole('textbox', { name: /Your text: login.submit/ });
    expect(busy()).toBe('idle');

    await user.type(box, 'Guest');
    expect(busy()).toBe('busy');

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(busy()).toBe('idle'));
  });

  it('a half-typed lookup item is unsaved work until it is added', async () => {
    const user = userEvent.setup();
    renderWithUser(
      <>
        <LookupsTab />
        <Probe />
      </>,
      admin,
    );
    expect(await screen.findByText('MEETING')).toBeInTheDocument();
    expect(busy()).toBe('idle');

    await user.type(screen.getByRole('textbox', { name: 'Code' }), 'VIP_TOUR');
    expect(busy()).toBe('busy');

    await user.type(screen.getByRole('textbox', { name: 'Text shown' }), 'VIP tour');
    await user.click(screen.getByRole('button', { name: /Add item/ }));
    await waitFor(() => expect(busy()).toBe('idle'));
  });
});
