/**
 * @file components/VisitTags.tsx
 * @module web/components
 *
 * Small coloured chips used on every visit list: the visitor-type chip (the type's own colour)
 * and the status chip (plain-language label + colour + icon, so the meaning never relies on colour
 * alone). Pure presentation; text through labels.
 */
import { Tag } from 'antd';
import type { VisitSummary } from '@entrygate/shared';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';

/** Visitor-type chip in the type's colour. */
export function TypeTag({ type }: { type: Pick<VisitSummary['visitorType'], 'name' | 'color'> }) {
  return (
    <Tag
      style={{
        background: type.color,
        color: '#fff',
        border: 'none',
        fontWeight: 600,
        fontSize: 14,
      }}
    >
      {type.name}
    </Tag>
  );
}

const STATUS: Record<string, { key: LabelKey; color: string }> = {
  CHECKED_IN: { key: 'status.CHECKED_IN', color: 'green' },
  CHECKED_OUT: { key: 'status.CHECKED_OUT', color: 'default' },
  PENDING_APPROVAL: { key: 'status.PENDING_APPROVAL', color: 'gold' },
  REJECTED: { key: 'status.REJECTED', color: 'red' },
  INVITED: { key: 'status.INVITED', color: 'blue' },
  BLOCKED: { key: 'status.BLOCKED', color: 'red' },
  EXPIRED: { key: 'status.EXPIRED', color: 'default' },
  CANCELLED: { key: 'status.CANCELLED', color: 'default' },
};

/** Status chip (`Inside`, `Waiting for host`, `Left`, `Rejected`…). Unknown statuses show the code. */
export function StatusTag({ status, overstay }: { status: string; overstay?: boolean }) {
  const t = useLabels();
  const s = STATUS[status];
  if (overstay && status === 'CHECKED_IN') return <Tag color="red">{t('status.OVERSTAY')}</Tag>;
  return <Tag color={s?.color ?? 'default'}>{s ? t(s.key) : status}</Tag>;
}
