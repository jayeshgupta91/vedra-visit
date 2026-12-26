/**
 * @file features/admin/roles/RoleDrawer.tsx
 * @module web/features/admin/roles
 *
 * The role editor drawer ("New role" / "Edit role" / a read-only view of a locked role).
 * Fields: name, description, code (editable only when creating; a code is suggested from the name),
 * and the grouped permission checklist. A locked role (ADMIN, SUPER_ADMIN) is shown read-only with
 * an explanation, because editing it could lock everyone out. Permissions the logged-in admin
 * does not hold are disabled. A note says that changes reach users within 15 minutes or at their
 * next login. Validated with the shared Zod schemas; server refusals (`ROLE_CODE_TAKEN`,
 * `ROLE_LOCKED`, `CANNOT_GRANT_PERMISSION`, `UNKNOWN_PERMISSION`) are explained in plain language.
 * Governing permission: user.manage (the page).
 */
import { useState } from 'react';
import { Alert, Button, Form, Input, Skeleton, Tag } from 'antd';
import type { RoleAdmin } from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { useCreateRole, usePermissionCatalogue, useUpdateRole } from '@/api/orgAdmin';
import { FormActions, OrgDrawer } from '@/features/admin/org/OrgDrawer';
import { WithHistory } from '@/features/audit/EntityHistory';
import {
  orgFieldOfErrorCode,
  orgServerErrors,
  type OrgFieldErrors,
} from '@/features/admin/org/orgForm';
import { Field } from '@/features/admin/users/fields';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';
import { PermissionChecklist } from './PermissionChecklist';
import {
  EMPTY_ROLE_FORM,
  isRoleDirty,
  roleToForm,
  suggestRoleCode,
  validateRoleCreate,
  validateRoleUpdate,
  type RoleFormValues,
} from './roleModel';
import { useUnsavedChanges } from '@/pwa/busy';

/** Props of {@link RoleDrawer}. */
export interface RoleDrawerProps {
  open: boolean;
  /** The role to edit or view; omit to create. */
  role?: RoleAdmin;
  /** Permission codes the logged-in admin holds (others cannot be granted). */
  held: ReadonlySet<string>;
  onClose: () => void;
  onCreated: (role: RoleAdmin) => void;
  onUpdated: (role: RoleAdmin) => void;
}

/** Create / edit drawer of a role. */
export function RoleDrawer({ open, role, onClose, ...rest }: RoleDrawerProps) {
  const t = useLabels();
  return (
    <OrgDrawer
      open={open}
      wide
      onClose={onClose}
      title={
        role ? t(role.isLocked ? 'roles.view' : 'roles.edit', { name: role.name }) : t('roles.add')
      }
    >
      <WithHistory entity="Role" id={role?.id}>
        <RoleForm role={role} onClose={onClose} {...rest} />
      </WithHistory>
    </OrgDrawer>
  );
}

function RoleForm({ role, held, onClose, onCreated, onUpdated }: Omit<RoleDrawerProps, 'open'>) {
  const t = useLabels();
  const catalogue = usePermissionCatalogue();
  const create = useCreateRole();
  const update = useUpdateRole();
  const [values, setValues] = useState<RoleFormValues>(role ? roleToForm(role) : EMPTY_ROLE_FORM);
  useUnsavedChanges(values);
  /** Once the admin types a code themselves, stop suggesting one from the name. */
  const [codeTouched, setCodeTouched] = useState(false);
  const [errors, setErrors] = useState<OrgFieldErrors>({});
  const [banner, setBanner] = useState<LabelKey | undefined>();
  const locked = role?.isLocked === true;

  const clear = (key: string) =>
    setErrors((e) => {
      if (!(key in e)) return e;
      const { [key]: _drop, ...left } = e;
      return left;
    });
  const set = <K extends keyof RoleFormValues>(key: K, value: RoleFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    clear(key);
  };

  const submit = async () => {
    setBanner(undefined);
    const cat = catalogue.data ?? [];
    try {
      if (role) {
        const body = validateRoleUpdate(values, cat);
        if (!body.ok) return setErrors(body.errors);
        onUpdated(await update.mutateAsync({ id: role.id, body: body.data }));
      } else {
        const body = validateRoleCreate(values, cat);
        if (!body.ok) return setErrors(body.errors);
        onCreated(await create.mutateAsync(body.data));
      }
      onClose();
    } catch (e) {
      const server = orgServerErrors(e);
      if (Object.keys(server).length > 0) return setErrors(server);
      const field = e instanceof ApiRequestError ? orgFieldOfErrorCode(e.code) : undefined;
      if (field) setErrors({ [field]: errorLabelKey(e) });
      else setBanner(errorLabelKey(e));
    }
  };

  return (
    <Form id="role-form" layout="vertical" onFinish={() => void submit()} noValidate>
      {locked ? (
        <Alert
          type="warning"
          showIcon
          title={t('roles.locked.title')}
          description={t('roles.locked.text')}
          style={{ marginBottom: 16 }}
        />
      ) : (
        <Alert type="info" showIcon title={t('roles.note.delay')} style={{ marginBottom: 16 }} />
      )}
      {banner && <Alert type="error" showIcon title={t(banner)} style={{ marginBottom: 16 }} />}

      <Field id="role-name" label={t('roles.field.name')} error={errors.name} required>
        <Input
          id="role-name"
          size="large"
          autoFocus={!role}
          autoComplete="off"
          maxLength={60}
          readOnly={locked}
          value={values.name}
          status={errors.name ? 'error' : undefined}
          onChange={(e) => {
            const name = e.target.value;
            set('name', name);
            if (!role && !codeTouched) set('code', suggestRoleCode(name));
          }}
        />
      </Field>

      <Field
        id="role-code"
        label={t('roles.field.code')}
        error={errors.code}
        required
        hint={role ? t('roles.code.locked') : t('roles.code.hint')}
      >
        <Input
          id="role-code"
          size="large"
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={30}
          disabled={role !== undefined}
          style={{ textTransform: 'uppercase' }}
          value={values.code}
          status={errors.code ? 'error' : undefined}
          onChange={(e) => {
            setCodeTouched(true);
            set('code', e.target.value);
          }}
        />
      </Field>

      <Field id="role-desc" label={t('roles.field.description')} error={errors.description}>
        <Input.TextArea
          id="role-desc"
          rows={2}
          maxLength={200}
          readOnly={locked}
          value={values.description}
          status={errors.description ? 'error' : undefined}
          onChange={(e) => set('description', e.target.value)}
        />
      </Field>

      <div style={{ marginBottom: 8 }}>
        <strong>{t('roles.field.permissions')}</strong>{' '}
        <Tag>{t('roles.permCount', { n: values.permissions.length })}</Tag>
      </div>
      {errors.permissions && (
        <Alert type="error" showIcon title={t(errors.permissions)} style={{ marginBottom: 12 }} />
      )}
      {catalogue.isLoading ? (
        <Skeleton active paragraph={{ rows: 6 }} />
      ) : catalogue.isError && !catalogue.data ? (
        <Alert
          type="error"
          showIcon
          title={t(errorLabelKey(catalogue.error))}
          action={<Button onClick={() => void catalogue.refetch()}>{t('common.retry')}</Button>}
        />
      ) : (
        <PermissionChecklist
          catalogue={catalogue.data ?? []}
          value={values.permissions}
          onChange={(next) => set('permissions', next)}
          locked={locked}
          held={held}
        />
      )}

      <FormActions
        onCancel={onClose}
        readOnly={locked}
        busy={create.isPending || update.isPending}
        saveDisabled={
          catalogue.data === undefined || (role !== undefined && !isRoleDirty(role, values))
        }
        saveText={t(role ? 'users.save' : 'roles.create')}
      />
    </Form>
  );
}
