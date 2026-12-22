/**
 * @file pages/guard/ExpectedPage.tsx
 * @module web/pages/guard
 *
 * Guard: "Expected today" (`/guard/expected`, ADR-038, ADR-039). The people hosts pre-invited for a
 * day at the gate's site, from `GET /visits/expected`: name, mobile, company, type, host, purpose,
 * the host's note, the expected window and an arrival tag (too early / early / on time / late /
 * missed). Search (name, mobile, company, host), a date switch (default today) and a site select
 * when the guard has several sites. Tapping "Check in" on a person who can arrive opens the normal
 * check-in flow pre-filled from the invite (`/guard/check-in?invite=<visitId>`). Too early or missed
 * shows when the invite opens or closed, with a walk-in link. "No approval needed: pre-invited"
 * shows when the invite skips approval. The list refreshes by itself (SSE `invite.updated` and
 * polling). Tablet first; cards wrap to the width and are capped at 1240 px like check-in.
 * Config: `invite.*` (server decides per person: `arrival`, `canArrive`, `autoApprove`).
 * The card shows `mobile ?? mobileMasked`: the API masks the number itself for users without
 * `visitor.mobile_view` (ADR-049, ADR-053: guards never receive it); the invite check-in sends no
 * number and the server uses the invite's.
 * Governing permission: visit.checkin (route).
 */
import { useEffect, useState } from 'react';
import { Alert, Button, Card, Flex, Input, Select, Skeleton, Tag, Typography, theme } from 'antd';
import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  FormOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import { Link, useNavigate } from 'react-router';
import type { ExpectedVisit } from '@entrygate/shared';
import { useExpectedVisits } from '@/api/invites';
import { useGates, useStoredGateId } from '@/api/gate';
import { useAuth } from '@/auth/authContext';
import { ChoiceFilter } from '@/components/ChoiceFilter';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { FilterBar, PageHeader } from '@/components/PageHeader';
import { TypeTag } from '@/components/VisitTags';
import {
  addDays,
  ARRIVAL_TAG,
  fmtTime,
  fmtWindow,
  localDate,
} from '@/features/invites/inviteFormat';
import { useLabels } from '@/i18n/labels';
import { CHECKIN_MAX_WIDTH } from './checkin/useCheckinLayout';

type Filter = 'waiting' | 'arrived' | 'all';

/** One expected person. */
function ExpectedCard({ item, onCheckIn }: { item: ExpectedVisit; onCheckIn: () => void }) {
  const t = useLabels();
  const { token } = theme.useToken();
  const tag = ARRIVAL_TAG[item.arrival];
  const arrived = item.state === 'ARRIVED';
  return (
    <Card styles={{ body: { padding: 20 } }} data-testid="expected-card" style={{ height: '100%' }}>
      <Flex vertical gap={8}>
        <Flex justify="space-between" align="start" gap={8}>
          <Flex vertical style={{ minWidth: 0 }}>
            <Typography.Text strong style={{ fontSize: 22, lineHeight: 1.25 }}>
              {item.name}
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 16 }}>
              {item.mobile ?? item.mobileMasked}
              {item.company ? ` · ${item.company}` : ''}
            </Typography.Text>
          </Flex>
          {arrived ? (
            <Tag color="green" icon={<CheckCircleOutlined />} style={{ margin: 0, fontSize: 14 }}>
              {t('inv.state.ARRIVED')}
            </Tag>
          ) : (
            <Tag
              color={tag.color}
              icon={<ClockCircleOutlined />}
              style={{ margin: 0, fontSize: 14 }}
            >
              {t(tag.key)}
            </Tag>
          )}
        </Flex>
        <Flex gap={8} wrap align="center">
          <TypeTag type={item.visitorType} />
          <Typography.Text>{item.purpose}</Typography.Text>
        </Flex>
        <Typography.Text>
          {t('inv.guard.host', {
            name: item.host.department
              ? `${item.host.name} (${item.host.department})`
              : item.host.name,
          })}
        </Typography.Text>
        <Typography.Text type="secondary">
          {t('inv.guard.expectedAt', {
            window: fmtWindow(item.expectedFrom, item.expectedTo, t('inv.anyTime')),
          })}
        </Typography.Text>
        {item.note && (
          <Alert
            type="warning"
            showIcon
            title={t('inv.guard.note')}
            description={item.note}
            style={{ padding: '8px 12px' }}
          />
        )}
        {!arrived && item.canArrive && (
          <>
            <Typography.Text
              style={{ color: item.autoApprove ? token.colorSuccess : undefined }}
              strong={item.autoApprove}
            >
              {item.autoApprove ? <CheckCircleOutlined /> : null}{' '}
              {item.autoApprove ? t('inv.guard.noApproval') : t('inv.guard.needsApproval')}
            </Typography.Text>
            <Button
              type="primary"
              size="large"
              icon={<FormOutlined />}
              block
              style={{ minHeight: 64, fontSize: 20 }}
              onClick={onCheckIn}
              aria-label={`${t('inv.guard.checkin')}: ${item.name}`}
            >
              {t('inv.guard.checkin')}
            </Button>
          </>
        )}
        {!arrived && !item.canArrive && item.state === 'INVITED' && (
          <>
            <Typography.Text strong>
              {item.arrival === 'TOO_EARLY'
                ? t('inv.guard.opensAt', { time: fmtTime(item.arrivalOpensAt) })
                : t('inv.guard.closedAt', { time: fmtTime(item.arrivalClosesAt) })}
            </Typography.Text>
            <Link to="/guard/check-in">
              <Button size="large" block style={{ minHeight: 48 }}>
                {t('inv.guard.walkinInstead')}
              </Button>
            </Link>
          </>
        )}
        {arrived && (
          <Flex justify="space-between" align="center" gap={8} wrap>
            <Typography.Text>
              {item.badgeNo ? t('inv.guard.badge', { badge: item.badgeNo }) : ''}
              {item.checkInAt ? ` · ${fmtTime(item.checkInAt)}` : ''}
            </Typography.Text>
            <Link to={`/guard/visit/${item.visitId}`}>
              <Button size="large" style={{ minHeight: 48 }}>
                {t('inv.guard.openVisit')}
              </Button>
            </Link>
          </Flex>
        )}
      </Flex>
    </Card>
  );
}

/** The expected-visitors page. */
export default function ExpectedPage() {
  const t = useLabels();
  const navigate = useNavigate();
  const { user } = useAuth();
  const gates = useGates();
  const gateId = useStoredGateId();
  const today = localDate();
  const [date, setDate] = useState(today);
  const [siteChoice, setSiteChoice] = useState<string | undefined>(undefined);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('waiting');

  // The device's own site unless the guard picked another; undefined lets the server decide.
  const siteId = siteChoice ?? gates.find((g) => g.id === gateId)?.siteId;
  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);

  const query = useExpectedVisits({ siteId, date, q: q || undefined });
  const items = query.data?.items ?? [];
  const waiting = items.filter((i) => i.state === 'INVITED');
  const arrived = items.filter((i) => i.state === 'ARRIVED');
  const shown = filter === 'waiting' ? waiting : filter === 'arrived' ? arrived : items;

  const start = (item: ExpectedVisit) => {
    const site = query.data?.siteId ?? item.site.id;
    void navigate(`/guard/check-in?invite=${item.visitId}&date=${date}&site=${site}`);
  };

  return (
    <div style={{ maxWidth: CHECKIN_MAX_WIDTH, margin: '0 auto' }}>
      <Flex vertical gap={16}>
        <PageHeader
          size="large"
          marginBottom={0}
          title={date === today ? t('inv.nav.guardExpected') : t('inv.guard.title')}
          actions={
            <Link to="/guard/check-in">
              <Button size="large" icon={<FormOutlined />}>
                {t('inv.guard.walkin')}
              </Button>
            </Link>
          }
        />

        <FilterBar style={{ marginBottom: 0 }}>
          <Flex gap={4} align="center">
            <Button
              size="large"
              icon={<ArrowLeftOutlined />}
              aria-label={t('inv.guard.prevDay')}
              style={{ minWidth: 48, minHeight: 48 }}
              onClick={() => setDate(addDays(date, -1))}
            />
            <Input
              size="large"
              type="date"
              style={{ width: 170 }}
              aria-label={t('inv.guard.date')}
              value={date}
              onChange={(e) => e.target.value && setDate(e.target.value)}
            />
            <Button
              size="large"
              icon={<ArrowRightOutlined />}
              aria-label={t('inv.guard.nextDay')}
              style={{ minWidth: 48, minHeight: 48 }}
              onClick={() => setDate(addDays(date, 1))}
            />
            {date !== today && (
              <Button size="large" style={{ minHeight: 48 }} onClick={() => setDate(today)}>
                {t('inv.guard.today')}
              </Button>
            )}
          </Flex>
          {(user?.sites.length ?? 0) > 1 && (
            <Select
              size="large"
              style={{ minWidth: 180 }}
              aria-label={t('inv.guard.site')}
              value={siteId ?? query.data?.siteId}
              options={user?.sites.map((s) => ({ value: s.id, label: s.name }))}
              onChange={(v) => setSiteChoice(v)}
            />
          )}
          <Input
            size="large"
            allowClear
            prefix={<SearchOutlined />}
            style={{ flex: '1 1 260px', maxWidth: 480 }}
            placeholder={t('inv.guard.search')}
            aria-label={t('inv.guard.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </FilterBar>

        <ChoiceFilter
          label={t('inv.guard.filter')}
          value={filter}
          onChange={(v) => setFilter(v as Filter)}
          options={[
            { value: 'waiting', label: t('inv.guard.filter.waiting', { n: waiting.length }) },
            { value: 'arrived', label: t('inv.guard.filter.arrived', { n: arrived.length }) },
            { value: 'all', label: t('inv.guard.filter.all', { n: items.length }) },
          ]}
        />

        {query.isError && (
          <ErrorState
            error={query.error}
            retrying={query.isFetching}
            onRetry={() => void query.refetch()}
          />
        )}
        {query.isLoading && <Skeleton active paragraph={{ rows: 6 }} />}
        {query.data && shown.length === 0 && (
          <EmptyState
            title={
              q
                ? t('inv.guard.empty.search')
                : items.length > 0
                  ? t('inv.guard.empty.filter')
                  : t('inv.guard.empty')
            }
            description={items.length === 0 && !q ? t('inv.guard.empty.hint') : undefined}
            action={{
              label: t('inv.guard.walkin'),
              icon: <FormOutlined />,
              onClick: () => void navigate('/guard/check-in'),
            }}
          />
        )}
        <div
          aria-live="polite"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 360px), 1fr))',
            gap: 16,
          }}
        >
          {shown.map((item) => (
            <ExpectedCard
              key={item.visitId}
              item={item}

              onCheckIn={() => start(item)}
            />
          ))}
        </div>
        {query.data && <Typography.Text type="secondary">{t('inv.guard.live')}</Typography.Text>}
      </Flex>
    </div>
  );
}
