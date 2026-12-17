/**
 * @file pages/guard/VisitStatusPage.tsx
 * @module web/pages/guard
 *
 * `/guard/visit/:visitId`: where a check-in lands. It polls the visit every 3 s and shows:
 *   - PENDING_APPROVAL: the waiting screen with a live countdown, a "Call host" `tel:` link after
 *     60 s and (with `visit.override`) an Override button that asks for a reason;
 *   - approved: a green confirmation, then the printable badge with its Print button;
 *   - REJECTED / BLOCKED: a red screen with the host's remarks.
 * Reload-proof: everything comes from the server state of the visit.
 * Governing permission: visit.checkin (route); the Override button needs visit.override.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Flex, Input, Modal, Skeleton, Typography } from 'antd';
import {
  CheckCircleFilled,
  CloseCircleFilled,
  PhoneOutlined,
  PlusOutlined,
  PrinterOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { Link, useParams } from 'react-router';
import type { VisitDetail } from '@entrygate/shared';
import { Can } from '@/auth/Can';
import { useAuth } from '@/auth/authContext';
import { errorLabelKey } from '@/api/errors';
import { useEmployees, useOverride, useVisit } from '@/api/visits';
import { BadgeCard } from '@/features/visit/BadgeCard';
import { useLabels } from '@/i18n/labels';
import { formatClock } from '@/lib/format';
import { playTone } from '@/lib/sound';

/** How long the host has to answer before the screen says "no response" (TODO(step-5): config). */
const HOST_TIMEOUT_SECONDS = 300;
/** Seconds before the "Call host" link appears. */
const CALL_AFTER_SECONDS = 60;

function useElapsedSeconds(sinceIso: string | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return sinceIso ? Math.max(0, Math.floor((now - new Date(sinceIso).getTime()) / 1000)) : 0;
}

function OverrideModal({
  visitId,
  open,
  onClose,
}: {
  visitId: string;
  open: boolean;
  onClose: () => void;
}) {
  const t = useLabels();
  const override = useOverride();
  const [reason, setReason] = useState('');
  const valid = reason.trim().length >= 5;
  return (
    <Modal
      open={open}
      title={t('pending.override.title')}
      onCancel={onClose}
      okText={t('pending.override.confirm')}
      cancelText={t('common.cancel')}
      okButtonProps={{ disabled: !valid, loading: override.isPending, danger: true, size: 'large' }}
      cancelButtonProps={{ size: 'large' }}
      onOk={() => override.mutate({ id: visitId, reason: reason.trim() }, { onSuccess: onClose })}
    >
      <Typography.Paragraph>{t('pending.override.text')}</Typography.Paragraph>
      <Input.TextArea
        autoFocus
        rows={3}
        maxLength={300}
        value={reason}
        placeholder={t('pending.override.reason')}
        aria-label={t('pending.override.reason')}
        onChange={(e) => setReason(e.target.value)}
      />
      {override.isError && (
        <Alert
          type="error"
          showIcon
          style={{ marginTop: 12 }}
          title={t(errorLabelKey(override.error))}
        />
      )}
    </Modal>
  );
}

function PendingScreen({ visit }: { visit: VisitDetail }) {
  const t = useLabels();
  const [overrideOpen, setOverrideOpen] = useState(false);
  const elapsed = useElapsedSeconds(visit.approvalRequestedAt ?? visit.createdAt);
  const remaining = HOST_TIMEOUT_SECONDS - elapsed;
  // The detail carries the host's full dialable phone for guards (`hostPhone`). An older API
  // without it falls back to the host picker, whose phone may be masked (then it is only shown).
  const hosts = useEmployees(visit.host.name, !visit.hostPhone);
  const host = hosts.data?.find((h) => h.id === visit.host.id);
  const phone = visit.hostPhone ?? host?.phone ?? null;
  const dialable = phone && /^\+?\d{10,13}$/.test(phone);

  return (
    <Flex vertical align="center" gap={20} style={{ textAlign: 'center', padding: '24px 0' }}>
      <Typography.Title level={2} style={{ margin: 0 }}>
        {t('pending.title', { name: visit.host.name })}
      </Typography.Title>
      <Typography.Text type="secondary" style={{ fontSize: 18 }}>
        {t('pending.visitor', { name: visit.visitor.fullName })}
      </Typography.Text>
      <div
        role="timer"
        aria-live="off"
        style={{
          fontSize: 'clamp(48px, 18vw, 88px)',
          fontWeight: 800,
          fontVariantNumeric: 'tabular-nums',
          color: remaining > 0 ? undefined : '#cf1322',
        }}
      >
        {remaining > 0 ? formatClock(remaining) : t('pending.noResponse')}
      </div>
      <Typography.Text type="secondary">
        {remaining > 0 ? t('pending.waitHint') : t('pending.noResponse.hint')}
      </Typography.Text>
      <Flex gap={12} wrap justify="center">
        {elapsed >= CALL_AFTER_SECONDS &&
          (dialable ? (
            <Button
              size="large"
              icon={<PhoneOutlined />}
              href={`tel:${phone}`}
              style={{ minHeight: 72, minWidth: 240, fontSize: 20 }}
            >
              {t('pending.callHost', { name: visit.host.name })}
            </Button>
          ) : (
            <Typography.Text strong style={{ fontSize: 18 }}>
              <PhoneOutlined /> {t('pending.callHost', { name: visit.host.name })} {phone ?? ''}
            </Typography.Text>
          ))}
        <Can
          permission="visit.override"
          fallback={
            elapsed >= CALL_AFTER_SECONDS ? (
              <Typography.Text type="secondary">{t('pending.override.ask')}</Typography.Text>
            ) : null
          }
        >
          <Button
            danger
            size="large"
            icon={<SafetyCertificateOutlined />}
            style={{ minHeight: 72, minWidth: 240, fontSize: 20 }}
            onClick={() => setOverrideOpen(true)}
          >
            {t('pending.override')}
          </Button>
        </Can>
      </Flex>
      <OverrideModal
        visitId={visit.id}
        open={overrideOpen}
        onClose={() => setOverrideOpen(false)}
      />
    </Flex>
  );
}

function RejectedScreen({ visit }: { visit: VisitDetail }) {
  const t = useLabels();
  const remarks = visit.approvals.find((a) => a.decision === 'REJECTED')?.remarks;
  return (
    <Flex
      vertical
      align="center"
      gap={16}
      style={{
        background: '#fff1f0',
        border: '3px solid #cf1322',
        borderRadius: 20,
        padding: 'clamp(16px, 5vw, 32px)',
        textAlign: 'center',
        color: '#111',
      }}
    >
      <CloseCircleFilled style={{ fontSize: 96, color: '#cf1322' }} />
      <Typography.Title level={2} style={{ margin: 0, color: '#a8071a' }}>
        {t('rejected.title')}
      </Typography.Title>
      <Typography.Text style={{ fontSize: 18, color: '#111' }}>
        {remarks ? t('rejected.remarks', { remarks }) : t('rejected.noRemarks')}
      </Typography.Text>
      <Link to="/guard">
        <Button type="primary" size="large" style={{ minHeight: 64 }}>
          {t('badge.done')}
        </Button>
      </Link>
    </Flex>
  );
}

/** The visit status page. */
export default function VisitStatusPage() {
  const { visitId } = useParams();
  const t = useLabels();
  const { user } = useAuth();
  const visitQuery = useVisit(visitId, 3000);
  const visit = visitQuery.data;
  const status = visit?.status;
  const sawPending = useRef(false);
  const [flash, setFlash] = useState(false);

  // Pending → approved: show a green "Approved" for a moment, then the badge.
  useEffect(() => {
    if (status === 'PENDING_APPROVAL') sawPending.current = true;
    if (status === 'CHECKED_IN' && sawPending.current) {
      sawPending.current = false;
      setFlash(true);
      playTone('success');
      const id = setTimeout(() => setFlash(false), 1800);
      return () => clearTimeout(id);
    }
    return undefined;
  }, [status]);

  if (visitQuery.isLoading) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (visitQuery.isError || !visit) {
    return (
      <Alert
        type="error"
        showIcon
        title={t(errorLabelKey(visitQuery.error))}
        action={<Button onClick={() => void visitQuery.refetch()}>{t('common.retry')}</Button>}
      />
    );
  }

  if (visit.status === 'PENDING_APPROVAL') return <PendingScreen visit={visit} />;
  if (visit.status === 'REJECTED' || visit.status === 'BLOCKED')
    return <RejectedScreen visit={visit} />;

  if (flash) {
    return (
      <Flex
        vertical
        align="center"
        justify="center"
        gap={12}
        style={{
          background: '#f6ffed',
          border: '3px solid #389e0d',
          borderRadius: 20,
          padding: 48,
          color: '#111',
        }}
      >
        <CheckCircleFilled style={{ fontSize: 110, color: '#389e0d' }} />
        <Typography.Title level={2} style={{ margin: 0, color: '#237804' }}>
          {t('approved.title')}
        </Typography.Title>
      </Flex>
    );
  }

  return (
    <Flex vertical gap={20} align="center">
      <Flex vertical align="center" className="eg-no-print">
        <Typography.Title level={3} style={{ margin: 0 }}>
          {visit.status === 'CHECKED_IN' ? t('badge.ready') : t('badge.left')}
        </Typography.Title>
      </Flex>
      <BadgeCard visit={visit} orgName={user?.tenant.name ?? ''} />
      <Flex gap={12} wrap justify="center" className="eg-no-print">
        <Button
          type="primary"
          size="large"
          icon={<PrinterOutlined />}
          style={{ minHeight: 72, minWidth: 220, fontSize: 22 }}
          onClick={() => window.print()}
        >
          {t('badge.print')}
        </Button>
        <Link to="/guard/check-in">
          <Button
            size="large"
            icon={<PlusOutlined />}
            style={{ minHeight: 72, minWidth: 200, fontSize: 20 }}
          >
            {t('badge.next')}
          </Button>
        </Link>
        <Link to="/guard">
          <Button size="large" style={{ minHeight: 72, fontSize: 20 }}>
            {t('badge.done')}
          </Button>
        </Link>
      </Flex>
    </Flex>
  );
}
