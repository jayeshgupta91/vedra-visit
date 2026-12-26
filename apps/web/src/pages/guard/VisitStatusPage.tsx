/**
 * @file pages/guard/VisitStatusPage.tsx
 * @module web/pages/guard
 *
 * `/guard/visit/:visitId`: where a check-in lands. It keeps the visit current (live stream, else
 * every `live.pollSeconds`) and shows:
 *   - PENDING_APPROVAL: the waiting screen with a live countdown to the open approval step's due
 *     time (the chain's `dueAt`, else `approval.defaultTimeoutMinutes`, else a count-up), the
 *     approval chain (who, due time, decisions), a "Call host" `tel:` link after
 *     `approval.callHostAfterSeconds` (config snapshot, default 60) or at once when the server
 *     raises `approval.callHost`, and an Override button that asks for a reason: always with
 *     `visit.override`, and with `visit.checkin` once the chain's final timeout was GUARD_OVERRIDE
 *     (`ApprovalChain.guardMayAdmit`, ADR-034);
 *   - approved: a green confirmation, then the printable badge (drawn from the badge template of the
 *     visitor type, ADR-066; the standard pass if that cannot be loaded) with its Print button and, with
 *     `badge.shareEnabled` on and the visitor inside, "Share PDF" (ADR-064);
 *   - REJECTED / BLOCKED: a red screen with the host's remarks and who answered;
 *   - EXPIRED: nobody answered by the end of the site's day; a plain screen that offers a new
 *     check-in (no pass, no Print).
 * Reload-proof: everything comes from the server state of the visit.
 * Governing permission: visit.checkin (route); the Override button needs visit.override, or
 * visit.checkin after a GUARD_OVERRIDE final timeout.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Flex, Input, Modal, Skeleton, Typography, theme } from 'antd';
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
import { useAuth, useCan } from '@/auth/authContext';
import { useApprovalChain } from '@/api/approvals';
import { usePrintTemplate } from '@/api/badgeTemplate';
import { errorLabelKey } from '@/api/errors';
import { ErrorState } from '@/components/ErrorState';
import { useConfig } from '@/config/appConfig';
import { useEmployees, useOverride, useVisit } from '@/api/visits';
import { ApprovalChainView } from '@/features/approvals/ApprovalChainView';
import {
  currentStep,
  groupChainSteps,
  secondsUntil,
  waitingDeadline,
} from '@/features/approvals/approvalChainModel';
import { BadgeCard } from '@/features/visit/BadgeCard';
import { ShareBadge } from '@/features/visit/ShareBadge';
import { FALLBACK_TEMPLATE } from '@/features/visit/passLayout';
import { useLabels } from '@/i18n/labels';
import { useCallHostRequested } from '@/live/gatePrompts';
import { formatClock } from '@/lib/format';
import { playTone } from '@/lib/sound';
import { useFormInProgress } from '@/pwa/busy';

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
  useFormInProgress(open && reason !== '');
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
  const { token } = theme.useToken();
  // `approval.callHostAfterSeconds` (config snapshot): when the "Call host" link appears.
  const { callHostAfterSeconds, approvalDefaultTimeoutMinutes } = useConfig();
  const [overrideOpen, setOverrideOpen] = useState(false);
  const elapsed = useElapsedSeconds(visit.approvalRequestedAt ?? visit.createdAt);
  // The server may ask the gate to call the host before the timer above runs out (ladder action).
  const callRequested = useCallHostRequested(visit.id);
  const showCall = elapsed >= callHostAfterSeconds || callRequested;

  // The countdown follows the approval chain (the open step's due time), not a constant.
  const chain = useApprovalChain(visit.id);
  const steps = chain.data ? groupChainSteps(chain.data) : [];
  const deadline = waitingDeadline(
    currentStep(steps)?.dueAt ?? null,
    visit,
    approvalDefaultTimeoutMinutes,
  );
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (!deadline) return undefined;
    const id = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [deadline]);
  const remaining = secondsUntil(deadline, tick);
  const timedOut = remaining !== null && remaining <= 0;

  // Admit without the host: a supervisor (visit.override) any time; a plain guard (visit.checkin)
  // only after the chain ended with GUARD_OVERRIDE. The server enforces the same rule (403).
  const canOverride = useCan('visit.override');
  const guardMayAdmit = chain.data?.guardMayAdmit === true;
  const mayAdmit = canOverride || guardMayAdmit;

  // The detail carries the host's full dialable phone for guards (`hostPhone`). An older API
  // without it falls back to the host picker, whose phone may be masked (then it is only shown).
  const hosts = useEmployees(visit.host.name, !visit.hostPhone);
  const host = hosts.data?.find((h) => h.id === visit.host.id);
  const phone = visit.hostPhone ?? host?.phone ?? null;
  const dialable = phone && /^\+?\d{10,13}$/.test(phone);

  return (
    <Card
      style={{ maxWidth: 720, margin: '0 auto' }}
      styles={{ body: { padding: 'clamp(16px, 4vw, 32px)' } }}
    >
      <Flex vertical align="center" gap={20} style={{ textAlign: 'center' }}>
        <Typography.Title level={2} style={{ margin: 0 }}>
          {t('pending.title', { name: visit.host.name })}
        </Typography.Title>
        <Typography.Text type="secondary" style={{ fontSize: 18 }}>
          {t('pending.visitor', { name: visit.visitor.fullName })}
        </Typography.Text>
        {guardMayAdmit && (
          <Alert
            type="warning"
            showIcon
            style={{ textAlign: 'start', maxWidth: 560 }}
            title={t('pending.guardMayAdmit')}
            description={t('pending.guardMayAdmit.hint')}
          />
        )}
        <div
          role="timer"
          aria-live="off"
          style={{
            fontSize: 'clamp(48px, 18vw, 88px)',
            fontWeight: 800,
            fontVariantNumeric: 'tabular-nums',
            color: timedOut ? token.colorError : undefined,
          }}
        >
          {timedOut ? t('pending.noResponse') : formatClock(remaining ?? elapsed)}
        </div>
        <Typography.Text type="secondary">
          {timedOut
            ? t('pending.noResponse.hint')
            : remaining === null
              ? t('pending.waitingFor.elapsed')
              : t('pending.waitHint')}
        </Typography.Text>
        <Flex gap={12} wrap justify="center">
          {showCall &&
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
          {mayAdmit ? (
            <Button
              danger
              size="large"
              icon={<SafetyCertificateOutlined />}
              style={{ minHeight: 72, minWidth: 240, fontSize: 20 }}
              onClick={() => setOverrideOpen(true)}
            >
              {t('pending.override')}
            </Button>
          ) : (
            showCall && (
              <Typography.Text type="secondary">{t('pending.override.ask')}</Typography.Text>
            )
          )}
        </Flex>
        <div style={{ width: '100%', maxWidth: 560, textAlign: 'start' }}>
          <ApprovalChainView visitId={visit.id} />
        </div>
        <OverrideModal
          visitId={visit.id}
          open={overrideOpen}
          onClose={() => setOverrideOpen(false)}
        />
      </Flex>
    </Card>
  );
}

function RejectedScreen({ visit }: { visit: VisitDetail }) {
  const t = useLabels();
  const remarks = visit.approvals.find((a) => a.decision === 'REJECTED')?.remarks;
  return (
    <Flex vertical align="center" gap={16}>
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
          width: '100%',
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
      {visit.status === 'REJECTED' && (
        <div style={{ width: '100%', maxWidth: 560 }}>
          <ApprovalChainView visitId={visit.id} compact />
        </div>
      )}
    </Flex>
  );
}

/** Nobody answered in time (`visit.expirePendingAtDayEnd`): no pass, offer a new check-in. */
function ExpiredScreen() {
  const t = useLabels();
  return (
    <Flex vertical align="center" gap={16} style={{ textAlign: 'center' }}>
      <Typography.Title level={2} style={{ margin: 0 }}>
        {t('expired.title')}
      </Typography.Title>
      <Typography.Text style={{ fontSize: 18 }}>{t('expired.help')}</Typography.Text>
      <Link to="/guard/check-in">
        <Button type="primary" size="large" style={{ minHeight: 64 }}>
          {t('nav.guard.checkIn')}
        </Button>
      </Link>
      <Link to="/guard">
        <Button size="large">{t('badge.done')}</Button>
      </Link>
    </Flex>
  );
}

let printPending = false;

/**
 * Prints once the QR code and the photo are on the pass (at most 4 s), so that a quick tap does
 * not print grey placeholders.
 */
async function printWhenReady(): Promise<void> {
  // A second tap while waiting must not queue a second print dialog.
  if (printPending) return;
  printPending = true;
  const loading = () =>
    document.querySelector('.eg-badge-print .ant-skeleton') !== null ||
    Array.from(document.querySelectorAll<HTMLImageElement>('.eg-badge-print img')).some(
      (img) => !img.complete,
    );
  for (let i = 0; i < 40 && loading(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  printPending = false;
  window.print();
}

/** The visit status page. */
export default function VisitStatusPage() {
  const { visitId } = useParams();
  const t = useLabels();
  const { user } = useAuth();
  const { badgeShareEnabled } = useConfig();
  const visitQuery = useVisit(visitId, true);
  const visit = visitQuery.data;
  const status = visit?.status;
  const templateQuery = usePrintTemplate(visit?.visitorType.id);
  // Nothing to print until the design is known: a pass in the wrong design would be handed out.
  const template = templateQuery.data ?? (templateQuery.isError ? FALLBACK_TEMPLATE : null);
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
  // Only without a visit: a failed poll must not replace the pass or the waiting screen.
  if (!visit) {
    return (
      <ErrorState
        error={visitQuery.error}
        retrying={visitQuery.isFetching}
        onRetry={() => void visitQuery.refetch()}
      />
    );
  }

  if (visit.status === 'PENDING_APPROVAL') return <PendingScreen visit={visit} />;
  if (visit.status === 'REJECTED' || visit.status === 'BLOCKED')
    return <RejectedScreen visit={visit} />;
  if (visit.status === 'EXPIRED') return <ExpiredScreen />;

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
      {template ? (
        <BadgeCard visit={visit} orgName={user?.tenant.name ?? ''} template={template} />
      ) : (
        <Skeleton active paragraph={{ rows: 6 }} style={{ maxWidth: 380 }} />
      )}
      <Flex gap={12} wrap justify="center" className="eg-no-print">
        <Button
          type="primary"
          size="large"
          icon={<PrinterOutlined />}
          style={{ minHeight: 72, minWidth: 220, fontSize: 22 }}
          disabled={!template}
          onClick={() => void printWhenReady()}
        >
          {t('badge.print')}
        </Button>
        {/* Only while inside: after check-out the pass and its QR code are no longer valid. */}
        {badgeShareEnabled && template && visit.status === 'CHECKED_IN' && (
          <ShareBadge visit={visit} orgName={user?.tenant.name ?? ''} template={template} />
        )}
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
