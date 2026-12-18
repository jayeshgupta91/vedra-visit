/**
 * @file pages/host/NewInvitePage.tsx
 * @module web/pages/host
 *
 * Host: "Invite visitors" (`/host/invites/new`). A back link to "My invites" and the shared
 * `InviteForm` (date and time, place, type, purpose, note, people, summary, save).
 * Governing permission: invite.create or invite.manage (route); `invite.enabled` is checked by the form.
 */
import { Button, Flex, Typography } from 'antd';
import { ArrowLeftOutlined } from '@ant-design/icons';
import { Link } from 'react-router';
import { InviteForm } from '@/features/invites/InviteForm';
import { useLabels } from '@/i18n/labels';

/** The host's new-invite page. */
export default function NewInvitePage() {
  const t = useLabels();
  return (
    <Flex vertical gap={12} style={{ maxWidth: 720, margin: '0 auto', width: '100%' }}>
      <Link to="/host/invites" style={{ alignSelf: 'flex-start' }}>
        <Button type="text" icon={<ArrowLeftOutlined />} style={{ minHeight: 44 }}>
          {t('inv.mine.title')}
        </Button>
      </Link>
      <Typography.Title level={3} style={{ margin: 0 }}>
        {t('inv.new.title')}
      </Typography.Title>
      <Typography.Text type="secondary">{t('inv.new.subtitle')}</Typography.Text>
      <InviteForm />
    </Flex>
  );
}
