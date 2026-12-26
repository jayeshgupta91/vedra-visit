/**
 * @file features/admin/VisitorTypeSettings.spec.tsx
 * @module web/features/admin
 *
 * The maximum stay of a visitor type can be switched off (ADR-065): the minutes field gives way
 * to a note, and the entered minutes come back when it is switched on again.
 */
import { afterEach, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import '@/i18n/screens';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { VisitorTypeSettings } from './VisitorTypeSettings';

afterEach(() => resetTestApi());

it('hides the minutes while the maximum stay is off and keeps their value', () => {
  renderWithUser(<VisitorTypeSettings onSaved={() => {}} />, userOf('ADMIN', MOCK_IDS.admin));
  fireEvent.change(screen.getByLabelText('Maximum stay (minutes)'), { target: { value: '90' } });
  const toggle = screen.getByRole('switch', { name: 'Limit the length of stay' });
  expect(toggle).toBeChecked();
  fireEvent.click(toggle);
  expect(screen.queryByLabelText('Maximum stay (minutes)')).not.toBeInTheDocument();
  expect(screen.getByText(/No time limit/)).toBeInTheDocument();
  fireEvent.click(toggle);
  expect(screen.getByLabelText('Maximum stay (minutes)')).toHaveValue('90');
});
