/**
 * @file pages/admin/SitesPage.tsx
 * @module web/pages/admin
 *
 * Placeholder: Admin: sites, gates and employees.
 * Built in step 6 of the project (docs/ROADMAP.md). Today it only marks the route, so the
 * role layout and navigation are complete and clickable.
 * Governing permission: org.manage (enforced on the route in app/routes.tsx).
 */
import { EnvironmentOutlined } from '@ant-design/icons';
import { PlaceholderPage } from '@/components/PlaceholderPage';

/** Sites page (placeholder until step 6). */
export default function SitesPage() {
  return <PlaceholderPage titleKey="admin.sites.title" step={6} icon={<EnvironmentOutlined />} />;
}
