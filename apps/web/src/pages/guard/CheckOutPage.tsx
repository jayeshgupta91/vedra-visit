/**
 * @file pages/guard/CheckOutPage.tsx
 * @module web/pages/guard
 *
 * Check-out (DEMO_PLAN scene 7). Both options are shown first; the camera only starts when the
 * guard taps "Scan badge with camera". Scan the QR on the badge with the tablet camera (html5-qrcode,
 * imported lazily so the library only downloads here) or with a USB/Bluetooth scanner (it types
 * the token into the focused box and presses Enter), or find the visitor by name / mobile / badge
 * number and tap "Check out". Success plays a tone, vibrates and shows the visitor card.
 * Before anything is typed, the list shows everyone inside (photo, type, host, badge), from the same
 * live query as the Inside tab (`useInside`), with skeleton rows while it loads; typing 2+
 * characters switches to the server search.
 * Governing permission: visit.checkout (route). Uses `POST /visits/checkout`.
 *
 * "Met host" (ADR-050): each search result shows "Met host · 11:42" or "Not met yet", and the
 * visitor card after a check-out warns "Host had not confirmed the meeting." when so. A QR scan
 * checks out at once, so the card is where a scanned visitor's warning shows. It never blocks.
 *
 * Undo (ADR-034): the visitor card shows an "Undo check-out (mm:ss)" button until
 * `VisitDetail.checkoutUndoUntil` (`visit.checkoutUndoSeconds` after the check-out; the card stays
 * on screen that long). Undo asks for a reason and restores the visit and its badge.
 *
 * Offline (SYSTEM_DESIGN §9.2): when the call fails with a connection error (OFFLINE, TIMEOUT,
 * NETWORK_ERROR) the check-out is kept in the offline queue (offline/offlineSync.ts) and the guard
 * is told it is saved and will be sent by itself. The visitor card is NOT shown (nothing is
 * confirmed yet). While the search cannot reach the server it filters the saved "Inside now"
 * copy by name or badge number, so a visitor can still be chosen and queued.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, Empty, Flex, Input, Skeleton, Typography, theme } from 'antd';
import { CameraOutlined, CheckCircleFilled, ScanOutlined, SearchOutlined } from '@ant-design/icons';
import type { VisitSummary } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { PageHeader } from '@/components/PageHeader';
import { ApiRequestError, isConnectionError } from '@/api/client';
import { CheckoutQueuedError, useCheckout, useInside, useVisit, useVisitList } from '@/api/visits';
import { useConfig } from '@/config/appConfig';
import { HostMetTag } from '@/features/visit/HostMet';
import { needsMetWarning } from '@/features/visit/hostMetModel';
import { UndoCheckoutButton } from '@/features/visit/UndoCheckout';
import { TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { useLabels } from '@/i18n/labels';
import { formatDateTime, formatElapsed } from '@/lib/format';
import { useCheckoutQueue, useInsideCopy } from '@/offline/offlineSync';
import { playTone, unlockAudio } from '@/lib/sound';
import { visitorMobileText } from '@/lib/visitorMobile';

const READER_ID = 'eg-qr-reader';

/** How long the visitor card stays at least (ms), and at most while an undo window is open. */
const CARD_MIN_MS = 6000;
const CARD_MAX_MS = 10 * 60_000;

/** The check-out page. */
export default function CheckOutPage() {
  const t = useLabels();
  const { token } = theme.useToken();
  const checkout = useCheckout();
  const [done, setDone] = useState<VisitSummary | null>(null);
  // Set after a successful undo: the card is replaced by a confirmation.
  const [undone, setUndone] = useState<VisitSummary | null>(null);
  const { checkoutUndoSeconds, offlineCheckoutMaxHours } = useConfig();
  // The authoritative end of the undo window comes from the visit detail; until it arrives (or when
  // the user cannot read it) it is computed from the check-out time and `visit.checkoutUndoSeconds`.
  const doneDetail = useVisit(done?.id);
  const computedUntil =
    done?.checkOutAt && checkoutUndoSeconds > 0
      ? new Date(new Date(done.checkOutAt).getTime() + checkoutUndoSeconds * 1000).toISOString()
      : null;
  const undoUntil = doneDetail.data ? (doneDetail.data.checkoutUndoUntil ?? null) : computedUntil;
  const [errorText, setErrorText] = useState<string | null>(null);
  // Set when the last check-out was saved on this device instead of being sent.
  const [queuedText, setQueuedText] = useState<string | null>(null);
  const [cameraFailed, setCameraFailed] = useState(false);
  // The camera starts only when the guard taps "Scan badge with camera": opening check-out shows
  // both options (scan or find the visitor) and never switches the camera on by itself.
  const [cameraOn, setCameraOn] = useState(false);
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [typed, setTyped] = useState('');
  const busy = useRef(false);
  const lastToken = useRef<{ token: string; at: number } | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);
  const searching = q.length >= 2;
  const results = useVisitList({ status: 'CHECKED_IN', q }, searching);
  // Nothing typed: everyone inside, from the Inside tab's live query (shared cache, polled).
  const inside = useInside();
  const list = searching ? results : inside;
  // The server cannot be reached: use the saved "Inside now" copy instead (names + badge only).
  const savedCopy = useInsideCopy();
  const queue = useCheckoutQueue();
  const searchOffline = list.isError && isConnectionError(list.error);
  const offlineMatches = useMemo(() => {
    if (!searchOffline || !savedCopy) return [];
    const needle = searching ? q.toLowerCase() : '';
    // Someone already queued for check-out is no longer "inside" from the guard's point of view.
    const queued = new Set(queue.items.filter((i) => i.kind === 'visit').map((i) => i.ref));
    return savedCopy.rows.filter(
      (r) =>
        !queued.has(r.id) &&
        (needle === '' ||
          r.fullName.toLowerCase().includes(needle) ||
          (r.badgeNo ?? '').toLowerCase() === needle),
    );
  }, [searchOffline, savedCopy, searching, q, queue.items]);
  const rows = searchOffline ? [] : (list.data ?? []);

  const run = useCallback(
    (body: { qrToken: string } | { visitId: string }, badgeNo?: string | null) => {
      if (busy.current) return;
      busy.current = true;
      setErrorText(null);
      setQueuedText(null);
      checkout.mutate(
        { ...body, badgeNo },
        {
          onSuccess: (visit) => {
            playTone('success');
            setUndone(null);
            setDone(visit);
          },
          onError: (error) => {
            setDone(null);
            // Kept on this device by `useCheckout`, to be sent later.
            if (error instanceof CheckoutQueuedError) {
              playTone('success');
              setQueuedText(t('checkout.queued', { count: error.pending }));
              return;
            }
            playTone('error');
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
        },
      );
    },
    [checkout, t],
  );

  // Camera scanner. Started when the guard turns it on; stopped when turned off or when leaving
  // the page, so the camera light goes off.
  useEffect(() => {
    if (!cameraOn) return;
    let scanner: import('html5-qrcode').Html5Qrcode | null = null;
    let cancelled = false;
    // `stop()` throws at once (not a rejected promise) when the camera is not scanning: still
    // starting, or it never started. Uncaught in an effect cleanup it takes the whole page down.
    const release = (s: import('html5-qrcode').Html5Qrcode) => {
      try {
        void s
          .stop()
          .then(() => s.clear())
          .catch(() => undefined);
      } catch {
        // Nothing to stop.
      }
    };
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
        // Left the page (or stopped the camera) while it was still starting.
        if (cancelled) release(scanner);
      } catch {
        if (!cancelled) setCameraFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      if (scanner) release(scanner);
    };
    // `run` is stable enough for the scanner callback (it reads refs); restarting the camera on
    // every render would flicker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraOn]);

  // Clear the result card after a few seconds so the guard sees the scanner ready again; while an
  // undo window is open it stays, so the Undo button does not vanish under the guard's finger.
  useEffect(() => {
    if (!done) return;
    const windowMs = undoUntil ? new Date(undoUntil).getTime() - Date.now() : 0;
    const id = setTimeout(
      () => setDone(null),
      Math.min(CARD_MAX_MS, Math.max(CARD_MIN_MS, windowMs)),
    );
    return () => clearTimeout(id);
  }, [done, undoUntil]);

  // A new check-out replaces the "undone" confirmation after a while.
  useEffect(() => {
    if (!undone) return;
    const id = setTimeout(() => setUndone(null), 10_000);
    return () => clearTimeout(id);
  }, [undone]);

  const rowStyle = {
    padding: '10px 0',
    borderBottom: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
  };

  return (
    <div style={{ maxWidth: 1000, margin: '0 auto' }} onPointerDown={() => void unlockAudio()}>
      <PageHeader size="large" title={t('checkout.title')} />
      <Flex gap={16} wrap align="flex-start">
        <Card
          title={
            <span>
              <ScanOutlined /> {t('checkout.scan')}
            </span>
          }
          style={{ flex: '1 1 340px', minWidth: 'min(100%, 300px)' }}
          styles={{ body: { padding: 16 } }}
        >
          <Flex vertical gap={12}>
            {cameraOn ? (
              <>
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
                <Button size="large" block onClick={() => setCameraOn(false)}>
                  {t('checkout.stopCamera')}
                </Button>
              </>
            ) : (
              <Button
                type="primary"
                size="large"
                block
                icon={<CameraOutlined />}
                style={{ minHeight: 64 }}
                onClick={() => {
                  setCameraFailed(false);
                  setCameraOn(true);
                }}
              >
                {t('checkout.startCamera')}
              </Button>
            )}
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
        </Card>

        <Flex
          vertical
          gap={12}
          style={{ flex: '1 1 340px', minWidth: 'min(100%, 300px)' }}
          aria-live="polite"
        >
          {done && (
            <Card
              style={{
                border: `${token.lineWidth * 2}px solid ${token.colorSuccess}`,
                background: token.colorSuccessBg,
              }}
              styles={{ body: { padding: 16 } }}
            >
              <Flex gap={16} align="center">
                <VisitorAvatar
                  fileId={done.visitor.photoFileId}
                  name={done.visitor.fullName}
                  size={80}
                  zoomable
                />
                <Flex vertical>
                  <Typography.Text strong style={{ fontSize: 22 }}>
                    <CheckCircleFilled style={{ color: token.colorSuccess }} /> {t('checkout.done')}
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
              {needsMetWarning(done) && (
                <Alert
                  type="warning"
                  showIcon
                  role="alert"
                  style={{ marginTop: 12 }}
                  title={t('met.warning.checkout')}
                />
              )}
              {done.hostMetAt && (
                <div style={{ marginTop: 8 }}>
                  <HostMetTag visit={done} />
                </div>
              )}
              <div style={{ marginTop: 12 }}>
                <UndoCheckoutButton
                  visitId={done.id}
                  visitorName={done.visitor.fullName}
                  until={undoUntil}
                  onUndone={(visit) => {
                    setDone(null);
                    setUndone(visit);
                  }}
                />
              </div>
            </Card>
          )}
          {undone && (
            <Alert
              type="success"
              showIcon
              role="status"
              title={t('undo.done', { name: undone.visitor.fullName })}
            />
          )}
          {queuedText && (
            <Alert
              type="warning"
              showIcon
              role="status"
              title={queuedText}
              description={t('checkout.queued.time', { hours: offlineCheckoutMaxHours })}
            />
          )}
          {errorText && <Alert type="error" showIcon title={errorText} />}

          <Card
            title={
              <span>
                <SearchOutlined /> {t('checkout.manual')}
              </span>
            }
            styles={{ body: { padding: 16 } }}
          >
            <Flex vertical gap={8}>
              <Input
                size="large"
                allowClear
                prefix={<SearchOutlined />}
                placeholder={t('checkout.search')}
                aria-label={t('checkout.search')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {searchOffline && (
                <Alert
                  type="warning"
                  showIcon
                  title={
                    savedCopy
                      ? t('checkout.offlineList', { time: formatDateTime(savedCopy.savedAt) })
                      : t(errorLabelKey(results.error))
                  }
                />
              )}
              {searchOffline &&
                offlineMatches.map((r) => (
                  <Flex key={r.id} gap={12} align="center" style={rowStyle}>
                    <Flex vertical flex={1}>
                      <strong style={{ fontSize: 18 }}>{r.fullName}</strong>
                      <Typography.Text type="secondary">{`${r.typeName} · ${r.hostName}${r.badgeNo ? ` · #${r.badgeNo}` : ''}`}</Typography.Text>
                    </Flex>
                    <Button
                      type="primary"
                      size="large"
                      onClick={() => run({ visitId: r.id }, r.badgeNo)}
                      style={{ minHeight: 56 }}
                    >
                      {t('checkout.action')}
                    </Button>
                  </Flex>
                ))}
              {!searchOffline && list.isLoading && (
                <Flex vertical gap={8} aria-busy="true" aria-label={t('common.loading')}>
                  {[0, 1, 2].map((i) => (
                    <Flex key={i} gap={12} align="center" style={rowStyle}>
                      <Skeleton.Avatar active size={48} />
                      <Skeleton
                        active
                        title={{ width: '50%' }}
                        paragraph={{ rows: 1, width: '80%' }}
                      />
                    </Flex>
                  ))}
                </Flex>
              )}
              {!searchOffline && !list.isLoading && list.data && (
                <Typography.Text type="secondary">
                  {searching
                    ? t('checkout.matches', { count: rows.length })
                    : t('checkout.insideCount', { count: rows.length })}
                </Typography.Text>
              )}
              {!searchOffline && list.data?.length === 0 && (
                <Empty description={t(searching ? 'checkout.noMatch' : 'checkout.nobodyInside')} />
              )}
              {rows.map((v) => (
                <Flex key={v.id} gap={12} align="center" style={rowStyle}>
                  <VisitorAvatar
                    fileId={v.visitor.photoFileId}
                    name={v.visitor.fullName}
                    size={48}
                    zoomable
                  />
                  <Flex vertical flex={1} style={{ minWidth: 0, overflowWrap: 'break-word' }}>
                    <strong style={{ fontSize: 18 }}>{v.visitor.fullName}</strong>
                    <Typography.Text type="secondary">{`${v.visitorType.name} · ${v.host.name} · ${visitorMobileText(v.visitor)}${v.badgeNo ? ` · #${v.badgeNo}` : ''}`}</Typography.Text>
                    <div>
                      <HostMetTag visit={v} />
                    </div>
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
                    onClick={() => run({ visitId: v.id }, v.badgeNo)}
                    style={{ minHeight: 56 }}
                  >
                    {t('checkout.action')}
                  </Button>
                </Flex>
              ))}
            </Flex>
          </Card>
        </Flex>
      </Flex>
    </div>
  );
}
