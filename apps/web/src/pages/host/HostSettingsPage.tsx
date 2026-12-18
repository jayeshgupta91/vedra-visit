/**
 * @file pages/host/HostSettingsPage.tsx
 * @module web/pages/host
 *
 * Host settings: who is signed in, "Notifications on this device" (turn push alerts on or off and
 * send a test alert: features/push/PushSetupCard.tsx), the Install app button (with the iOS
 * guide), display mode + language and Log out. No specific permission beyond the host area.
 */
import { Card, Flex, Typography, theme } from 'antd';
import { AccountButton } from '@/components/AccountButton';
import { PageHeader } from '@/components/PageHeader';
import { initialsOf } from '@/lib/initials';
import { InstallButton } from '@/components/InstallButton';
import { PreferencesPanel } from '@/components/PreferencesInline';
import { PushSetupCard } from '@/features/push/PushSetupCard';
import { useAuth } from '@/auth/authContext';
import { useLabel } from '@/i18n/labels';
import { isIos } from '@/pwa/install';

/** Host settings page. */
export default function HostSettingsPage() {
  const { user } = useAuth();
  const { token } = theme.useToken();
  return (
    <Flex vertical gap={16}>
      <PageHeader title={useLabel('host.settings.title')} marginBottom={4} />

      <Card>
        <Flex vertical gap={16}>
          <Flex align="center" gap={12}>
            <span
              aria-hidden="true"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                flex: 'none',
                width: 48,
                height: 48,
                borderRadius: '50%',
                background: token.colorPrimary,
                color: token.colorTextLightSolid,
                fontSize: 18,
                fontWeight: 600,
              }}
            >
              {initialsOf(user?.name ?? '')}
            </span>
            <Flex vertical style={{ minWidth: 0 }}>
              <Typography.Text strong style={{ fontSize: 17 }}>
                {useLabel('host.settings.account', { name: user?.name ?? '' })}
              </Typography.Text>
              <Typography.Text type="secondary">{user?.role.name}</Typography.Text>
            </Flex>
          </Flex>
          <AccountButton hideName />
        </Flex>
      </Card>

      <Card title={useLabel('push.title')}>
        <PushSetupCard />
        {/* On iPhone the card itself offers the install guide (alerts need the Home Screen app). */}
        {!isIos() && (
          <div style={{ marginTop: 12 }}>
            <InstallButton type="default" block />
          </div>
        )}
      </Card>

      <Card>
        <PreferencesPanel />
      </Card>
    </Flex>
  );
}
