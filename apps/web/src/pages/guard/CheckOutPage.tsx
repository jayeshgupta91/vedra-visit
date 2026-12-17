/**
 * @file pages/guard/CheckOutPage.tsx
 * @module web/pages/guard
 *
 * Check-out (DEMO_PLAN scene 7): scan the QR on the badge with the tablet camera (html5-qrcode,
 * imported lazily so the library only downloads here) or with a USB/Bluetooth scanner (it types
 * the token into the focused box and presses Enter), or find the visitor by name / mobile / badge
 * number and tap "Check out". Success plays a tone, vibrates and shows the visitor card.
 * Governing permission: visit.checkout (route). Uses `POST /visits/checkout`.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Card, Empty, Flex, Input, Typography } from 'antd';
import { CheckCircleFilled, ScanOutlined, SearchOutlined } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { ApiRequestError } from '@/api/client';
import { useCheckout, useVisitList } from '@/api/visits';
import { TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { useLabels } from '@/i18n/labels';
import { formatElapsed } from '@/lib/format';
import { playTone, unlockAudio } from '@/lib/sound';

const READER_ID = 'eg-qr-reader';

/** The check-out page. */
export default function CheckOutPage() {
  const t = useLabels();
  const checkout = useCheckout();
  const [done, setDone] = useState<VisitSummary | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [cameraFailed, setCameraFailed] = useState(false);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [typed, setTyped] = useState('');
  const busy = useRef(false);
  const lastToken = useRef<{ token: string; at: number } | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);
  const results = useVisitList({ status: 'CHECKED_IN', q }, q.length >= 2);

  const run = useCallback(
    (body: { qrToken: string } | { visitId: string }) => {
      if (busy.current) return;
      busy.current = true;
      setErrorText(null);
      checkout.mutate(body, {
        onSuccess: (visit) => {
          playTone('success');
          setDone(visit);
        },
        onError: (error) => {
          playTone('error');
          setDone(null);
          setErrorText(
            error instanceof ApiRequestError && error.code === 'VISIT_NOT_FOUND'
              ? t('checkout.unknownBadge')
              : error instanceof ApiRequestError && error.code === 'INVALID_STATE'
                ? t('checkout.alreadyOut')
                : t(errorLabelKey(error)),
          );
        },
        onSettled: () => {
          busy.current = false;
        },
      });
    },
    [checkout, t],
  );

  // Camera scanner. Started once; stopped when leaving the page so the camera light goes off.
  useEffect(() => {
    let scanner: import('html5-qrcode').Html5Qrcode | null = null;
    let cancelled = false;
    void (async () => {
      try {
        const { Html5Qrcode } = await import('html5-qrcode');
        if (cancelled) return;
        scanner = new Html5Qrcode(READER_ID);
        await scanner.start(
          { facingMode: 'environment' },
          { fps: 10, qrbox: { width: 240, height: 240 } },
          (token) => {
            const now = Date.now();
            // The same badge stays in view for several frames: act once per 4 seconds.
            if (lastToken.current?.token === token && now - lastToken.current.at < 4000) return;
            lastToken.current = { token, at: now };
            run({ qrToken: token });
          },
          () => undefined,
        );
      } catch {
        if (!cancelled) setCameraFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      const s = scanner;
      if (s) {
        void s
          .stop()
          .then(() => s.clear())
          .catch(() => undefined);
      }
    };
    // `run` is stable enough for the scanner callback (it reads refs); restarting the camera on
    // every render would flicker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Clear the result card after a few seconds so the guard sees the scanner ready again.
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDone(null), 6000);
    return () => clearTimeout(id);
  }, [done]);

  return (
    <div style={{ maxWidth: 1000, margin: '0 auto' }} onPointerDown={() => void unlockAudio()}>
      <Typography.Title level={2} style={{ marginTop: 0 }}>
        {t('checkout.title')}
      </Typography.Title>
      <Flex gap={24} wrap align="flex-start">
        <Flex vertical gap={12} style={{ flex: '1 1 340px', minWidth: 300 }}>
          <Typography.Text strong style={{ fontSize: 18 }}>
            <ScanOutlined /> {t('checkout.scan')}
          </Typography.Text>
          <div
            id={READER_ID}
            style={{
              width: '100%',
              minHeight: 260,
              background: '#000',
              borderRadius: 16,
              overflow: 'hidden',
            }}
          />
          {cameraFailed && <Alert type="warning" showIcon title={t('checkout.noCamera')} />}
          <Input
            size="large"
            value={typed}
            placeholder={t('checkout.scanner')}
            aria-label={t('checkout.scanner')}
            onChange={(e) => setTyped(e.target.value)}
            onPressEnter={() => {
              const token = typed.trim();
              setTyped('');
              if (token.length >= 16) run({ qrToken: token });
            }}
          />
        </Flex>

        <Flex vertical gap={12} style={{ flex: '1 1 340px', minWidth: 300 }} aria-live="polite">
          {done && (
            <Card
              style={{ border: '3px solid #389e0d', background: 'rgba(56,158,13,0.1)' }}
              styles={{ body: { padding: 16 } }}
            >
              <Flex gap={16} align="center">
                <VisitorAvatar
                  fileId={done.visitor.photoFileId}
                  name={done.visitor.fullName}
                  size={80}
                />
                <Flex vertical>
                  <Typography.Text strong style={{ fontSize: 22 }}>
                    <CheckCircleFilled style={{ color: '#389e0d' }} /> {t('checkout.done')}
                  </Typography.Text>
                  <Typography.Text strong style={{ fontSize: 20 }}>
                    {done.visitor.fullName}
                  </Typography.Text>
                  <span>
                    <TypeTag type={done.visitorType} /> {done.host.name}
                  </span>
                  <Typography.Text type="secondary">
                    {t('checkout.stayed', {
                      time: formatElapsed(
                        done.checkInAt,
                        done.checkOutAt ? new Date(done.checkOutAt) : new Date(),
                      ),
                    })}
                  </Typography.Text>
                </Flex>
              </Flex>
            </Card>
          )}
          {errorText && <Alert type="error" showIcon title={errorText} />}

          <Typography.Text strong style={{ fontSize: 18 }}>
            <SearchOutlined /> {t('checkout.manual')}
          </Typography.Text>
          <Input
            size="large"
            allowClear
            prefix={<SearchOutlined />}
            placeholder={t('checkout.search')}
            aria-label={t('checkout.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {q.length >= 2 && results.data?.length === 0 && (
            <Empty description={t('checkout.noMatch')} />
          )}
          {(q.length >= 2 ? (results.data ?? []) : []).map((v) => (
            <Flex
              key={v.id}
              gap={12}
              align="center"
              style={{ padding: '8px 0', borderBottom: '1px solid rgba(128,128,128,0.25)' }}
            >
              <VisitorAvatar fileId={v.visitor.photoFileId} name={v.visitor.fullName} size={48} />
              <Flex vertical flex={1}>
                <strong style={{ fontSize: 18 }}>{v.visitor.fullName}</strong>
                <Typography.Text type="secondary">{`${v.visitorType.name} · ${v.host.name} · ${v.visitor.mobileMasked}${v.badgeNo ? ` · #${v.badgeNo}` : ''}`}</Typography.Text>
              </Flex>
              <Button
                key="out"
                type="primary"
                size="large"
                loading={
                  checkout.isPending &&
                  checkout.variables &&
                  'visitId' in checkout.variables &&
                  checkout.variables.visitId === v.id
                }
                onClick={() => run({ visitId: v.id })}
                style={{ minHeight: 56 }}
              >
                {t('checkout.action')}
              </Button>
            </Flex>
          ))}
        </Flex>
      </Flex>
    </div>
  );
}
