/**
 * @file features/admin/users/EmployeesTab.tsx
 * @module web/features/admin/users
 *
 * The "Employees (hosts)" tab of /admin/users: the people visitors come to see. Table (cards on
 * small screens) with code, name, department, site, phone, a "Can log in" chip and status; search
 * plus site and status filters (server side). Row actions: Edit (code is read-only), Set / Reset
 * PIN (creates the host's PIN login when missing) and Deactivate / Reactivate. A note explains
 * that deactivated employees disappear from the guard's host picker and their PIN stops working.
 * "Import CSV" opens the lazy employee import wizard (`features/admin/import/`, ADR-027).
 * Governing permission: org.manage (the tab is hidden without it); data: `GET /admin/employees`.
 */
import { lazy, Suspense, useState } from 'react';
import { Alert, Button, Flex, Input, Select, Tag, Typography, message } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { PlusOutlined, ReloadOutlined, UploadOutlined } from '@ant-design/icons';
import type { EmployeeAdmin } from '@entrygate/shared';
import {
  useAdminEmployees,
  useAdminSites,
  useResetEmployeePin,
  useSetEmployeeActive,
} from '@/api/adminUsers';
import { errorLabelKey } from '@/api/errors';
import { useLabels } from '@/i18n/labels';
import { useDebouncedValue } from '@/lib/useDebouncedValue';
import { EmployeeDrawer } from './EmployeeDrawer';
import { ActionButton, ActiveTag, ResponsiveList, ToggleActiveButton } from './listParts';
import { SecretModal } from './SecretModal';

/** The import wizard is its own chunk: only admins who click "Import CSV" download it. */
const EmployeeImportModal = lazy(() =>
  import('@/features/admin/import/EmployeeImportModal').then((m) => ({
    default: m.EmployeeImportModal,
  })),
);

type ActiveFilter = 'all' | 'true' | 'false';

/** Employees (hosts) tab. */
export function EmployeesTab({ initialSearch = '' }: { initialSearch?: string }) {
  const t = useLabels();
  const [messageApi, holder] = message.useMessage();
  const [search, setSearch] = useState(initialSearch);
  const [siteId, setSiteId] = useState<string | undefined>();
  const [active, setActive] = useState<ActiveFilter>('all');
  const [drawer, setDrawer] = useState<{ employee?: EmployeeAdmin } | null>(null);
  const [pinFor, setPinFor] = useState<EmployeeAdmin | null>(null);
  const [importOpen, setImportOpen] = useState(false);

  const debounced = useDebouncedValue(search.trim());
  const sites = useAdminSites();
  const list = useAdminEmployees({
    search: debounced || undefined,
    siteId,
    active: active === 'all' ? undefined : active,
  });
  const setEmployeeActive = useSetEmployeeActive();
  const resetPin = useResetEmployeePin();

  const fail = (error: unknown) => void messageApi.error(t(errorLabelKey(error)));

  const toggleActive = (employee: EmployeeAdmin) => {
    const next = !employee.isActive;
    setEmployeeActive.mutate(
      { id: employee.id, isActive: next },
      {
        onError: fail,
        onSuccess: () => {
          messageApi.success({
            key: `active-${employee.id}`,
            duration: 6,
            content: (
              <span>
                {t(next ? 'users.reactivated' : 'users.deactivated', { name: employee.name })}{' '}
                <Button
                  type="link"
                  size="small"
                  onClick={() => {
                    messageApi.destroy(`active-${employee.id}`);
                    setEmployeeActive.mutate(
                      { id: employee.id, isActive: !next },
                      {
                        onError: fail,
                        onSuccess: () => void messageApi.success(t('users.undone')),
                      },
                    );
                  }}
                >
                  {t('users.undo')}
                </Button>
              </span>
            ),
          });
        },
      },
    );
  };

  const renderActions = (employee: EmployeeAdmin) => (
    <Flex gap={6} wrap>
      <ActionButton label={t('users.edit')} onClick={() => setDrawer({ employee })} />
      <ActionButton
        label={employee.canLogin ? t('users.pin.reset') : t('users.pin.set')}
        onClick={() => setPinFor(employee)}
      />
      <ToggleActiveButton
        isActive={employee.isActive}
        deactivateText="users.deactivate.empText"
        loading={setEmployeeActive.isPending && setEmployeeActive.variables?.id === employee.id}
        onConfirm={() => toggleActive(employee)}
      />
    </Flex>
  );

  const canLoginTag = (employee: EmployeeAdmin) =>
    employee.canLogin ? <Tag color="green">{t('common.yes')}</Tag> : <Tag>{t('common.no')}</Tag>;

  const columns: ColumnsType<EmployeeAdmin> = [
    { title: t('users.col.code'), dataIndex: 'code', width: 80 },
    {
      title: t('users.col.name'),
      width: 180,
      render: (_, e) => (
        <div>
          <strong>{e.name}</strong>
          {e.email && (
            <div>
              <Typography.Text type="secondary">{e.email}</Typography.Text>
            </div>
          )}
        </div>
      ),
    },
    { title: t('users.col.department'), render: (_, e) => e.department ?? '—' },
    { title: t('users.col.site'), render: (_, e) => e.site.name },
    { title: t('users.col.phone'), width: 120, render: (_, e) => e.phone ?? '—' },
    { title: t('users.col.canLogin'), width: 100, render: (_, e) => canLoginTag(e) },
    {
      title: t('users.col.status'),
      width: 110,
      render: (_, e) => <ActiveTag active={e.isActive} />,
    },
    { title: t('users.col.actions'), width: 250, render: (_, e) => renderActions(e) },
  ];

  const hasFilters = debounced !== '' || siteId !== undefined || active !== 'all';

  return (
    <Flex vertical gap={16}>
      {holder}
      <Alert type="info" showIcon title={t('users.emp.note')} />
      <Flex gap={12} wrap align="center" justify="space-between" className="eg-toolbar">
        <Flex gap={12} wrap align="center" className="eg-filters">
          <Input.Search
            allowClear
            size="large"
            style={{ width: 340 }}
            placeholder={t('users.search.emp')}
            aria-label={t('users.search.emp')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            allowClear
            size="large"
            style={{ width: 200 }}
            placeholder={t('users.filter.site')}
            aria-label={t('users.filter.site')}
            value={siteId}
            loading={sites.isLoading}
            options={(sites.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
            onChange={(v: string | undefined) => setSiteId(v)}
          />
          <Select<ActiveFilter>
            size="large"
            style={{ width: 160 }}
            aria-label={t('users.filter.status')}
            value={active}
            options={[
              { value: 'all', label: t('users.filter.all') },
              { value: 'true', label: t('users.status.active') },
              { value: 'false', label: t('users.status.inactive') },
            ]}
            onChange={setActive}
          />
        </Flex>
        <Flex gap={8} className="eg-toolbar-actions">
          <Button
            size="large"
            icon={<ReloadOutlined />}
            aria-label={t('common.retry')}
            loading={list.isFetching && !list.isLoading}
            onClick={() => void list.refetch()}
          />
          <Button
            size="large"
            icon={<UploadOutlined aria-hidden />}
            onClick={() => setImportOpen(true)}
          >
            {t('import.button')}
          </Button>
          <Button type="primary" size="large" icon={<PlusOutlined />} onClick={() => setDrawer({})}>
            {t('users.emp.add')}
          </Button>
        </Flex>
      </Flex>

      <ResponsiveList<EmployeeAdmin>
        rows={list.data}
        columns={columns}
        loading={list.isLoading}
        error={list.isError ? list.error : undefined}
        onRetry={() => void list.refetch()}
        emptyText={hasFilters ? t('users.empty.filtered') : t('users.empty.emp')}
        emptyHint={hasFilters ? t('empty.tryOther') : t('users.empty.emp.hint')}
        emptyAction={
          hasFilters
            ? undefined
            : { label: t('users.emp.add'), icon: <PlusOutlined />, onClick: () => setDrawer({}) }
        }
        renderCard={(e) => (
          <Flex vertical gap={8}>
            <Flex justify="space-between" align="start" gap={8}>
              <div>
                <strong>{e.name}</strong>{' '}
                <Typography.Text type="secondary">{e.code}</Typography.Text>
                <div>{[e.department, e.site.name].filter(Boolean).join(' · ')}</div>
                {e.phone && <Typography.Text type="secondary">{e.phone}</Typography.Text>}
              </div>
              <ActiveTag active={e.isActive} />
            </Flex>
            <Typography.Text type="secondary">
              {t('users.col.canLogin')}: {canLoginTag(e)}
            </Typography.Text>
            {renderActions(e)}
          </Flex>
        )}
      />

      <EmployeeDrawer
        open={drawer !== null}
        employee={drawer?.employee}
        onClose={() => setDrawer(null)}
        onCreated={(employee, gaveLogin) =>
          void messageApi.success(
            t(gaveLogin ? 'users.emp.createdLogin' : 'users.emp.created', { name: employee.name }),
          )
        }
        onUpdated={(employee) =>
          void messageApi.success(t('users.updated', { name: employee.name }))
        }
      />

      {importOpen && (
        <Suspense fallback={null}>
          <EmployeeImportModal open onClose={() => setImportOpen(false)} />
        </Suspense>
      )}

      {pinFor && (
        <SecretModal
          kind="pin"
          personName={pinFor.name}
          onClose={() => setPinFor(null)}
          onSaved={() => void messageApi.success(t('users.pin.saved', { name: pinFor.name }))}
          onSubmit={(value) => resetPin.mutateAsync({ id: pinFor.id, body: { pin: value } })}
        />
      )}
    </Flex>
  );
}
