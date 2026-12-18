/**
 * @file pages/admin/SitesPage.tsx
 * @module web/pages/admin
 *
 * Admin: "Sites & Gates" (ADR-027). Every site of the organisation as a card (code, name, address,
 * timezone, Active / Inactive, employee and inside-now counts) with its gates as a list. The
 * admin can add and edit sites and gates (codes are fixed once created: they are printed in badge
 * numbers) and deactivate / reactivate them behind a confirmation that explains the effect, with
 * an Undo in the toast. The API's refusals (visitors still inside, last active site or gate,
 * duplicate codes, unknown timezone) are shown in plain language. After a change the gate selector
 * and the site pickers refresh. The grid is one column on a phone and several on a desktop.
 * Governing permission: org.manage (route in app/routes.tsx); data: `GET /admin/sites/tree`.
 */
import { useState } from 'react';
import { Button, Flex, Skeleton, Typography, message } from 'antd';
import { PlusOutlined, ReloadOutlined } from '@ant-design/icons';
import type { GateAdmin, SiteAdmin } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useSetGateActive, useSetSiteActive, useSiteTree } from '@/api/orgAdmin';
import { GateDrawer, SiteDrawer } from '@/features/admin/org/SiteDrawers';
import { SiteCard } from '@/features/admin/org/SiteCard';
import { useLabels } from '@/i18n/labels';

/** Sites & Gates page. */
export default function SitesPage() {
  const t = useLabels();
  const [messageApi, holder] = message.useMessage();
  const tree = useSiteTree();
  const setSiteActive = useSetSiteActive();
  const setGateActive = useSetGateActive();
  const [siteDrawer, setSiteDrawer] = useState<{ site?: SiteAdmin } | null>(null);
  const [gateDrawer, setGateDrawer] = useState<{ site: SiteAdmin; gate?: GateAdmin } | null>(null);

  const fail = (error: unknown) => void messageApi.error(t(errorLabelKey(error)));

  /** Switches a site or gate on or off, with a toast that offers Undo. */
  const toggle = (
    kind: 'site' | 'gate',
    target: { id: string; name: string; isActive: boolean },
  ) => {
    const next = !target.isActive;
    const run = kind === 'site' ? setSiteActive : setGateActive;
    run.mutate(
      { id: target.id, isActive: next },
      {
        onError: fail,
        onSuccess: () => {
          const key = `active-${target.id}`;
          messageApi.success({
            key,
            duration: 6,
            content: (
              <span>
                {t(next ? 'sites.reactivated' : 'sites.deactivated', { name: target.name })}{' '}
                <Button
                  type="link"
                  size="small"
                  onClick={() => {
                    messageApi.destroy(key);
                    run.mutate(
                      { id: target.id, isActive: !next },
                      {
                        onError: fail,
                        onSuccess: () => void messageApi.success(t('users.undone')),
                      },
                    );
                  }}
                >
                  {t('users.undo')}
                </Button>
              </span>
            ),
          });
        },
      },
    );
  };

  const busyId =
    (setSiteActive.isPending ? setSiteActive.variables?.id : undefined) ??
    (setGateActive.isPending ? setGateActive.variables?.id : undefined);

  return (
    <div style={{ maxWidth: 1400 }}>
      {holder}
      <Flex justify="space-between" align="start" gap={12} wrap>
        <div style={{ minWidth: 0, flex: '1 1 280px' }}>
          <Typography.Title level={2} style={{ marginTop: 0 }}>
            {t('admin.sites.title')}
          </Typography.Title>
          <Typography.Paragraph type="secondary">{t('sites.intro')}</Typography.Paragraph>
        </div>
        <Flex gap={8}>
          <Button
            size="large"
            icon={<ReloadOutlined aria-hidden />}
            aria-label={t('common.retry')}
            loading={tree.isFetching && !tree.isLoading}
            onClick={() => void tree.refetch()}
          />
          <Button
            type="primary"
            size="large"
            icon={<PlusOutlined aria-hidden />}
            onClick={() => setSiteDrawer({})}
          >
            {t('sites.site.add')}
          </Button>
        </Flex>
      </Flex>

      {tree.isError && !tree.data ? (
        <ErrorState
          error={tree.error}
          retrying={tree.isFetching}
          onRetry={() => void tree.refetch()}
        />
      ) : tree.isLoading ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : (tree.data ?? []).length === 0 ? (
        <EmptyState
          title={t('sites.empty')}
          description={t('sites.empty.hint')}
          action={{
            label: t('sites.site.add'),
            icon: <PlusOutlined aria-hidden />,
            onClick: () => setSiteDrawer({}),
          }}
        />
      ) : (
        <div
          style={{
            display: 'grid',
            gap: 16,
            gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 380px), 1fr))',
          }}
        >
          {(tree.data ?? []).map((site) => (
            <SiteCard
              key={site.id}
              site={site}
              busyId={busyId}
              onEdit={(s) => setSiteDrawer({ site: s })}
              onToggleSite={(s) => toggle('site', s)}
              onAddGate={(s) => setGateDrawer({ site: s })}
              onEditGate={(s, gate) => setGateDrawer({ site: s, gate })}
              onToggleGate={(g) => toggle('gate', g)}
            />
          ))}
        </div>
      )}

      <SiteDrawer
        open={siteDrawer !== null}
        site={siteDrawer?.site}
        onClose={() => setSiteDrawer(null)}
        onCreated={(s) => void messageApi.success(t('sites.site.created', { name: s.name }))}
        onUpdated={(s) => void messageApi.success(t('sites.site.updated', { name: s.name }))}
      />
      <GateDrawer
        open={gateDrawer !== null}
        site={gateDrawer?.site ?? null}
        gate={gateDrawer?.gate}
        onClose={() => setGateDrawer(null)}
        onCreated={(g) => void messageApi.success(t('sites.gate.created', { name: g.name }))}
        onUpdated={(g) => void messageApi.success(t('sites.gate.updated', { name: g.name }))}
      />
    </div>
  );
}
