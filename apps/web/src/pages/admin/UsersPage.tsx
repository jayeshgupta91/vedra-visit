/**
 * @file pages/admin/UsersPage.tsx
 * @module web/pages/admin
 *
 * Admin: "Users" (ADR-041). ONE list of everybody who can sign in (guards, hosts, admins,
 * auditors, directors): `features/admin/users/UsersList`, with the add / edit drawer, password
 * dialog and the "Import users" wizard. `?q=` (from the Ctrl+K palette) opens the list already
 * filtered on that text. Governing permission: user.manage (route in app/routes.tsx). All text via
 * `useLabel`.
 */
import { Typography } from 'antd';
import { useSearchParams } from 'react-router';
import { UsersList } from '@/features/admin/users/UsersList';
import { useLabels } from '@/i18n/labels';

/** Users page. */
export default function UsersPage() {
  const t = useLabels();
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';

  return (
    <div style={{ maxWidth: 1400 }}>
      <Typography.Title level={2} style={{ marginTop: 0 }}>
        {t('admin.users.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary">{t('users.intro')}</Typography.Paragraph>
      <UsersList key={q} initialSearch={q} />
    </div>
  );
}
