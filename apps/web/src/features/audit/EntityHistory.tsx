/**
 * @file features/audit/EntityHistory.tsx
 * @module web/features/audit
 *
 * The "History" of one configuration or people record (SYSTEM_DESIGN §11.7): who created and
 * changed a staff user, employee, site, gate, role, visitor type or watchlist entry, and when.
 * `WithHistory` wraps the body of an edit drawer: for a user with `audit.view`, and only for an
 * EXISTING record, it adds a second tab "History" (the entity's audit timeline from
 * `GET /audit/entity/:entity/:id`); everyone else gets the plain body, unchanged. The history tab
 * is only mounted when it is opened, so the timeline is not requested (and therefore not audited
 * as a view) unless the admin asks for it.
 * Governing permission: audit.view. Entity names are the audit `entity` values (`User`,
 * `Employee`, `Site`, `Gate`, `Role`, `VisitorType`, `WatchlistEntry`).
 */
import type { ReactNode } from 'react';
import { Tabs } from 'antd';
import { useCan } from '@/auth/authContext';
import { useLabels } from '@/i18n/labels';
import { AuditTimeline } from './AuditViews';

/** Audit entity names of the records that have a History tab. */
export type HistoryEntity =
  'User' | 'Employee' | 'Site' | 'Gate' | 'Role' | 'VisitorType' | 'WatchlistEntry';

/** Props of {@link WithHistory}. */
export interface WithHistoryProps {
  /** Audit entity type of the record. */
  entity: HistoryEntity;
  /** Record id; omit while creating (a new record has no history yet). */
  id?: string;
  /** The normal drawer body (the form). Stays mounted while History is shown, so nothing typed is lost. */
  children: ReactNode;
}

/**
 * Drawer body with an optional "History" tab.
 *
 * @param props - See {@link WithHistoryProps}.
 */
export function WithHistory({ entity, id, children }: WithHistoryProps) {
  const t = useLabels();
  const canSee = useCan('audit.view');
  if (!id || !canSee) return <>{children}</>;
  return (
    <Tabs
      items={[
        { key: 'details', label: t('history.tab.details'), children, forceRender: true },
        {
          key: 'history',
          label: t('history.tab'),
          children: <AuditTimeline entity={entity} id={id} />,
        },
      ]}
    />
  );
}
