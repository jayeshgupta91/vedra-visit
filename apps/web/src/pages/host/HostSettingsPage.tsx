/**
 * @file pages/host/HostSettingsPage.tsx
 * @module web/pages/host
 *
 * Host settings: who is signed in, display mode + language, the Install app button (with the iOS
 * guide) and Log out. The "Approval notifications" setup (install, allow, test push) is a
 * placeholder card until step 5. No specific permission beyond the host area.
 */
import { Card, Flex, Typography } from 'antd';
import { AccountButton } from '@/components/AccountButton';
import { InstallButton } from '@/components/InstallButton';
import { PreferencesPanel } from '@/components/PreferencesInline';
import { useAuth } from '@/auth/authContext';
import { useLabel } from '@/i18n/labels';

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

      <Card title={useLabel('host.settings.notifications')}>
        <Typography.Paragraph type="secondary">
          {useLabel('host.settings.notifications.help')}
        </Typography.Paragraph>
        {/* TODO(step-5): notification setup (install, allow, send test push) */}
        <Typography.Text>{useLabel('host.settings.notifications.todo')}</Typography.Text>
        <div style={{ marginTop: 12 }}>
          <InstallButton type="primary" block />
        </div>
      </Card>

      <Card>
        <PreferencesPanel />
      </Card>
    </Flex>
  );
}
