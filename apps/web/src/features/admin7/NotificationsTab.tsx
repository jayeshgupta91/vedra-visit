/**
 * @file features/admin7/NotificationsTab.tsx
 * @module web/features/admin7
 *
 * Config Studio "Notifications" tab (ROADMAP Step 5, SYSTEM_DESIGN §5.8, §6): four parts, the part
 * kept in the URL (`?tab=notifications&sub=channels`): Rules (who is told, escalation ladder),
 * Message texts (per event / channel / language), Channels (what can be delivered, settings,
 * credentials) and Push readiness (who can receive a push). Wide screens get a segmented control,
 * phones a select; each part is its own lazy chunk. Governing permission: config.manage (route).
 */
import { lazy, Suspense } from 'react';
import { Segmented, Select, Skeleton } from 'antd';
import { useSearchParams } from 'react-router';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { useIsMobile } from '@/lib/useMediaQuery';

const NotificationRulesPanel = lazy(() =>
  import('./NotificationRulesPanel').then((m) => ({ default: m.NotificationRulesPanel })),
);
const TemplatesPanel = lazy(() =>
  import('./TemplatesPanel').then((m) => ({ default: m.TemplatesPanel })),
);
const ChannelsPanel = lazy(() =>
  import('./ChannelsPanel').then((m) => ({ default: m.ChannelsPanel })),
);
const PushReadinessPanel = lazy(() =>
  import('./PushReadinessPanel').then((m) => ({ default: m.PushReadinessPanel })),
);

/** Parts in display order. */
const SUBS = ['rules', 'templates', 'channels', 'push'] as const;
type Sub = (typeof SUBS)[number];

/** The notifications tab. */
export default function NotificationsTab() {
  const t = useLabels();
  const mobile = useIsMobile();
  const [params, setParams] = useSearchParams();
  const requested = params.get('sub');
  const sub: Sub = (SUBS as readonly string[]).includes(requested ?? '')
    ? (requested as Sub)
    : 'rules';
  const go = (value: string) => setParams({ tab: 'notifications', sub: value }, { replace: true });
  const options = SUBS.map((s) => ({ value: s, label: t(`a7.notify.sub.${s}` as LabelKey) }));

  return (
    <div>
      <div style={{ marginBottom: 16 }}>
        {mobile ? (
          <Select
            size="large"
            style={{ width: '100%' }}
            aria-label={t('a7.tab.notifications')}
            value={sub}
            onChange={go}
            options={options}
          />
        ) : (
          <Segmented value={sub} onChange={(v) => go(String(v))} options={options} />
        )}
      </div>
      <Suspense fallback={<Skeleton active paragraph={{ rows: 6 }} />}>
        {sub === 'rules' && <NotificationRulesPanel />}
        {sub === 'templates' && <TemplatesPanel />}
        {sub === 'channels' && <ChannelsPanel />}
        {sub === 'push' && <PushReadinessPanel />}
      </Suspense>
    </div>
  );
}
