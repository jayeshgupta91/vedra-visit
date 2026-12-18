/**
 * @file features/admin/users/EmployeeDrawer.tsx
 * @module web/features/admin/users
 *
 * The "Add employee" / "Edit employee" drawer for hosts. Fields: code (read-only when editing,
 * because it is the login id), name, phone, email, department, site (from `GET /admin/sites`),
 * manager (searchable picker over the employee list) and, when creating, an optional "Give PIN
 * login" PIN that also creates the host's login.
 * Validated with the shared Zod schemas; server errors (EMPLOYEE_CODE_TAKEN, ...) land on their
 * field. The body unmounts when the drawer closes, so a typed PIN is never kept.
 * Governing permission: org.manage (the calling tab).
 */
import { useState } from 'react';
import { Alert, Button, Drawer, Flex, Form, Input, Select } from 'antd';
import type { EmployeeAdmin } from '@entrygate/shared';
import {
  useAdminEmployees,
  useAdminSites,
  useCreateEmployee,
  useUpdateEmployee,
} from '@/api/adminUsers';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { WithHistory } from '@/features/audit/EntityHistory';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { Field, PinField } from './fields';
import {
  EMPTY_EMPLOYEE_FORM,
  fieldOfErrorCode,
  serverFieldErrors,
  validateEmployeeCreate,
  validateEmployeeUpdate,
  type EmployeeFormValues,
  type FieldErrors,
} from './usersModel';

/** Props of {@link EmployeeDrawer}. */
export interface EmployeeDrawerProps {
  open: boolean;
  /** The employee to edit; omit to create. */
  employee?: EmployeeAdmin;
  onClose: () => void;
  /** After creating; `gaveLogin` is true when a PIN was set (for the toast text; the PIN is not kept). */
  onCreated: (employee: EmployeeAdmin, gaveLogin: boolean) => void;
  /** After editing. */
  onUpdated: (employee: EmployeeAdmin) => void;
}

/** Add / edit drawer for employees (hosts). */
export function EmployeeDrawer({ open, employee, onClose, ...rest }: EmployeeDrawerProps) {
  const t = useLabels();
  return (
    <Drawer
      open={open}
      onClose={onClose}
      destroyOnHidden
      size={520}
      title={employee ? t('users.emp.edit', { name: employee.name }) : t('users.emp.add')}
    >
      <WithHistory entity="Employee" id={employee?.id}>
        <EmployeeForm employee={employee} onClose={onClose} {...rest} />
      </WithHistory>
    </Drawer>
  );
}

function EmployeeForm({
  employee,
  onCreated,
  onUpdated,
  onClose,
}: Omit<EmployeeDrawerProps, 'open'>) {
  const t = useLabels();
  const sites = useAdminSites();
  const managers = useAdminEmployees({ active: 'true' });
  const create = useCreateEmployee();
  const update = useUpdateEmployee();
  const [values, setValues] = useState<EmployeeFormValues>(
    employee
      ? {
          ...EMPTY_EMPLOYEE_FORM,
          code: employee.code,
          name: employee.name,
          phone: employee.phone ?? '',
          email: employee.email ?? '',
          department: employee.department ?? '',
          siteId: employee.site.id,
          managerId: employee.manager?.id,
        }
      : EMPTY_EMPLOYEE_FORM,
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [banner, setBanner] = useState<LabelKey | undefined>();
  const busy = create.isPending || update.isPending;
  const set = <K extends keyof EmployeeFormValues>(key: K, value: EmployeeFormValues[K]) => {
    if (key === 'siteId') setSiteTouched(true);
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => {
      if (!(key in e)) return e;
      const { [key]: _drop, ...left } = e;
      return left;
    });
  };

  // One site: no need to make the admin choose it (derived, so no extra render).
  const [siteTouched, setSiteTouched] = useState(false);
  const onlySite = sites.data?.length === 1 ? sites.data[0]?.id : undefined;
  const effective: EmployeeFormValues =
    !employee && !siteTouched && onlySite && !values.siteId
      ? { ...values, siteId: onlySite }
      : values;

  const submit = async () => {
    setBanner(undefined);
    try {
      if (employee) {
        const body = validateEmployeeUpdate(effective);
        if (!body.ok) return setErrors(body.errors);
        onUpdated(await update.mutateAsync({ id: employee.id, body: body.data }));
      } else {
        const body = validateEmployeeCreate(effective);
        if (!body.ok) return setErrors(body.errors);
        const saved = await create.mutateAsync(body.data);
        onCreated(saved, body.data.pin !== undefined);
      }
      onClose();
    } catch (e) {
      const server = serverFieldErrors(e);
      if (Object.keys(server).length > 0) return setErrors(server);
      const field = e instanceof ApiRequestError ? fieldOfErrorCode(e.code, 'employee') : undefined;
      if (field) setErrors({ [field]: errorLabelKey(e) });
      else setBanner(errorLabelKey(e));
    }
  };

  return (
    <Form layout="vertical" onFinish={() => void submit()} noValidate>
      {banner && <Alert type="error" showIcon title={t(banner)} style={{ marginBottom: 16 }} />}

      <Field
        id="em-code"
        label={t('users.field.code')}
        error={errors.code}
        required
        hint={employee ? t('users.emp.code.locked') : t('users.emp.code.hint')}
      >
        <Input
          id="em-code"
          size="large"
          autoFocus={!employee}
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={20}
          disabled={employee !== undefined}
          style={{ textTransform: 'uppercase' }}
          value={values.code}
          status={errors.code ? 'error' : undefined}
          onChange={(e) => set('code', e.target.value)}
        />
      </Field>

      <Field id="em-name" label={t('users.field.name')} error={errors.name} required>
        <Input
          id="em-name"
          size="large"
          autoFocus={employee !== undefined}
          autoComplete="off"
          maxLength={100}
          value={values.name}
          status={errors.name ? 'error' : undefined}
          onChange={(e) => set('name', e.target.value)}
        />
      </Field>

      <Field id="em-phone" label={t('users.field.phone')} error={errors.phone}>
        <Input
          id="em-phone"
          size="large"
          inputMode="tel"
          maxLength={10}
          autoComplete="off"
          value={values.phone}
          status={errors.phone ? 'error' : undefined}
          onChange={(e) => set('phone', e.target.value.replace(/\D/g, ''))}
        />
      </Field>

      <Field id="em-email" label={t('users.field.email')} error={errors.email}>
        <Input
          id="em-email"
          size="large"
          type="email"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          maxLength={254}
          value={values.email}
          status={errors.email ? 'error' : undefined}
          onChange={(e) => set('email', e.target.value)}
        />
      </Field>

      <Field id="em-dept" label={t('users.field.department')} error={errors.department}>
        <Input
          id="em-dept"
          size="large"
          autoComplete="off"
          maxLength={80}
          value={values.department}
          status={errors.department ? 'error' : undefined}
          onChange={(e) => set('department', e.target.value)}
        />
      </Field>

      <Field id="em-site" label={t('users.field.site')} error={errors.siteId} required>
        <Select
          id="em-site"
          size="large"
          style={{ width: '100%' }}
          loading={sites.isLoading}
          status={errors.siteId ? 'error' : undefined}
          placeholder={t('users.field.site.placeholder')}
          value={effective.siteId}
          options={(sites.data ?? []).map((s) => ({ value: s.id, label: `${s.name} (${s.code})` }))}
          onChange={(v: string) => set('siteId', v)}
        />
      </Field>

      <Field id="em-manager" label={t('users.field.manager')} error={errors.managerId}>
        <Select
          id="em-manager"
          size="large"
          showSearch={{ optionFilterProp: 'label' }}
          allowClear
          style={{ width: '100%' }}
          loading={managers.isLoading}
          status={errors.managerId ? 'error' : undefined}
          placeholder={t('users.field.manager.placeholder')}
          value={values.managerId}
          options={(managers.data ?? [])
            .filter((m) => m.id !== employee?.id)
            .map((m) => ({ value: m.id, label: `${m.name} (${m.code})` }))}
          onChange={(v: string | undefined) => set('managerId', v)}
        />
      </Field>

      {!employee && (
        <PinField
          id="em-pin"
          label={t('users.emp.pin.label')}
          value={values.pin}
          onChange={(v) => set('pin', v)}
          error={errors.pin}
        />
      )}

      <Flex gap={8} justify="flex-end">
        <Button size="large" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="primary" size="large" htmlType="submit" loading={busy}>
          {t(employee ? 'users.save' : 'users.emp.create')}
        </Button>
      </Flex>
    </Form>
  );
}
