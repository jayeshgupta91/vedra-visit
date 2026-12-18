/**
 * @file features/studio/VisitorTypesTab.tsx
 * @module web/features/studio
 *
 * Config Studio "Visitor types & forms" tab: the tenant's visitor types (coloured, with flags and
 * form version) and, for the selected one, three tabs: Form (`FormBuilder` with draft / publish /
 * versions, show-if rules and live preview), Settings (`VisitorTypeSettings`) and, with
 * `audit.view`, its change history. On a phone the type list is a Select so the form is not pushed
 * below a long list. Governing permission: config.manage (route). Data: `GET /admin/visitor-types`.
 */
import { useState } from 'react';
import {
  Button,
  Card,
  Col,
  Flex,
  Row,
  Select,
  Skeleton,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd';
import { PlusOutlined } from '@ant-design/icons';
import { useAdminVisitorTypes } from '@/api/visits';
import { useCan } from '@/auth/authContext';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { FormBuilder } from '@/features/admin/FormBuilder';
import { VisitorTypeSettings } from '@/features/admin/VisitorTypeSettings';
import { AuditTimeline } from '@/features/audit/AuditViews';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';

/** The visitor types tab. */
export default function VisitorTypesTab() {
  const t = useLabels();
  const mobile = useIsMobile();
  const query = useAdminVisitorTypes();
  const canSeeHistory = useCan('audit.view');
  // Owned here, outside the keyed FormBuilder, so the "Published" toast survives its remount.
  const [messageApi, holder] = message.useMessage();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const types = query.data ?? [];
  const selected = types.find((x) => x.id === selectedId);
  const activeId = selectedId ?? types[0]?.id ?? null;
  const current = selected ?? (selectedId === null ? types[0] : undefined);

  return (
    <>
      {holder}
      {query.isError && (
        <ErrorState
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
          style={{ marginBottom: 16 }}
        />
      )}
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={6}>
          <Flex vertical gap={8}>
            {!mobile && <Typography.Text strong>{t('config.types')}</Typography.Text>}
            {query.isLoading && <Skeleton active />}
            {mobile ? (
              <Select
                size="large"
                aria-label={t('config.types')}
                value={selectedId === 'new' ? undefined : (activeId ?? undefined)}
                placeholder={t('config.types')}
                onChange={setSelectedId}
                options={types.map((x) => ({
                  value: x.id,
                  label: (
                    <Flex align="center" gap={8}>
                      <span
                        aria-hidden="true"
                        style={{
                          width: 12,
                          height: 12,
                          borderRadius: 6,
                          background: x.color,
                          display: 'inline-block',
                        }}
                      />
                      {x.name} <Tag>{`v${x.form.version}`}</Tag>
                    </Flex>
                  ),
                }))}
              />
            ) : (
              <>
                {types.map((x) => (
                  <Card
                    key={x.id}
                    size="small"
                    hoverable
                    onClick={() => setSelectedId(x.id)}
                    style={{
                      cursor: 'pointer',
                      borderLeft: `8px solid ${x.color}`,
                      outline:
                        x.id === activeId && selectedId !== 'new' ? '2px solid #1d4ed8' : undefined,
                    }}
                  >
                    <Flex justify="space-between" align="center">
                      <strong>{x.name}</strong>
                      <Tag>{`v${x.form.version}`}</Tag>
                    </Flex>
                    <Flex gap={4} wrap style={{ marginTop: 4 }}>
                      <Tag>{x.code}</Tag>
                      {x.requiresApproval && <Tag color="gold">{t('config.approval')}</Tag>}
                      {!x.isActive && <Tag color="red">{t('config.inactive')}</Tag>}
                    </Flex>
                  </Card>
                ))}
              </>
            )}
            <Button icon={<PlusOutlined />} size="large" onClick={() => setSelectedId('new')}>
              {t('config.newType')}
            </Button>
          </Flex>
        </Col>
        <Col xs={24} lg={18}>
          {selectedId === 'new' ? (
            <Card title={t('config.newType')}>
              <VisitorTypeSettings onSaved={(saved) => setSelectedId(saved.id)} />
            </Card>
          ) : current ? (
            <Card
              title={
                <Flex align="center" gap={8}>
                  <span
                    style={{
                      width: 14,
                      height: 14,
                      borderRadius: 7,
                      background: current.color,
                      display: 'inline-block',
                    }}
                  />
                  {current.name}
                </Flex>
              }
            >
              <Tabs
                destroyOnHidden
                items={[
                  {
                    key: 'form',
                    label: t('config.tab.form'),
                    // Remount on a new version so the builder starts from the published state.
                    children: (
                      <FormBuilder
                        key={`${current.id}-${current.form.version}`}
                        type={current}
                        onPublished={(version) =>
                          void messageApi.success(t('builder.published', { version }))
                        }
                      />
                    ),
                  },
                  {
                    key: 'settings',
                    label: t('config.tab.settings'),
                    children: (
                      <VisitorTypeSettings
                        key={current.id}
                        type={current}
                        onSaved={() => undefined}
                      />
                    ),
                  },
                  // Who created and changed this visitor type (audit.view only).
                  ...(canSeeHistory
                    ? [
                        {
                          key: 'history',
                          label: t('history.tab'),
                          children: <AuditTimeline entity="VisitorType" id={current.id} />,
                        },
                      ]
                    : []),
                ]}
              />
            </Card>
          ) : (
            !query.isLoading &&
            !query.isError && (
              <EmptyState
                title={t('config.empty')}
                description={t('config.empty.hint')}
                action={{
                  label: t('config.newType'),
                  icon: <PlusOutlined />,
                  onClick: () => setSelectedId('new'),
                }}
              />
            )
          )}
        </Col>
      </Row>
    </>
  );
}
