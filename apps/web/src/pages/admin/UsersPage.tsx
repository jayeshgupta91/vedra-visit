/**
 * @file pages/admin/UsersPage.tsx
 * @module web/pages/admin
 *
 * Admin: "Users" (ADR-041). ONE list of everybody who can sign in (guards, hosts, admins,
 * auditors, directors): `features/admin/users/UsersList`, with the add / edit drawer, password
 * dialog and the "Import users" wizard. `?q=` (from the Ctrl+K palette) opens the list already
 * filtered on that text. The list renders its own page header (title, help line, Import / Add
 * user). Governing permission: user.manage (route in app/routes.tsx). All text via `useLabel`.
 */
import { useSearchParams } from 'react-router';
import { UsersList } from '@/features/admin/users/UsersList';

/** Users page. */
export default function UsersPage() {
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';

  return <UsersList key={q} initialSearch={q} />;
}
