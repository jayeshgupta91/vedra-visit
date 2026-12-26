/**
 * @file features/ring/RingOverlay.tsx
 * @module web/features/ring
 *
 * The full-screen "ring" a host sees when a visitor is waiting (DEMO_PLAN scene 3): the visitor's
 * photo, name, type, purpose and gate, and two huge buttons, Approve and Reject (Reject asks for
 * optional remarks first). While it is open the phone rings and vibrates (see ApprovalRinger).
 * Props: `visit` (the pending VisitSummary), `onClose` to hide it without deciding ("Later").
 * Governing permission: approval.decide (the host area guard); decisions go to
 * `POST /approvals/:visitId/decision`.
 */
import { useState } from 'react';
import { Alert, Button, Flex, Input, Typography } from 'antd';
import { CheckOutlined, CloseOutlined } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useDecide } from '@/api/visits';
import { TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import { formatClock } from '@/lib/format';
import { useElapsedSince } from './useElapsed';
import { useFormInProgress } from '@/pwa/busy';

/** Props of {@link RingOverlay}. */
export interface RingOverlayProps {
  visit: VisitSummary;
  /** Hide for now (the visit stays pending and shows on the approvals list). */
  onLater: () => void;
}

/** Full-screen approval ring. */
export function RingOverlay({ visit, onLater }: RingOverlayProps) {
  const t = useLabels();
  const mobile = useIsMobile();
  const decide = useDecide();
  const [rejecting, setRejecting] = useState(false);
  const [remarks, setRemarks] = useState('');
  useFormInProgress(remarks !== '');
  const waiting = useElapsedSince(visit.approvalRequestedAt ?? visit.createdAt);

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={t('ring.title')}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2000,
        overflowY: 'auto',
        background: 'linear-gradient(180deg,#0b3d91 0%,#1d4ed8 100%)',
        color: '#fff',
        padding: 'max(16px, env(safe-area-inset-top)) 16px max(16px, env(safe-area-inset-bottom))',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 14,
        textAlign: 'center',
      }}
    >
      <div
        className="eg-ring-pulse"
        style={{ marginTop: 8, fontSize: 18, fontWeight: 700, letterSpacing: 1 }}
      >
        {t('ring.title')} · {formatClock(waiting)}
      </div>
      {/* The visitor's details sit in one soft panel so the two buttons below are the only strong shapes. */}
      <Flex
        vertical
        align="center"
        gap={12}
        style={{
          width: '100%',
          maxWidth: 480,
          padding: '20px 16px',
          borderRadius: 20,
          background: 'rgba(255,255,255,0.12)',
          border: '1px solid rgba(255,255,255,0.25)',
        }}
      >
        <div
          style={{ border: '6px solid #fff', borderRadius: 24, overflow: 'hidden', lineHeight: 0 }}
        >
          <VisitorAvatar
            fileId={visit.visitor.photoFileId}
            name={visit.visitor.fullName}
            size={mobile ? 150 : 200}
            zoomable
            zoomZIndex={2100}
            shape="square"
          />
        </div>
        <Typography.Title
          level={1}
          style={{ color: '#fff', margin: 0, fontSize: mobile ? 28 : 34, overflowWrap: 'anywhere' }}
        >
          {visit.visitor.fullName}
        </Typography.Title>
        <TypeTag type={visit.visitorType} />
        <Typography.Text style={{ color: '#fff', fontSize: 20 }}>
          {t('ring.purpose', { purpose: visit.purpose })}
        </Typography.Text>
        {visit.gateIn && (
          <Typography.Text style={{ color: 'rgba(255,255,255,0.85)', fontSize: 16 }}>
            {t('ring.gate', { gate: visit.gateIn.name })}
          </Typography.Text>
        )}
      </Flex>

      {decide.isError && (
        <Alert
          type="error"
          showIcon
          title={t(errorLabelKey(decide.error))}
          style={{ width: '100%', maxWidth: 480 }}
        />
      )}

      {rejecting ? (
        <Flex vertical gap={10} style={{ width: '100%', maxWidth: 480 }}>
          <Input.TextArea
            rows={3}
            maxLength={300}
            autoFocus
            value={remarks}
            placeholder={t('ring.reject.remarks')}
            aria-label={t('ring.reject.remarks')}
            onChange={(e) => setRemarks(e.target.value)}
          />
          <Button
            danger
            type="primary"
            size="large"
            loading={decide.isPending}
            style={{ minHeight: 64, fontSize: 22 }}
            onClick={() =>
              decide.mutate({
                visitId: visit.id,
                decision: 'REJECT',
                remarks: remarks.trim() || undefined,
              })
            }
          >
            {t('ring.reject.confirm')}
          </Button>
          <Button size="large" style={{ minHeight: 56 }} onClick={() => setRejecting(false)}>
            {t('common.back')}
          </Button>
        </Flex>
      ) : (
        <Flex vertical gap={12} style={{ width: '100%', maxWidth: 480, marginTop: 8 }}>
          <Button
            type="primary"
            size="large"
            icon={<CheckOutlined />}
            loading={decide.isPending}
            style={{
              minHeight: 88,
              fontSize: 30,
              fontWeight: 700,
              background: '#389e0d',
              borderColor: '#389e0d',
            }}
            onClick={() => decide.mutate({ visitId: visit.id, decision: 'APPROVE' })}
          >
            {t('ring.approve')}
          </Button>
          <Button
            danger
            type="primary"
            size="large"
            icon={<CloseOutlined />}
            disabled={decide.isPending}
            style={{ minHeight: 72, fontSize: 24 }}
            onClick={() => setRejecting(true)}
          >
            {t('ring.reject')}
          </Button>
          <Button type="link" style={{ color: '#fff', minHeight: 44 }} onClick={onLater}>
            {t('ring.later')}
          </Button>
        </Flex>
      )}
    </div>
  );
}
