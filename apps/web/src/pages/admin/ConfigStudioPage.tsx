/**
 * @file pages/admin/ConfigStudioPage.tsx
 * @module web/pages/admin
 *
 * Admin: visitor types, their forms and the visitor identifier (DEMO_PLAN scene 1: "make it yours"). A list of the
 * tenant's visitor types (coloured, with flags and form version) and, for the selected one, two
 * tabs: Settings (`VisitorTypeSettings`) and Form (`FormBuilder` with live preview and Publish).
 * On a phone the type list is a Select (with a "New visitor type" button) so the form is not pushed
 * below a long list. A second top-level tab holds the "Visitor identifier" card (ADR-024). The rest of Config Studio (flows, rules, labels, notifications) arrives in ROADMAP step 2.
 * Governing permission: config.manage (route). Data: `GET /admin/visitor-types`.
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Empty,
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
import { errorLabelKey } from '@/api/errors';
import { useAdminVisitorTypes } from '@/api/visits';
import { FormBuilder } from '@/features/admin/FormBuilder';
import { VisitorIdentifierSettings } from '@/features/admin/VisitorIdentifierSettings';
import { VisitorTypeSettings } from '@/features/admin/VisitorTypeSettings';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';

/** Config Studio page (visitor types + form builder). */
export default function ConfigStudioPage() {
  const t = useLabels();
  const mobile = useIsMobile();
  const query = useAdminVisitorTypes();
  // Owned here, outside the keyed FormBuilder, so the "Published" toast survives its remount.
  const [messageApi, holder] = message.useMessage();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const types = query.data ?? [];
  const selected = types.find((x) => x.id === selectedId);
  const activeId = selectedId ?? types[0]?.id ?? null;
  const current = selected ?? (selectedId === null ? types[0] : undefined);

  return (
    <div style={{ maxWidth: 1300 }}>
      {holder}
      <Typography.Title level={2} style={{ marginTop: 0 }}>
        {t('admin.config.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary">{t('config.intro')}</Typography.Paragraph>
      {query.isError && <Alert type="error" showIcon title={t(errorLabelKey(query.error))} />}
      <Tabs
        size="large"
        items={[
          {
            key: 'types',
            label: t('config.types'),
            children: (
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
                                x.id === activeId && selectedId !== 'new'
                                  ? '2px solid #1d4ed8'
                                  : undefined,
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
                    <Button
                      icon={<PlusOutlined />}
                      size="large"
                      onClick={() => setSelectedId('new')}
                    >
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
                        ]}
                      />
                    </Card>
                  ) : (
                    !query.isLoading && <Empty description={t('config.empty')} />
                  )}
                </Col>
              </Row>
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
