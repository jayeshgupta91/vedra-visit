/**
 * @file pages/host/HostSettingsPage.tsx
 * @module web/pages/host
 *
 * Host settings: who is signed in, "Notifications on this device" (turn push alerts on or off and
 * send a test alert: features/push/PushSetupCard.tsx), the Install app button (with the iOS
 * guide), display mode + language and Log out. No specific permission beyond the host area.
 */
import { Card, Flex, Typography } from 'antd';
import { AccountButton } from '@/components/AccountButton';
import { InstallButton } from '@/components/InstallButton';
import { PreferencesPanel } from '@/components/PreferencesInline';
import { PushSetupCard } from '@/features/push/PushSetupCard';
import { useAuth } from '@/auth/authContext';
import { useLabel } from '@/i18n/labels';
import { isIos } from '@/pwa/install';

/** Host settings page. */
export default function HostSettingsPage() {
  const { user } = useAuth();
  return (
    <Flex vertical gap={16}>
      <Typography.Title level={3} style={{ margin: 0 }}>
        {useLabel('host.settings.title')}
      </Typography.Title>

      <Card>
        <Flex vertical gap={12}>
          <Typography.Text strong>
            {useLabel('host.settings.account', { name: user?.name ?? '' })}
          </Typography.Text>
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
