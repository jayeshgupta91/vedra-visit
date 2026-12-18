/**
 * @file pages/host/NewInvitePage.tsx
 * @module web/pages/host
 *
 * Host: "Invite visitors" (`/host/invites/new`). A back link to "My invites" and the shared
 * `InviteForm` (date and time, place, type, purpose, note, people, summary, save).
 * Governing permission: invite.create or invite.manage (route); `invite.enabled` is checked by the form.
 */
import { Button, Flex } from 'antd';
import { ArrowLeftOutlined } from '@ant-design/icons';
import { Link } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { InviteForm } from '@/features/invites/InviteForm';
import { useLabels } from '@/i18n/labels';

/** The host's new-invite page. */
export default function NewInvitePage() {
  const t = useLabels();
  return (
    <Flex vertical gap={4} style={{ maxWidth: 720, margin: '0 auto', width: '100%' }}>
      <PageHeader
        title={t('inv.new.title')}
        marginBottom={8}
        description={t('inv.new.subtitle')}
        eyebrow={
          <Link to="/host/invites">
            <Button type="text" icon={<ArrowLeftOutlined />} style={{ marginInlineStart: -12 }}>
              {t('inv.mine.title')}
            </Button>
          </Link>
        }
      />
      <InviteForm />
    </Flex>
  );
}
