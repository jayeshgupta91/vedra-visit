/**
 * @file features/gate/CallHostPrompt.tsx
 * @module web/features/gate
 *
 * The gate prompt "call the host" (SYSTEM_DESIGN §6.5): when the notification ladder raises
 * `approval.callHost`, a banner sticks to the top of every guard screen: who is waiting for whom,
 * a big Call button (`tel:` with the host's dialable phone, only returned to users with
 * `visit.checkin`), "Open" (the waiting screen) and "Dismiss". Names are fetched by visit id
 * (`GET /visits/:id`); the event itself carries ids only. It vanishes once the visit is no longer
 * waiting. Loaded lazily by the guard layout only when a request exists (a separate chunk, not in
 * the guard route's budget). Governing permission: `visit.checkin` (the layout mounts it only then).
 */
import { useEffect } from 'react';
import { Button, Flex, Typography } from 'antd';
import { CloseOutlined, PhoneOutlined } from '@ant-design/icons';
import { Link } from 'react-router';
import { useVisit } from '@/api/visits';
import { useLabels } from '@/i18n/labels';
// The guard layout does not load the lazy screen labels; this prompt uses some of them.
import '@/i18n/screens';
import { dismissCallHost, useCallHostRequests } from '@/live/gatePrompts';
import { playTone } from '@/lib/sound';

/** A dialable phone: digits with an optional leading plus. */
const DIALABLE = /^\+?\d{10,13}$/;

/** One banner for one waiting visit. */
function PromptBanner({ visitId }: { visitId: string }) {
  const t = useLabels();
  const query = useVisit(visitId, true);
  const visit = query.data;

  // Sound and vibration once, when the banner appears: the guard may be looking at a visitor.
  useEffect(() => {
    navigator.vibrate?.([200, 100, 200]);
    playTone('error');
  }, []);

  // The visit was decided or left the queue: nothing to call about any more.
  const stillWaiting = !visit || visit.status === 'PENDING_APPROVAL';
  useEffect(() => {
    if (!stillWaiting) dismissCallHost(visitId);
  }, [stillWaiting, visitId]);
  if (!stillWaiting) return null;

  const phone = visit?.hostPhone ?? null;
  const dialable = phone !== null && DIALABLE.test(phone);
  return (
    <div
      role="alert"
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 150,
        background: '#fff7e6',
        color: '#111',
        borderBottom: '3px solid #fa8c16',
        padding: '10px 16px',
      }}
    >
      <Flex align="center" gap={12} wrap justify="space-between">
        <Typography.Text strong style={{ fontSize: 18, color: '#111', flex: '1 1 260px' }}>
          {visit
            ? t('callHost.prompt', { host: visit.host.name, visitor: visit.visitor.fullName })
            : t('callHost.prompt.generic')}
        </Typography.Text>
        <Flex gap={8} wrap>
          {dialable && (
            <Button
              type="primary"
              size="large"
              icon={<PhoneOutlined />}
              href={`tel:${phone}`}
              style={{ minHeight: 56 }}
            >
              {t('callHost.call')}
            </Button>
          )}
          <Link to={`/guard/visit/${visitId}`}>
            <Button size="large" style={{ minHeight: 56 }}>
              {t('callHost.open')}
            </Button>
          </Link>
          <Button
            size="large"
            icon={<CloseOutlined />}
            aria-label={t('callHost.dismiss')}
            style={{ minHeight: 56 }}
            onClick={() => dismissCallHost(visitId)}
          />
        </Flex>
      </Flex>
    </div>
  );
}

/** The prompt for the newest undismissed call-host request. Renders nothing without one. */
export default function CallHostPrompt() {
  const requests = useCallHostRequests();
  const current = [...requests].reverse().find((r) => !r.dismissed);
  if (!current) return null;
  return <PromptBanner key={`${current.visitId}:${current.at}`} visitId={current.visitId} />;
}
