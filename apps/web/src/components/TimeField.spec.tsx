/**
 * @file components/TimeField.spec.tsx
 * @module web/components
 *
 * The common time format (`i18n.timeFormat`, ADR-063) on the web: the time input shows and accepts
 * both formats while its value stays `HH:mm`, and texts already on screen follow a changed setting.
 */
import { useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { clearSnapshot, setSnapshotState } from '@/config/snapshotStore';
import { LabelProvider } from '@/i18n/LabelProvider';
import { useLabels } from '@/i18n/labels';
import { formatDateTime, formatHourOfDay, formatTime } from '@/lib/format';
import { TimeField } from './TimeField';

/** Loads a snapshot with the given time format, as ConfigSync does. */
function setFormat(format: string): void {
  setSnapshotState({
    snapshot: {
      version: 1,
      scope: { siteId: null, gateId: null, roleCode: 'ADMIN' },
      values: { 'i18n.timeFormat': format },
      visitorTypeValues: {},
      labels: {},
      lookups: [],
    },
    etag: null,
    userId: 'u1',
    gateId: null,
  });
}

/** A form with one time and a button, showing the stored value. */
function Harness() {
  const [value, setValue] = useState('14:35');
  return (
    <>
      <TimeField aria-label="From" value={value} onChange={setValue} />
      <output>{value}</output>
      <button type="button">Save</button>
    </>
  );
}

afterEach(() => act(() => clearSnapshot()));

describe('TimeField', () => {
  it('shows 12-hour time by default and keeps the value as HH:mm', async () => {
    render(<Harness />);
    const input = screen.getByLabelText('From');
    expect(input).toHaveValue('02:35 pm');
    await userEvent.clear(input);
    await userEvent.type(input, '9:05 pm');
    await userEvent.click(screen.getByText('Save'));
    expect(screen.getByRole('status')).toHaveTextContent('21:05');
    expect(input).toHaveValue('09:05 pm');
  });

  it('shows and accepts 24-hour time when configured', async () => {
    setFormat('24h');
    render(<Harness />);
    const input = screen.getByLabelText('From');
    expect(input).toHaveValue('14:35');
    await userEvent.clear(input);
    await userEvent.type(input, '08:10');
    await userEvent.click(screen.getByText('Save'));
    expect(screen.getByRole('status')).toHaveTextContent('08:10');
  });
});

describe('times on screen', () => {
  function Text() {
    useLabels();
    return <p>{formatDateTime('2026-12-17T09:05:00Z')}</p>;
  }

  it('follow the setting at once, without a reload', () => {
    render(
      <LabelProvider>
        <Text />
      </LabelProvider>,
    );
    expect(screen.getByText('17 Dec 2026, 02:35 pm')).toBeInTheDocument();
    act(() => setFormat('24h'));
    expect(screen.getByText('17 Dec 2026, 14:35')).toBeInTheDocument();
    expect(formatTime('2026-12-17T18:30:00Z')).toBe('00:00');
    expect(formatHourOfDay(14)).toBe('14');
  });
});
