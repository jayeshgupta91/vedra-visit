/**
 * @file features/push/PushSetupCard.tsx
 * @module web/features/push
 *
 * The content of "Notifications on this device" (SYSTEM_DESIGN §6.3 host onboarding, §9.2 push):
 * turn alerts on for this browser (permission, subscription, registration with the server), turn
 * them off, and send a test alert. It explains in plain words why alerts cannot be turned on here:
 *   - the server has no VAPID keys (`GET /push/public-key` → `enabled: false`);
 *   - iPhone: the app must be added to the Home Screen first (the install guide opens from here);
 *   - the browser has no Web Push, or the user blocked notifications;
 *   - the endpoint was refused (400 PUSH_ENDPOINT_NOT_ALLOWED) or the test failed (409 PUSH_NOT_CONFIGURED).
 * A random `deviceId` (localStorage) lets the card recognise this device in the server's list.
 * Used on the host settings page and inside the inbox drawer, so every role can set it up.
 * Governing permission: none (signed in; own devices only). No personal data is stored here.
 */
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Flex, Skeleton, Typography } from 'antd';
import { BellOutlined, SendOutlined } from '@ant-design/icons';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import {
  usePushDevices,
  usePushPublicKey,
  useRegisterPush,
  useSendPushTest,
  useUnregisterPush,
} from '@/api/push';
import { ErrorState } from '@/components/ErrorState';
import { InstallButton } from '@/components/InstallButton';
import { useLabels } from '@/i18n/labels';
import { formatDateTime } from '@/lib/format';
import { isIos, isStandalone } from '@/pwa/install';
import { currentSubscription, PushClientError, subscribeThisDevice } from './pushClient';
import { detectPushSupport, getDeviceId, type PushSupport } from './pushModel';

/** Reads what this browser can do right now. */
function readSupport(): PushSupport {
  return detectPushSupport({
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    hasNotification: 'Notification' in window,
    permission: 'Notification' in window ? Notification.permission : 'default',
    isIos: isIos(),
    isStandalone: isStandalone(),
  });
}

/** The card body. */
export function PushSetupCard() {
  const t = useLabels();
  const key = usePushPublicKey();
  const devices = usePushDevices();
  const register = useRegisterPush();
  const unregister = useUnregisterPush();
  const test = useSendPushTest();
  const [support, setSupport] = useState<PushSupport>(readSupport);
  // Whether THIS browser holds a push subscription (null while unknown).
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  // A message from the last action (browser or server side), already translated.
  const [notice, setNotice] = useState<{ type: 'error' | 'success' | 'info'; text: string } | null>(
    null,
  );
  const [working, setWorking] = useState(false);

  const refreshLocal = useCallback(async () => {
    let has = false;
    try {
      has = (await currentSubscription()) !== null;
    } catch {
      // No worker or blocked: not subscribed.
    }
    // State is set after the await, never synchronously inside an effect.
    setSubscribed(has);
    setSupport(readSupport());
  }, []);
  // Initial read of this browser's subscription (state is set in the promise callbacks).
  useEffect(() => {
    let cancelled = false;
    currentSubscription().then(
      (sub) => {
        if (cancelled) return;
        setSubscribed(sub !== null);
        setSupport(readSupport());
      },
      () => {
        if (!cancelled) setSubscribed(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const deviceId = getDeviceId();
  const thisDevice = devices.data?.find((d) => d.deviceId === deviceId) ?? null;
  // On = the browser subscribed AND the server knows this device.
  const isOn = subscribed === true && thisDevice !== null;
  const otherDevices = (devices.data?.length ?? 0) - (thisDevice ? 1 : 0);

  const turnOn = async (publicKey: string) => {
    setWorking(true);
    setNotice(null);
    try {
      const body = await subscribeThisDevice(publicKey);
      await register.mutateAsync(body);
      setNotice({ type: 'success', text: t('push.on.done') });
    } catch (error) {
      if (error instanceof PushClientError) {
        setNotice({ type: 'error', text: t(`push.err.${error.code}`) });
      } else {
        // PUSH_ENDPOINT_NOT_ALLOWED and connection errors use the shared error texts.
        setNotice({ type: 'error', text: t(errorLabelKey(error)) });
      }
    } finally {
      await refreshLocal();
      setWorking(false);
    }
  };

  const turnOff = async () => {
    setWorking(true);
    setNotice(null);
    try {
      const sub = await currentSubscription();
      if (sub) {
        // Server first: if we are offline nothing changes and the user can simply retry.
        await unregister.mutateAsync(sub.endpoint).catch((error: unknown) => {
          // Already gone on the server is the outcome we wanted.
          if (!(error instanceof ApiRequestError && error.code === 'PUSH_SUBSCRIPTION_NOT_FOUND'))
            throw error;
        });
        await sub.unsubscribe().catch(() => false);
      }
      setNotice({ type: 'info', text: t('push.off.done') });
    } catch (error) {
      setNotice({ type: 'error', text: t(errorLabelKey(error)) });
    } finally {
      await refreshLocal();
      setWorking(false);
    }
  };

  const sendTest = () => {
    setNotice(null);
    test.mutate(undefined, {
      onSuccess: (result) =>
        setNotice(
          result.devices > 0
            ? { type: 'success', text: t('push.test.sent') }
            : { type: 'info', text: t('push.test.inboxOnly') },
        ),
      onError: (error) => setNotice({ type: 'error', text: t(errorLabelKey(error)) }),
    });
  };

  if (key.isLoading || devices.isLoading) return <Skeleton active paragraph={{ rows: 3 }} />;
  if (key.isError || !key.data) {
    return (
      <ErrorState error={key.error} retrying={key.isFetching} onRetry={() => void key.refetch()} />
    );
  }

  const serverOff = !key.data.enabled || !key.data.publicKey;
  const publicKey = key.data.publicKey;
  // What blocks turning it on, in plain words (the first that applies).
  const blocker: { type: 'warning' | 'info'; text: string } | null = serverOff
    ? { type: 'info', text: t('push.serverOff') }
    : support === 'ios-install'
      ? { type: 'warning', text: t('push.ios') }
      : support === 'unsupported'
        ? { type: 'warning', text: t('push.unsupported') }
        : support === 'denied'
          ? { type: 'warning', text: t('push.denied') }
          : null;

  return (
    <Flex vertical gap={12}>
      <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
        {t('push.intro')}
      </Typography.Paragraph>

      {blocker && <Alert type={blocker.type} showIcon title={blocker.text} />}
      {support === 'ios-install' && <InstallButton type="primary" block />}

      {!blocker && (
        <Typography.Text strong role="status">
          {isOn ? t('push.status.on') : t('push.status.off')}
        </Typography.Text>
      )}
      {isOn && thisDevice?.lastOkAt && (
        <Typography.Text type="secondary">
          {t('push.lastOk', { time: formatDateTime(thisDevice.lastOkAt) })}
        </Typography.Text>
      )}
      {isOn && thisDevice && thisDevice.failedCount > 0 && (
        <Alert type="warning" showIcon title={t('push.failing')} />
      )}
      {otherDevices > 0 && (
        <Typography.Text type="secondary">
          {t('push.otherDevices', { count: otherDevices })}
        </Typography.Text>
      )}

      {notice && <Alert type={notice.type} showIcon role="status" title={notice.text} />}

      {!blocker && publicKey && (
        <Flex gap={8} wrap>
          {isOn ? (
            <Button
              size="large"
              style={{ minHeight: 56 }}
              loading={working}
              onClick={() => void turnOff()}
            >
              {t('push.turnOff')}
            </Button>
          ) : (
            <Button
              type="primary"
              size="large"
              icon={<BellOutlined />}
              style={{ minHeight: 56 }}
              loading={working}
              onClick={() => void turnOn(publicKey)}
            >
              {t('push.turnOn')}
            </Button>
          )}
          {isOn && (
            <Button
              size="large"
              icon={<SendOutlined />}
              style={{ minHeight: 56 }}
              loading={test.isPending}
              onClick={sendTest}
            >
              {t('push.test')}
            </Button>
          )}
        </Flex>
      )}
      {!blocker && publicKey && (
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          {t('push.batterySaver')}
        </Typography.Paragraph>
      )}
    </Flex>
  );
}
