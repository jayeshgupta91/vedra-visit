/**
 * @file pages/admin/ConfigStudioPage.tsx
 * @module web/pages/admin
 *
 * Config Studio (ROADMAP steps 2-3; SYSTEM_DESIGN §9 "Config Studio"): the one place an admin
 * changes how Vedra Visit behaves, without code. A tabbed hub, the tab kept in the URL
 * (`?tab=flows`) so a link opens the right tab:
 *   - Settings: every registry key, per scope, with inheritance and reset
 *   - Visitor types & forms: types, form builder with draft / publish / versions and show-if rules
 *   - Check-in flows: steps, order, required / skippable, conditions, versions
 *   - Lookup lists: visit purposes, departments, ID types
 *   - Labels & languages: rename any text, per language
 *   - Badge designer: blocks, paper, copies, live preview
 *   - History: who changed what, before / after, rollback with a reason
 *   - Visitor identifier: mobile / email / ID (ADR-024)
 *   - Approval policies: who approves, in which order, what happens on a timeout (ADR-037)
 *   - Notifications: rules / ladders, message texts, channels, push readiness (ADR-037)
 *   - Presets & import / export: apply an industry preset or move configuration as a file (ADR-037)
 * Every tab is its own lazy chunk (only the opened one is downloaded) and nothing here is part of
 * the guard route's first download. Governing permission: config.manage (route).
 */
import { lazy, Suspense } from 'react';
import { Skeleton, Tabs, Typography } from 'antd';
import { useSearchParams } from 'react-router';
import { VisitorIdentifierSettings } from '@/features/admin/VisitorIdentifierSettings';
import { useLabels } from '@/i18n/labels';

const SettingsTab = lazy(() => import('@/features/studio/SettingsTab'));
const VisitorTypesTab = lazy(() => import('@/features/studio/VisitorTypesTab'));
const FlowsTab = lazy(() => import('@/features/studio/FlowsTab'));
const LookupsTab = lazy(() => import('@/features/studio/LookupsTab'));
const LabelsTab = lazy(() => import('@/features/studio/LabelsTab'));
const BadgeTab = lazy(() => import('@/features/studio/BadgeTab'));
const HistoryTab = lazy(() => import('@/features/studio/HistoryTab'));
const ApprovalPoliciesTab = lazy(() => import('@/features/admin7/ApprovalPoliciesTab'));
const NotificationsTab = lazy(() => import('@/features/admin7/NotificationsTab'));
const PresetsTab = lazy(() => import('@/features/admin7/PresetsTab'));

/** Tab keys, in display order. */
const TAB_KEYS = [
  'types',
  'settings',
  'flows',
  'approvals',
  'notifications',
  'lookups',
  'labels',
  'badges',
  'presets',
  'history',
  'identifier',
] as const;
type TabKey = (typeof TAB_KEYS)[number];

/** Wraps a lazy tab so a slow download shows a skeleton instead of a blank area. */
function Lazy({ children }: { children: React.ReactNode }) {
  return <Suspense fallback={<Skeleton active paragraph={{ rows: 8 }} />}>{children}</Suspense>;
}

/** Config Studio page: the tabbed hub. */
export default function ConfigStudioPage() {
  const t = useLabels();
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const active: TabKey = (TAB_KEYS as readonly string[]).includes(requested ?? '')
    ? (requested as TabKey)
    : 'types';

  return (
    <div style={{ maxWidth: 1300 }}>
      <Typography.Title level={2} style={{ marginTop: 0 }}>
        {t('admin.config.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary">{t('config.intro')}</Typography.Paragraph>
      <Tabs
        size="large"
        activeKey={active}
        destroyOnHidden
        onChange={(key) => setParams({ tab: key }, { replace: true })}
        items={[
          {
            key: 'types',
            label: t('studio.tab.types'),
            children: (
              <Lazy>
                <VisitorTypesTab />
              </Lazy>
            ),
          },
          {
            key: 'settings',
            label: t('studio.tab.settings'),
            children: (
              <Lazy>
                <SettingsTab />
              </Lazy>
            ),
          },
          {
            key: 'flows',
            label: t('studio.tab.flows'),
            children: (
              <Lazy>
                <FlowsTab />
              </Lazy>
            ),
          },
          {
            key: 'approvals',
            label: t('a7.tab.approvals'),
            children: (
              <Lazy>
                <ApprovalPoliciesTab />
              </Lazy>
            ),
          },
          {
            key: 'notifications',
            label: t('a7.tab.notifications'),
            children: (
              <Lazy>
                <NotificationsTab />
              </Lazy>
            ),
          },
          {
            key: 'lookups',
            label: t('studio.tab.lookups'),
            children: (
              <Lazy>
                <LookupsTab />
              </Lazy>
            ),
          },
          {
            key: 'labels',
            label: t('studio.tab.labels'),
            children: (
              <Lazy>
                <LabelsTab />
              </Lazy>
            ),
          },
          {
            key: 'badges',
            label: t('studio.tab.badges'),
            children: (
              <Lazy>
                <BadgeTab />
              </Lazy>
            ),
          },
          {
            key: 'presets',
            label: t('a7.tab.presets'),
            children: (
              <Lazy>
                <PresetsTab />
              </Lazy>
            ),
          },
          {
            key: 'history',
            label: t('studio.tab.history'),
            children: (
              <Lazy>
                <HistoryTab />
              </Lazy>
            ),
          },
          {
            key: 'identifier',
            label: t('config.tab.identifier'),
            children: <VisitorIdentifierSettings />,
          },
        ]}
      />
    </div>
  );
}
