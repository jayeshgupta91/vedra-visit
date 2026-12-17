/**
 * @file pages/NoAccessPage.tsx
 * @module web/pages
 *
 * Shown to a logged-in user whose role has no screen in the web app (for example a custom role
 * with no permissions). Explains it in plain words and offers Log out. Route `/no-access`.
 */
import { Result } from 'antd';
import { AccountButton } from '@/components/AccountButton';
import { useLabel } from '@/i18n/labels';

/** The "no access" page. */
export default function NoAccessPage() {
  return (
    <Result
      status="403"
      title={useLabel('common.forbidden.title')}
      subTitle={useLabel('common.forbidden.text')}
      extra={<AccountButton hideName />}
    />
  );
}
