/**
 * @file pages/admin/UsersPage.tsx
 * @module web/pages/admin
 *
 * Admin: "Users & hosts" (ADR-025). Two tabs:
 *   - Staff logins (guards, security admins, admins, auditors): `features/admin/users/StaffTab`;
 *   - Employees (hosts): `features/admin/users/EmployeesTab`, shown only to users with
 *     `org.manage` (the API enforces it as well).
 * The active tab is kept in the URL (`?tab=employees`) so a link or a refresh lands on the same
 * tab. Governing permission: user.manage (route in app/routes.tsx). All text via `useLabel`.
 */
import { Tabs, Typography } from 'antd';
import { useSearchParams } from 'react-router';
import { useCan } from '@/auth/authContext';
import { EmployeesTab } from '@/features/admin/users/EmployeesTab';
import { StaffTab } from '@/features/admin/users/StaffTab';
import { useLabels } from '@/i18n/labels';

/** Users & hosts page. */
export default function UsersPage() {
  const t = useLabels();
  const canOrg = useCan('org.manage');
  const [params, setParams] = useSearchParams();
  // `?q=` comes from the Ctrl+K palette: the chosen list opens already filtered on that text.
  const q = params.get('q') ?? '';
  const tab = canOrg && params.get('tab') === 'employees' ? 'employees' : 'staff';

  return (
    <div style={{ maxWidth: 1400 }}>
      <Typography.Title level={2} style={{ marginTop: 0 }}>
        {t('admin.users.title')}
      </Typography.Title>
      <Typography.Paragraph type="secondary">{t('users.intro')}</Typography.Paragraph>
      <Tabs
        size="large"
        activeKey={tab}
        destroyOnHidden
        onChange={(key) =>
          setParams(key === 'employees' ? { tab: 'employees' } : {}, { replace: true })
        }
        items={[
          {
            key: 'staff',
            label: t('users.tab.staff'),
            children: <StaffTab key={q} initialSearch={q} />,
          },
          ...(canOrg
            ? [
                {
                  key: 'employees',
                  label: t('users.tab.employees'),
                  children: <EmployeesTab key={q} initialSearch={q} />,
                },
              ]
            : []),
        ]}
      />
    </div>
  );
}
