/**
 * @file components/ResponsiveList.tsx
 * @module web/components
 *
 * The one "table on desktop, cards on a phone" component of the admin and audit screens.
 * Wide screens (>= 768 px) get an Ant Design `Table` (horizontal scroll inside its own wrapper as
 * a last resort); phones get one `Card` per row whose body the screen supplies, with the same
 * skeleton / empty / error states in both modes. A card can be made tappable (`onRowClick`, e.g.
 * open a drawer) and then behaves as a button for keyboard and screen-reader users (a table row
 * opens with Enter). Paging is either local (`pageSize`, all rows given) or done by the server
 * (`paging`, the rows given are one page).
 * Governing permission: whatever the screen that uses it requires.
 */
import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button, Card, Flex, Pagination, Skeleton, Table } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useLabels } from '@/i18n/labels';
import { EmptyState, type EmptyStateAction } from './EmptyState';
import { ErrorState } from './ErrorState';
import { useIsMobile } from '@/lib/useMediaQuery';

/** Paging done by the server: the rows given to the list are already one page. */
export interface ServerPaging {
  page: number;
  pageSize: number;
  /** Rows in all pages. */
  total: number;
  /** Rows-per-page choices. */
  sizes: readonly number[];
  onChange: (page: number, pageSize: number) => void;
  /** "1 to 25 of 340", shown beside the pager. */
  summary: (from: number, to: number, total: number) => string;
}

/** Props of {@link ResponsiveList}. */
export interface ResponsiveListProps<T extends { id: string }> {
  rows: readonly T[] | undefined;
  /** Table columns (wide screens). */
  columns: ColumnsType<T>;
  /** Card body (phones). */
  renderCard: (row: T) => ReactNode;
  loading: boolean;
  /** The error of the failed request (shown as a plain-language message, ADR-028). */
  error?: unknown;
  /** Refetch: shows "Try again" in the error state. */
  onRetry?: () => void;
  /** What an empty list says ("No staff logins yet."). */
  emptyText: string;
  /** Optional second line of the empty state. */
  emptyHint?: string;
  /** Optional single next step of the empty state ("Add user"). */
  emptyAction?: EmptyStateAction;
  /** Makes a row (table row or card) clickable. */
  onRowClick?: (row: T) => void;
  /** Accessible name of a clickable card, e.g. "Open record". */
  rowLabel?: (row: T) => string;
  /** Rows per page: table pagination on wide screens, a "Show more" button on a phone. */
  pageSize?: number;
  /** Minimum table width in px before it scrolls sideways (default 960). */
  scrollX?: number;
  /** Draws the wide-screen table inside a bordered card (admin screens; guard screens stay bare). */
  framed?: boolean;
  /** Server-side paging (instead of `pageSize`). */
  paging?: ServerPaging;
}

/** Table on wide screens, cards on phones; one place for loading, error and empty states. */
export function ResponsiveList<T extends { id: string }>({
  rows,
  columns,
  renderCard,
  loading,
  error,
  onRetry,
  emptyText,
  emptyHint,
  emptyAction,
  onRowClick,
  rowLabel,
  scrollX = 960,
  pageSize,
  framed = false,
  paging,
}: ResponsiveListProps<T>) {
  const t = useLabels();
  const mobile = useIsMobile();
  const [shown, setShown] = useState(pageSize ?? Infinity);

  const empty = <EmptyState title={emptyText} description={emptyHint} action={emptyAction} />;
  if (error !== undefined && error !== null && !rows) {
    return <ErrorState error={error} onRetry={onRetry} />;
  }
  if (loading && !rows) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (!mobile) {
    const table = (
      <Table<T>
        rowKey="id"
        size="middle"
        loading={loading}
        dataSource={rows ? [...rows] : []}
        columns={columns}
        pagination={
          paging
            ? {
                current: paging.page,
                pageSize: paging.pageSize,
                total: paging.total,
                onChange: paging.onChange,
                showSizeChanger: true,
                pageSizeOptions: [...paging.sizes],
                showTotal: (total, [from, to]) => paging.summary(from, to, total),
                style: framed ? { margin: '12px 16px' } : undefined,
              }
            : pageSize
              ? {
                  pageSize,
                  hideOnSinglePage: true,
                  showSizeChanger: false,
                  // Inside a frame the pager needs side padding to line up with the cells.
                  style: framed ? { margin: '12px 16px' } : undefined,
                }
              : false
        }
        scroll={{ x: scrollX }}
        locale={{ emptyText: empty }}
        onRow={
          onRowClick
            ? (row) => ({
                onClick: () => onRowClick(row),
                style: { cursor: 'pointer' },
                tabIndex: 0,
                onKeyDown: (e: KeyboardEvent) => {
                  // Only the row itself: Enter on a link inside it belongs to the link.
                  if (e.target === e.currentTarget && e.key === 'Enter') {
                    e.preventDefault();
                    onRowClick(row);
                  }
                },
              })
            : undefined
        }
      />
    );
    return framed ? (
      <Card
        styles={{ body: { padding: 0 } }}
        // Its own stacking level, so a fixed table column cannot cover the app's sticky header.
        style={{ overflow: 'hidden', position: 'relative', zIndex: 0 }}
      >
        {table}
      </Card>
    ) : (
      table
    );
  }
  if (!rows || rows.length === 0) return empty;
  return (
    <Flex vertical gap={12} aria-busy={loading} style={loading ? { opacity: 0.6 } : undefined}>
      {rows.slice(0, shown).map((row) => {
        const open = onRowClick ? () => onRowClick(row) : undefined;
        return (
          <Card
            key={row.id}
            size="small"
            className="eg-list-card"
            hoverable={!!open}
            onClick={open}
            // A clickable card is a button for keyboard and screen-reader users.
            role={open ? 'button' : undefined}
            tabIndex={open ? 0 : undefined}
            aria-label={open && rowLabel ? rowLabel(row) : undefined}
            onKeyDown={
              open
                ? (e: KeyboardEvent) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      open();
                    }
                  }
                : undefined
            }
          >
            {renderCard(row)}
          </Card>
        );
      })}
      {pageSize && rows.length > shown && (
        <Button size="large" block onClick={() => setShown((n) => n + pageSize)}>
          {t('common.showMore')}
        </Button>
      )}
      {paging && (
        <Flex vertical gap={8} align="center">
          <span>
            {paging.summary(
              (paging.page - 1) * paging.pageSize + 1,
              (paging.page - 1) * paging.pageSize + rows.length,
              paging.total,
            )}
          </span>
          <Pagination
            current={paging.page}
            pageSize={paging.pageSize}
            total={paging.total}
            pageSizeOptions={[...paging.sizes]}
            showSizeChanger
            showLessItems
            responsive={false}
            onChange={paging.onChange}
          />
        </Flex>
      )}
    </Flex>
  );
}
