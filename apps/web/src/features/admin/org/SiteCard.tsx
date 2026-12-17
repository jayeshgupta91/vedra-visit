/**
 * @file features/admin/org/SiteCard.tsx
 * @module web/features/admin/org
 *
 * One site of Sites & gates as a card (the same card on a phone and on a desktop; the page lays
 * the cards out in a responsive grid): code, name, address, timezone, an Active / Inactive chip
 * (icon and word), the employee and "inside now" counts, and the gates as a list with their own
 * chips and actions. Actions: Edit and Deactivate / Reactivate (behind a Popconfirm that explains
 * the effect) for the site and for each gate, and Add gate. The component only renders and calls
 * back; the page performs the mutations. Governing permission: org.manage (the page).
 */
import type { ReactNode } from 'react';
import { Button, Card, Divider, Flex, Popconfirm, Tag, Typography } from 'antd';
import {
  ClockCircleOutlined,
  EnvironmentOutlined,
  PlusOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons';
import type { GateAdmin, SiteAdmin } from '@entrygate/shared';
import { ActiveTag } from '@/features/admin/users/listParts';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';
import { activeGateCount } from './siteModel';

/** Props of {@link SiteCard}. */
export interface SiteCardProps {
  site: SiteAdmin;
  onEdit: (site: SiteAdmin) => void;
  onToggleSite: (site: SiteAdmin) => void;
  onAddGate: (site: SiteAdmin) => void;
  onEditGate: (site: SiteAdmin, gate: GateAdmin) => void;
  onToggleGate: (gate: GateAdmin) => void;
  /** Id of the site or gate whose status change is in flight (its button shows a spinner). */
  busyId?: string;
}

/** A Deactivate / Reactivate button behind a Popconfirm with a plain-language consequence. */
function ConfirmToggle({
  isActive,
  name,
  title,
  description,
  loading,
  label,
  onConfirm,
}: {
  isActive: boolean;
  /** Name of the site or gate (for the button's accessible name). */
  name: string;
  title: string;
  description: string;
  loading: boolean;
  label: string;
  onConfirm: () => void;
}) {
  const t = useLabels();
  return (
    <Popconfirm
      title={title}
      description={<div style={{ maxWidth: 280 }}>{description}</div>}
      okText={label}
      okButtonProps={{ danger: isActive }}
      cancelText={t('common.cancel')}
      onConfirm={onConfirm}
    >
      <Button
        danger={isActive}
        loading={loading}
        style={{ minHeight: 40 }}
        aria-label={`${label} ${name}`}
      >
        {label}
      </Button>
    </Popconfirm>
  );
}

/** A small icon + text line of the card. */
function InfoLine({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <Flex gap={8} align="start">
      <span aria-hidden style={{ opacity: 0.65, paddingTop: 2 }}>
        {icon}
      </span>
      <Typography.Text style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
        {children}
      </Typography.Text>
    </Flex>
  );
}

/** One site with its gates. */
export function SiteCard({
  site,
  onEdit,
  onToggleSite,
  onAddGate,
  onEditGate,
  onToggleGate,
  busyId,
}: SiteCardProps) {
  const t = useLabels();
  const toggleLabel = t(site.isActive ? 'users.deactivate' : 'users.reactivate');
  const gateKey = (isActive: boolean, base: string): LabelKey =>
    `${base}.${isActive ? 'deactivate' : 'reactivate'}` as LabelKey;

  return (
    <Card
      role="group"
      aria-label={`${site.name} (${site.code})`}
      styles={{ body: { padding: 16 } }}
      style={{ height: '100%' }}
    >
      <Flex justify="space-between" align="start" gap={8}>
        <Flex vertical gap={4} style={{ minWidth: 0 }}>
          <Typography.Title level={4} style={{ margin: 0, overflowWrap: 'anywhere' }}>
            {site.name}
          </Typography.Title>
          <div>
            <Tag>{site.code}</Tag>
          </div>
        </Flex>
        <ActiveTag active={site.isActive} />
      </Flex>

      <Flex vertical gap={6} style={{ marginTop: 12 }}>
        <InfoLine icon={<EnvironmentOutlined aria-hidden />}>
          {site.address ?? (
            <Typography.Text type="secondary">{t('sites.noAddress')}</Typography.Text>
          )}
        </InfoLine>
        <InfoLine icon={<ClockCircleOutlined aria-hidden />}>
          {site.timezone.replace(/_/g, ' ')}
        </InfoLine>
        <InfoLine icon={<TeamOutlined aria-hidden />}>
          {t('sites.employees', { n: site.employeeCount })}
        </InfoLine>
        <InfoLine icon={<UserOutlined aria-hidden />}>
          {t('sites.inside', { n: site.activeVisitCount })}
        </InfoLine>
      </Flex>

      <Divider style={{ margin: '14px 0 10px' }}>
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          {t('sites.gates.title', { active: activeGateCount(site), total: site.gates.length })}
        </Typography.Text>
      </Divider>

      {site.gates.length === 0 ? (
        <Typography.Paragraph type="secondary" style={{ margin: '0 0 8px' }}>
          {t('sites.gates.empty')}
        </Typography.Paragraph>
      ) : (
        <Flex vertical gap={10} style={{ marginBottom: 12 }}>
          {site.gates.map((gate) => (
            <Flex
              key={gate.id}
              vertical
              gap={8}
              style={{
                padding: '8px 10px',
                border: '1px solid rgba(128,128,128,0.25)',
                borderRadius: 8,
              }}
            >
              <Flex justify="space-between" align="center" gap={8}>
                <Flex gap={8} align="center" wrap style={{ minWidth: 0 }}>
                  <strong style={{ overflowWrap: 'anywhere' }}>{gate.name}</strong>
                  <Tag style={{ margin: 0 }}>{gate.code}</Tag>
                </Flex>
                <ActiveTag active={gate.isActive} />
              </Flex>
              <Flex gap={8} wrap>
                <Button
                  style={{ minHeight: 40 }}
                  aria-label={`${t('users.edit')} ${gate.name}`}
                  onClick={() => onEditGate(site, gate)}
                >
                  {t('users.edit')}
                </Button>
                <ConfirmToggle
                  isActive={gate.isActive}
                  name={gate.name}
                  title={t(gateKey(gate.isActive, 'sites.gate.confirm'), { name: gate.name })}
                  description={t(gateKey(gate.isActive, 'sites.gate.confirmText'))}
                  label={t(gate.isActive ? 'users.deactivate' : 'users.reactivate')}
                  loading={busyId === gate.id}
                  onConfirm={() => onToggleGate(gate)}
                />
              </Flex>
            </Flex>
          ))}
        </Flex>
      )}

      <Flex gap={8} wrap>
        <Button
          icon={<PlusOutlined aria-hidden />}
          style={{ minHeight: 40 }}
          onClick={() => onAddGate(site)}
        >
          {t('sites.gate.add')}
        </Button>
        <Button
          style={{ minHeight: 40 }}
          aria-label={`${t('sites.site.editShort')} ${site.name}`}
          onClick={() => onEdit(site)}
        >
          {t('sites.site.editShort')}
        </Button>
        <ConfirmToggle
          isActive={site.isActive}
          name={site.name}
          title={t(gateKey(site.isActive, 'sites.site.confirm'), { name: site.name })}
          description={t(gateKey(site.isActive, 'sites.site.confirmText'))}
          label={toggleLabel}
          loading={busyId === site.id}
          onConfirm={() => onToggleSite(site)}
        />
      </Flex>
    </Card>
  );
}
