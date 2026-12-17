/**
 * @file components/ResponsiveList.spec.tsx
 *
 * ResponsiveList and ChoiceFilter: table on desktop, cards on a phone (tappable, keyboard
 * operable, "Show more" paging), Segmented vs Select. jsdom has no layout, so the viewport is
 * faked with `setMobileViewport`.
 */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setMobileViewport } from '@/test/viewport';
import { ChoiceFilter } from './ChoiceFilter';
import { ResponsiveList } from './ResponsiveList';

interface Row {
  id: string;
  name: string;
}
const ROWS: Row[] = Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, name: `Person ${i}` }));

function list(extra: Partial<Parameters<typeof ResponsiveList<Row>>[0]> = {}) {
  return (
    <ResponsiveList<Row>
      rows={ROWS}
      loading={false}
      emptyText="Nothing here"
      columns={[{ title: 'Name', dataIndex: 'name' }]}
      renderCard={(r) => <span>{`card ${r.name}`}</span>}
      {...extra}
    />
  );
}

afterEach(() => setMobileViewport(false));

describe('ResponsiveList', () => {
  it('renders a table on a wide screen', () => {
    render(list());
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.queryByText('card Person 0')).toBeNull();
  });

  it('renders one card per row on a phone and opens a row by tap and by keyboard', async () => {
    setMobileViewport(true);
    const onRowClick = vi.fn();
    render(list({ onRowClick, rowLabel: (r) => `Open ${r.name}` }));
    expect(screen.queryByRole('table')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Open Person 1' }));
    expect(onRowClick).toHaveBeenCalledWith(ROWS[1]);
    screen.getByRole('button', { name: 'Open Person 2' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(onRowClick).toHaveBeenLastCalledWith(ROWS[2]);
  });

  it('pages the cards with a Show more button', async () => {
    setMobileViewport(true);
    render(list({ pageSize: 2 }));
    expect(screen.getAllByText(/^card Person/)).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getAllByText(/^card Person/)).toHaveLength(4);
  });

  it('shows the empty text on a phone', () => {
    setMobileViewport(true);
    render(list({ rows: [] }));
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
  });
});

describe('ChoiceFilter', () => {
  const options = [
    { value: 'a', label: 'Alpha' },
    { value: 'b', label: 'Beta' },
  ];

  it('is a Segmented control on a wide screen', async () => {
    const onChange = vi.fn();
    render(<ChoiceFilter label="Status" value="a" onChange={onChange} options={options} />);
    await userEvent.click(screen.getByText('Beta'));
    expect(onChange).toHaveBeenCalledWith('b');
  });

  it('is a Select on a phone', () => {
    setMobileViewport(true);
    render(<ChoiceFilter label="Status" value="a" onChange={() => undefined} options={options} />);
    const select = screen.getByRole('combobox', { name: 'Status' });
    expect(within(select.closest('.ant-select') as HTMLElement).getByText('Alpha')).toBeVisible();
  });
});
