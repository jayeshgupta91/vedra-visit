/**
 * @file pages/guard/CheckInPage.tsx
 * @module web/pages/guard
 *
 * Guard check-in: loads what the flow needs (the active visitor types with their published forms
 * and the visitor-identifier setting) and hands over to the `FlowRunner`
 * (`checkin/FlowRunner.tsx`), which runs the check-in flow configured in Config Studio:
 * identifier → type → photo → details → host + purpose → review and consent → submit, or whatever
 * the admin made of it. A repeat visitor takes the "Same as last time" shortcut straight to the
 * review screen (about 3 taps after the number). The result opens `/guard/visit/:id`, which shows
 * the badge or the waiting-for-host screen.
 *
 * Config: the visitor types and their forms (`GET /visitor-types`) drive the type cards, the form
 * and the consent text; the form version is sent back so the API can refuse a stale form (409
 * FORM_OUTDATED), in which case the runner reloads the types and returns to the details step.
 * Governing permission: visit.checkin (route).
 */
import { useState } from 'react';
import { Alert, Button, Skeleton } from 'antd';
import { CalendarOutlined } from '@ant-design/icons';
import { Link, useSearchParams } from 'react-router';
import {
  DEFAULT_VISITOR_IDENTIFIER,
  type ExpectedVisit,
  type VisitorType,
} from '@entrygate/shared';
import { ErrorState } from '@/components/ErrorState';
import { PageHeader } from '@/components/PageHeader';
import { useExpectedVisits } from '@/api/invites';
import { useVisitorIdentifierConfig, useVisitorTypes } from '@/api/visits';
import { useConfig } from '@/config/appConfig';
import { useLabels } from '@/i18n/labels';
import { CHECKIN_MAX_WIDTH } from './checkin/useCheckinLayout';
import { FlowRunner } from './checkin/FlowRunner';

/**
 * The check-in page. With `?invite=<visitId>&date=&site=` (from the expected list, or "Use invite"
 * on the number screen, ADR-056) it loads that
 * invited person and starts the flow pre-filled (ADR-039); the person is kept from the first load,
 * so a list refresh during the check-in cannot pull the flow away.
 */
export default function CheckInPage() {
  const t = useLabels();
  const { inviteEnabled } = useConfig();
  const [params] = useSearchParams();
  const inviteId = params.get('invite');
  const expected = useExpectedVisits(
    { siteId: params.get('site') ?? undefined, date: params.get('date') ?? undefined },
    !!inviteId,
  );
  const [snapshot, setSnapshot] = useState<ExpectedVisit | null>(null);
  // Same page, another URL (Back from an invite opened on the number screen, ADR-056): drop it.
  if (snapshot && snapshot.visitId !== inviteId) setSnapshot(null);
  const found = expected.data?.items.find((i) => i.visitId === inviteId);
  // Remembered during render (not an effect): the first copy that may arrive is the one we use.
  if (found && found.canArrive && !snapshot) setSnapshot(found);
  const typesQuery = useVisitorTypes();
  const identifierQuery = useVisitorIdentifierConfig();
  // Until (or unless) the setting loads, fall back to the original mobile-number behaviour.
  const cfg = identifierQuery.data ?? DEFAULT_VISITOR_IDENTIFIER;
  const types: readonly VisitorType[] = typesQuery.data ?? [];

  if (inviteId && !snapshot) {
    if (expected.isError && !expected.data) {
      return (
        <ErrorState
          error={expected.error}
          retrying={expected.isFetching}
          onRetry={() => void expected.refetch()}
        />
      );
    }
    if (expected.data) {
      return (
        <Alert
          type="warning"
          showIcon
          title={found ? t('inv.arrive.cannot') : t('inv.arrive.gone')}
          action={
            <Link to="/guard/expected">
              <Button size="large">{t('inv.arrive.backToList')}</Button>
            </Link>
          }
        />
      );
    }
    return (
      <div style={{ maxWidth: CHECKIN_MAX_WIDTH, margin: '0 auto' }} aria-busy="true">
        <Skeleton active paragraph={{ rows: 6 }} title={false} />
      </div>
    );
  }
  if (typesQuery.isLoading || identifierQuery.isLoading) {
    return (
      <div style={{ maxWidth: CHECKIN_MAX_WIDTH, margin: '0 auto' }}>
        <Skeleton active paragraph={{ rows: 6 }} />
      </div>
    );
  }
  // Only without data: a failed background refetch must not throw away a check-in in progress.
  if (typesQuery.isError && !typesQuery.data) {
    return (
      <ErrorState
        error={typesQuery.error}
        retrying={typesQuery.isFetching}
        onRetry={() => void typesQuery.refetch()}
      />
    );
  }
  return (
    <>
      <div style={{ maxWidth: CHECKIN_MAX_WIDTH, margin: '0 auto' }}>
        <PageHeader
          size="large"
          title={t('nav.guard.checkIn')}
          description={t('guard.checkIn.desc')}
          actions={
            inviteEnabled && !snapshot ? (
              <Link to="/guard/expected">
                <Button icon={<CalendarOutlined />}>{t('inv.guard.link')}</Button>
              </Link>
            ) : undefined
          }
        />
      </div>
      {/* Keyed: switching between a walk-in and an invite (same page, ADR-056) starts afresh. */}
      <FlowRunner
        key={snapshot?.visitId ?? 'walk-in'}
        types={types}
        cfg={cfg}
        invite={snapshot ?? undefined}
      />
    </>
  );
}
