/**
 * @file features/admin/roles/PermissionChecklist.tsx
 * @module web/features/admin/roles
 *
 * The permission picker of the role editor: a vertical checklist grouped by the catalogue's
 * `group` (Visits, Approvals, Reports, ...), each permission with its label and a one-line
 * description, a "select all" box per group and a count. It is a list, not a wide matrix, so it
 * works on a 360 px phone. A permission cannot be changed when the role is locked or when the
 * logged-in admin does not hold it (tooltip: "You can't grant a permission you don't have"); rows
 * are at least 48 px tall for touch. Rules live in `roleModel.ts`. Governing permission:
 * user.manage (the page).
 */
import { Checkbox, Flex, Tooltip, Typography } from 'antd';
import type { PermissionInfo } from '@entrygate/shared';
import { useLabels } from '@/i18n/labels';
import {
  groupPermissions,
  groupState,
  permissionLock,
  setGroup,
  togglePermission,
  type PermissionLock,
} from './roleModel';

/** Props of {@link PermissionChecklist}. */
export interface PermissionChecklistProps {
  catalogue: readonly PermissionInfo[];
  /** Ticked permission codes. */
  value: readonly string[];
  onChange: (next: string[]) => void;
  /** Whether the role is locked (everything read-only). */
  locked: boolean;
  /** Permission codes the logged-in admin holds. */
  held: ReadonlySet<string>;
}

/** Grouped permission checklist. */
export function PermissionChecklist({
  catalogue,
  value,
  onChange,
  locked,
  held,
}: PermissionChecklistProps) {
  const t = useLabels();
  const lockOf = (code: string): PermissionLock => permissionLock({ isLocked: locked }, code, held);

  return (
    <Flex vertical gap={16}>
      {groupPermissions(catalogue).map(({ group, items }) => {
        const state = groupState(items, value, lockOf);
        const ticked = items.filter((i) => value.includes(i.code)).length;
        return (
          <section key={group} aria-label={group}>
            <Flex
              justify="space-between"
              align="center"
              gap={8}
              style={{ padding: '4px 0', borderBottom: '1px solid rgba(128,128,128,0.3)' }}
            >
              <Checkbox
                checked={state === 'all'}
                indeterminate={state === 'some'}
                disabled={state === 'disabled'}
                onChange={(e) => onChange(setGroup(value, items, lockOf, e.target.checked))}
                aria-label={t('roles.group.all', { group })}
              >
                <strong>{group}</strong>
              </Checkbox>
              <Typography.Text type="secondary">
                {t('roles.group.count', { n: ticked, total: items.length })}
              </Typography.Text>
            </Flex>
            <Flex vertical>
              {items.map((item) => {
                const lock = lockOf(item.code);
                // The Checkbox renders its own <label>, so the whole row (label + description) is
                // the click target and the accessible name, without nesting labels.
                const row = (
                  <Checkbox
                    key={item.code}
                    checked={value.includes(item.code)}
                    disabled={lock !== null}
                    onChange={() => onChange(togglePermission(value, item.code))}
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      width: '100%',
                      minHeight: 48,
                      padding: '10px 4px',
                    }}
                  >
                    <strong style={{ display: 'block' }}>{item.label}</strong>
                    <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                      {item.description}
                    </Typography.Text>
                    {lock === 'cannotGrant' && (
                      // Phones have no hover, so the reason is also written on the row.
                      <Typography.Text type="warning" style={{ display: 'block', fontSize: 13 }}>
                        {t('roles.cannotGrant')}
                      </Typography.Text>
                    )}
                  </Checkbox>
                );
                return lock === 'cannotGrant' ? (
                  <Tooltip key={item.code} title={t('roles.cannotGrant')}>
                    {row}
                  </Tooltip>
                ) : (
                  row
                );
              })}
            </Flex>
          </section>
        );
      })}
    </Flex>
  );
}
