/**
 * @file features/admin/users/StaffUserDrawer.tsx
 * @module web/features/admin/users
 *
 * The "Add user" / "Edit user" drawer for staff logins (guards, security admins, admins, auditors).
 * Fields: name, email, phone, role (from `GET /admin/roles`), sites (from `GET /admin/sites`), an
 * optional employee code and, when creating, the login method: a password (with a "Generate
 * strong password" helper) and/or a PIN, each with its live policy hint. Editing never touches
 * secrets (they have their own dialogs).
 *
 * Validation is the shared Zod schema (same rules as the API), mapped to plain-language messages
 * under each field; server errors (EMAIL_TAKEN, ...) land on the field they belong to. On your
 * own row the role is locked with a tooltip (the API answers 409 CANNOT_MODIFY_SELF anyway).
 * The body is rendered only while the drawer is open (`destroyOnHidden`), so typed secrets vanish
 * when it closes. Governing permission: user.manage (the calling page).
 */
import { useState } from 'react';
import { Alert, Button, Drawer, Flex, Form, Input, Select, Tooltip, Typography } from 'antd';
import type { StaffUser } from '@entrygate/shared';
import {
  useAdminRoles,
  useAdminSites,
  useCreateStaffUser,
  useUpdateStaffUser,
} from '@/api/adminUsers';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { Field, PasswordField, PinField } from './fields';
import {
  EMPTY_STAFF_FORM,
  clearedLogins,
  fieldOfErrorCode,
  serverFieldErrors,
  validateStaffCreate,
  validateStaffUpdate,
  type FieldErrors,
  type StaffFormValues,
} from './usersModel';

/** Props of {@link StaffUserDrawer}. */
export interface StaffUserDrawerProps {
  open: boolean;
  /** The user to edit; omit to create. */
  user?: StaffUser;
  /** Id of the logged-in admin, to lock the role on your own row. */
  currentUserId?: string;
  onClose: () => void;
  /** After creating: the new user and the secrets typed (for the one-time hand-over sheet). */
  onCreated: (user: StaffUser, secrets: { password?: string; pin?: string }) => void;
  /** After editing. */
  onUpdated: (user: StaffUser) => void;
}

/** Add / edit drawer for staff logins. */
export function StaffUserDrawer({ open, user, onClose, ...rest }: StaffUserDrawerProps) {
  const t = useLabels();
  return (
    <Drawer
      open={open}
      onClose={onClose}
      destroyOnHidden
      size={520}
      title={user ? t('users.staff.edit', { name: user.name }) : t('users.staff.add')}
    >
      <StaffUserForm user={user} onClose={onClose} {...rest} />
    </Drawer>
  );
}

function StaffUserForm({
  user,
  currentUserId,
  onCreated,
  onUpdated,
  onClose,
}: Omit<StaffUserDrawerProps, 'open'>) {
  const t = useLabels();
  const roles = useAdminRoles();
  const sites = useAdminSites();
  const create = useCreateStaffUser();
  const update = useUpdateStaffUser();
  const [values, setValues] = useState<StaffFormValues>(
    user
      ? {
          ...EMPTY_STAFF_FORM,
          name: user.name,
          email: user.email ?? '',
          phone: user.phone ?? '',
          employeeCode: user.employeeCode ?? '',
          roleId: user.role.id,
          siteIds: user.sites.map((s) => s.id),
        }
      : EMPTY_STAFF_FORM,
  );
  const [errors, setErrors] = useState<FieldErrors>({});
  const [banner, setBanner] = useState<LabelKey | undefined>();
  const busy = create.isPending || update.isPending;
  const isSelf = user !== undefined && user.id === currentUserId;
  const set = <K extends keyof StaffFormValues>(key: K, value: StaffFormValues[K]) => {
    if (key === 'siteIds') setSitesTouched(true);
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => {
      if (!(key in e)) return e;
      const { [key]: _drop, ...left } = e;
      return left;
    });
  };

  // One site: no need to make the admin choose it. Derived (not an effect) so it needs no extra render;
  // once the admin touches the field their choice wins.
  const [sitesTouched, setSitesTouched] = useState(false);
  const onlySite = sites.data?.length === 1 ? sites.data[0]?.id : undefined;
  const effective: StaffFormValues =
    !user && !sitesTouched && onlySite && values.siteIds.length === 0
      ? { ...values, siteIds: [onlySite] }
      : values;

  const submit = async () => {
    setBanner(undefined);
    try {
      if (user) {
        const body = validateStaffUpdate(effective);
        if (!body.ok) return setErrors(body.errors);
        onUpdated(await update.mutateAsync({ id: user.id, body: body.data }));
      } else {
        const body = validateStaffCreate(effective);
        if (!body.ok) return setErrors(body.errors);
        const saved = await create.mutateAsync(body.data);
        onCreated(saved, { password: body.data.password, pin: body.data.pin });
      }
      onClose();
    } catch (e) {
      const server = serverFieldErrors(e);
      if (Object.keys(server).length > 0) {
        setErrors(server);
        return;
      }
      const field = e instanceof ApiRequestError ? fieldOfErrorCode(e.code) : undefined;
      // Password and PIN inputs exist only when creating; when editing, those errors go to the banner.
      if (field && (!user || (field !== 'password' && field !== 'pin')))
        setErrors({ [field]: errorLabelKey(e) });
      else setBanner(errorLabelKey(e));
    }
  };

  const selectedRole = roles.data?.find((r) => r.id === values.roleId);
  const hasPin = values.employeeCode.trim() !== '';

  return (
    <Form layout="vertical" onFinish={() => void submit()} noValidate>
      {banner && <Alert type="error" showIcon title={t(banner)} style={{ marginBottom: 16 }} />}

      <Field id="su-name" label={t('users.field.name')} error={errors.name} required>
        <Input
          id="su-name"
          size="large"
          autoFocus
          maxLength={100}
          autoComplete="off"
          value={values.name}
          status={errors.name ? 'error' : undefined}
          onChange={(e) => set('name', e.target.value)}
        />
      </Field>

      <Field id="su-email" label={t('users.field.email')} error={errors.email}>
        <Input
          id="su-email"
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

      <Field id="su-phone" label={t('users.field.phone')} error={errors.phone}>
        <Input
          id="su-phone"
          size="large"
          inputMode="tel"
          maxLength={10}
          autoComplete="off"
          value={values.phone}
          status={errors.phone ? 'error' : undefined}
          onChange={(e) => set('phone', e.target.value.replace(/\D/g, ''))}
        />
      </Field>

      <Field
        id="su-role"
        label={t('users.field.role')}
        error={errors.roleId}
        required
        hint={selectedRole?.description ?? undefined}
      >
        <Tooltip title={isSelf ? t('users.self.role') : undefined}>
          <div>
            <Select
              id="su-role"
              size="large"
              style={{ width: '100%' }}
              loading={roles.isLoading}
              disabled={isSelf}
              status={errors.roleId ? 'error' : undefined}
              placeholder={t('users.field.role.placeholder')}
              value={values.roleId}
              options={(roles.data ?? []).map((r) => ({ value: r.id, label: r.name }))}
              onChange={(v: string) => set('roleId', v)}
            />
          </div>
        </Tooltip>
      </Field>

      <Field id="su-sites" label={t('users.field.sites')} error={errors.siteIds} required>
        <Select
          id="su-sites"
          mode="multiple"
          size="large"
          style={{ width: '100%' }}
          loading={sites.isLoading}
          status={errors.siteIds ? 'error' : undefined}
          placeholder={t('users.field.sites.placeholder')}
          value={effective.siteIds}
          options={(sites.data ?? []).map((s) => ({ value: s.id, label: `${s.name} (${s.code})` }))}
          onChange={(v: string[]) => set('siteIds', v)}
        />
      </Field>

      <Field
        id="su-code"
        label={t('users.field.code')}
        error={errors.employeeCode}
        hint={t('users.field.code.hint')}
      >
        <Input
          id="su-code"
          size="large"
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={20}
          style={{ textTransform: 'uppercase' }}
          value={values.employeeCode}
          status={errors.employeeCode ? 'error' : undefined}
          onChange={(e) => set('employeeCode', e.target.value)}
        />
      </Field>

      {user && (
        <>
          {clearedLogins(user, values).password && (
            <Alert
              type="warning"
              showIcon
              title={t('users.edit.clearEmail')}
              style={{ marginBottom: 12 }}
            />
          )}
          {clearedLogins(user, values).pin && (
            <Alert
              type="warning"
              showIcon
              title={t('users.edit.clearCode')}
              style={{ marginBottom: 12 }}
            />
          )}
        </>
      )}

      {!user && (
        <>
          <Typography.Title level={5} style={{ marginTop: 8 }}>
            {t('users.login.title')}
          </Typography.Title>
          <Typography.Paragraph type="secondary">{t('users.login.intro')}</Typography.Paragraph>
          <PasswordField
            id="su-password"
            label={t('users.field.password')}
            value={values.password}
            onChange={(v) => set('password', v)}
            error={errors.password}
          />
          <PinField
            id="su-pin"
            label={hasPin ? t('users.field.pin') : t('users.field.pin.needsCode')}
            value={values.pin}
            onChange={(v) => set('pin', v)}
            error={errors.pin}
          />
        </>
      )}
      <Flex gap={8} justify="flex-end" style={{ marginTop: 8 }}>
        <Button size="large" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="primary" size="large" htmlType="submit" loading={busy}>
          {t(user ? 'users.save' : 'users.staff.create')}
        </Button>
      </Flex>
    </Form>
  );
}
