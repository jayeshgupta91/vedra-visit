/**
 * @file pages/admin/UserActivityPage.tsx
 * @module web/pages/admin
 *
 * Admin and auditor: "User activity", everything one staff user did, from the audit trail
 * (`GET /audit/logs?actorId=`; SYSTEM_DESIGN §11.7). The person is chosen in the URL
 * (`?user=<id>`, set by the "Activity" button of the staff drawer) or, with `user.manage`, from
 * a search list on the page. Without `user.manage` the list of people cannot be read, so the page
 * says so instead of showing an empty picker. Viewing is itself audited by the server.
 * Governing permission: audit.view (route); the picker needs user.manage.
 */
import { Flex, Select, Typography } from 'antd';
import { useSearchParams } from 'react-router';
import { useStaffUsers } from '@/api/adminUsers';
import { useCan } from '@/auth/authContext';
import { EmptyState } from '@/components/EmptyState';
import { AuditLogView } from '@/features/audit/AuditLogView';
import { useLabels } from '@/i18n/labels';

/** Matches a user id (UUID) so a hand-edited URL cannot send nonsense to the API. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** User activity page. */
export default function UserActivityPage() {
  const t = useLabels();
  const [params, setParams] = useSearchParams();
  const canPick = useCan('user.manage');
  const staff = useStaffUsers({}, canPick);
  const raw = params.get('user') ?? '';
  const userId = UUID.test(raw) ? raw : undefined;
  const name = staff.data?.find((u) => u.id === userId)?.name;

  return (
    <div style={{ maxWidth: 1300 }}>
      {/* With a person chosen the audit view below carries the page heading. */}
      {!userId && (
        <Typography.Title level={2} style={{ marginTop: 0 }}>
          {t('a7.activity.title')}
        </Typography.Title>
      )}
      <Typography.Paragraph type="secondary">{t('a7.activity.intro')}</Typography.Paragraph>
      {canPick && (
        <Flex style={{ marginBottom: 16 }}>
          <Select
            allowClear
            size="large"
            showSearch={{ optionFilterProp: 'label' }}
            style={{ width: '100%', maxWidth: 420 }}
            aria-label={t('a7.activity.pick')}
            placeholder={t('a7.activity.pick')}
            loading={staff.isLoading}
            value={userId}
            onChange={(id?: string) => setParams(id ? { user: id } : {}, { replace: true })}
            options={(staff.data ?? []).map((u) => ({
              value: u.id,
              label: `${u.name} (${u.role.name})`,
            }))}
          />
        </Flex>
      )}
      {userId ? (
        // Keyed so switching person starts a fresh list (filters, paging, open drawer).
        <AuditLogView
          key={userId}
          actorId={userId}
          title={name ? t('a7.activity.titleFor', { name }) : t('a7.activity.title')}
        />
      ) : (
        <EmptyState
          title={t('a7.activity.none')}
          description={canPick ? t('a7.activity.noneHint') : t('a7.activity.noneNoAccess')}
        />
      )}
    </div>
  );
}
