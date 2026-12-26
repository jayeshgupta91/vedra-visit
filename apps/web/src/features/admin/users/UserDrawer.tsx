/**
 * @file features/admin/users/UserDrawer.tsx
 * @module web/features/admin/users
 *
 * The "Add user" / "Edit user" drawer (ADR-041: ONE form for every kind of person who signs in).
 * Fields: name, email, mobile (with a password either one signs the user in), role (from `GET /admin/roles`), allowed sites (from
 * `GET /admin/sites`) and, when creating, an optional password (with a "Generate strong password"
 * helper; a password needs an email or a mobile number, and no password means the user cannot
 * sign in yet). A "Receives visitors" switch makes the user a host; when it is ON the form also
 * asks for the home site (one of the allowed sites), department, manager (another host) and an
 * optional employee code (the API makes one up when empty). The HOST role forces the switch ON and
 * shows it disabled. A warning appears when a host's role cannot approve visitors.
 *
 * Validation is the shared Zod schema (same rules as the API), mapped to plain-language messages
 * under each field; server errors (EMAIL_TAKEN, ...) land on the field they belong to. On your own
 * row the role is locked with a tooltip (the API answers 409 CANNOT_MODIFY_SELF anyway). The body
 * is rendered only while the drawer is open (`destroyOnHidden`), so a typed password vanishes
 * when it closes. Governing permission: user.manage (the calling page).
 */
import { useState } from 'react';
import { StickyActions } from '@/components/PageHeader';
import { Alert, Button, Drawer, Flex, Form, Input, Select, Switch, Tooltip } from 'antd';
import { HistoryOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router';
import type { AdminUser } from '@entrygate/shared';
import {
  useAdminRoles,
  useAdminSites,
  useAdminUsers,
  useCreateAdminUser,
  useUpdateAdminUser,
} from '@/api/adminUsers';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { useCan } from '@/auth/authContext';
import { WithHistory } from '@/features/audit/EntityHistory';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { Field, PasswordField } from './fields';
import {
  EMPTY_USER_FORM,
  fieldOfErrorCode,
  formFromUser,
  roleCanApprove,
  serverFieldErrors,
  validateUserCreate,
  validateUserUpdate,
  type FieldErrors,
  type UserFormValues,
} from './usersModel';
import { useUnsavedChanges } from '@/pwa/busy';

/** Props of {@link UserDrawer}. */
export interface UserDrawerProps {
  open: boolean;
  /** The user to edit; omit to create. */
  user?: AdminUser;
  /** Id of the logged-in admin, to lock the role on your own row. */
  currentUserId?: string;
  onClose: () => void;
  /** After creating: the new user and the password typed (for the one-time hand-over sheet). */
  onCreated: (user: AdminUser, password?: string) => void;
  /** After editing. */
  onUpdated: (user: AdminUser) => void;
}

/** Add / edit drawer for users. */
export function UserDrawer({ open, user, onClose, ...rest }: UserDrawerProps) {
  const t = useLabels();
  // "Activity" opens the user-activity page (audit log filtered to this person, ADR-037).
  const canSeeActivity = useCan('audit.view');
  const navigate = useNavigate();
  return (
    <Drawer
      open={open}
      onClose={onClose}
      destroyOnHidden
      size={520}
      title={user ? t('users.edit.title', { name: user.name }) : t('users.add')}
    >
      {user && canSeeActivity && (
        <Flex justify="flex-end" style={{ marginBottom: 8 }}>
          <Button
            icon={<HistoryOutlined />}
            onClick={() => {
              onClose();
              void navigate(`/admin/activity?user=${user.id}`);
            }}
          >
            {t('a7.activity.open')}
          </Button>
        </Flex>
      )}
      <WithHistory entity="User" id={user?.id}>
        <UserForm user={user} onClose={onClose} {...rest} />
      </WithHistory>
    </Drawer>
  );
}

function UserForm({
  user,
  currentUserId,
  onCreated,
  onUpdated,
  onClose,
}: Omit<UserDrawerProps, 'open'>) {
  const t = useLabels();
  const roles = useAdminRoles();
  const sites = useAdminSites();
  const create = useCreateAdminUser();
  const update = useUpdateAdminUser();
  const [values, setValues] = useState<UserFormValues>(user ? formFromUser(user) : EMPTY_USER_FORM);
  useUnsavedChanges(values);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [banner, setBanner] = useState<LabelKey | undefined>();
  const [sitesTouched, setSitesTouched] = useState(false);
  const busy = create.isPending || update.isPending;
  const isSelf = user !== undefined && user.id === currentUserId;

  const selectedRole = roles.data?.find((r) => r.id === values.roleId);
  // The HOST role always receives visitors: the switch is forced ON and disabled.
  const forcedHost = selectedRole?.code === 'HOST';
  const receives = values.receivesVisitors || forcedHost;

  // Possible managers: other hosts (value = their employee id). Only fetched when the host
  // fields are shown. The saved manager is added in case they are no longer in the active list.
  const hosts = useAdminUsers({ receivesVisitors: 'true', active: 'true' }, receives);
  const managerOptions = (() => {
    const own = user?.employeeId;
    const options = (hosts.data ?? [])
      .filter((h) => h.employeeId !== null && h.employeeId !== own)
      .map((h) => ({
        value: h.employeeId as string,
        label: h.employeeCode ? `${h.name} (${h.employeeCode})` : h.name,
      }));
    const saved = user?.manager;
    if (saved && !options.some((o) => o.value === saved.id)) {
      options.push({ value: saved.id, label: `${saved.name} (${saved.code})` });
    }
    return options;
  })();

  const set = <K extends keyof UserFormValues>(key: K, value: UserFormValues[K]) => {
    if (key === 'siteIds') setSitesTouched(true);
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => {
      if (!(key in e)) return e;
      const { [key]: _drop, ...left } = e;
      return left;
    });
  };

  // One site: no need to make the admin choose it. Derived (not an effect) so it needs no extra
  // render; once the admin touches the field their choice wins. The home site is derived the same
  // way: the chosen one while it is still an allowed site, else the first allowed site.
  const onlySite = sites.data?.length === 1 ? sites.data[0]?.id : undefined;
  const siteIds =
    !user && !sitesTouched && onlySite && values.siteIds.length === 0 ? [onlySite] : values.siteIds;
  const homeSiteId =
    values.homeSiteId !== undefined && siteIds.includes(values.homeSiteId)
      ? values.homeSiteId
      : siteIds[0];
  const effective: UserFormValues = { ...values, siteIds, homeSiteId, receivesVisitors: receives };

  const submit = async () => {
    setBanner(undefined);
    try {
      if (user) {
        const body = validateUserUpdate(effective);
        if (!body.ok) return setErrors(body.errors);
        onUpdated(await update.mutateAsync({ id: user.id, body: body.data }));
      } else {
        const body = validateUserCreate(effective);
        if (!body.ok) return setErrors(body.errors);
        const saved = await create.mutateAsync(body.data);
        onCreated(saved, body.data.password);
      }
      onClose();
    } catch (e) {
      const server = serverFieldErrors(e);
      if (Object.keys(server).length > 0) {
        setErrors(server);
        return;
      }
      const field = e instanceof ApiRequestError ? fieldOfErrorCode(e.code) : undefined;
      if (field) setErrors({ [field]: errorLabelKey(e) });
      else setBanner(errorLabelKey(e));
    }
  };

  const canApprove = roleCanApprove(selectedRole?.code, values.roleId, user);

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

      <Field
        id="su-phone"
        label={t('users.field.phone')}
        error={errors.phone}
        hint={t('users.field.phone.hint')}
      >
        <Input
          id="su-phone"
          size="large"
          inputMode="tel"
          maxLength={20}
          autoComplete="off"
          value={values.phone}
          status={errors.phone ? 'error' : undefined}
          onChange={(e) => set('phone', e.target.value)}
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
          value={siteIds}
          options={(sites.data ?? []).map((s) => ({ value: s.id, label: `${s.name} (${s.code})` }))}
          onChange={(v: string[]) => set('siteIds', v)}
        />
      </Field>

      {!user && (
        <PasswordField
          id="su-password"
          label={t('users.field.password')}
          hint={t('users.field.password.hint')}
          value={values.password}
          onChange={(v) => set('password', v)}
          error={errors.password}
        />
      )}

      <Field
        id="su-receives"
        label={t('users.field.receives')}
        hint={t(forcedHost ? 'users.field.receives.hostRole' : 'users.field.receives.hint')}
      >
        <Switch
          id="su-receives"
          checked={receives}
          disabled={forcedHost}
          onChange={(checked) => set('receivesVisitors', checked)}
        />
      </Field>

      {receives && (
        <>
          {canApprove === false && (
            <Alert
              type="warning"
              showIcon
              title={t('users.host.cannotApprove')}
              style={{ marginBottom: 18 }}
            />
          )}

          <Field id="su-home" label={t('users.field.homeSite')} error={errors.homeSiteId}>
            <Select
              id="su-home"
              size="large"
              style={{ width: '100%' }}
              status={errors.homeSiteId ? 'error' : undefined}
              placeholder={t('users.field.site.placeholder')}
              value={homeSiteId}
              options={(sites.data ?? [])
                .filter((s) => siteIds.includes(s.id))
                .map((s) => ({ value: s.id, label: `${s.name} (${s.code})` }))}
              onChange={(v: string) => set('homeSiteId', v)}
            />
          </Field>

          <Field id="su-dept" label={t('users.field.department')} error={errors.department}>
            <Input
              id="su-dept"
              size="large"
              autoComplete="off"
              maxLength={80}
              value={values.department}
              status={errors.department ? 'error' : undefined}
              onChange={(e) => set('department', e.target.value)}
            />
          </Field>

          <Field id="su-manager" label={t('users.field.manager')} error={errors.managerId}>
            <Select
              id="su-manager"
              size="large"
              showSearch={{ optionFilterProp: 'label' }}
              allowClear
              style={{ width: '100%' }}
              loading={hosts.isLoading}
              status={errors.managerId ? 'error' : undefined}
              placeholder={t('users.field.manager.placeholder')}
              value={values.managerId}
              options={managerOptions}
              onChange={(v: string | undefined) => set('managerId', v)}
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
        </>
      )}

      <StickyActions>
        <Button size="large" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="primary" size="large" htmlType="submit" loading={busy}>
          {t(user ? 'users.save' : 'users.create')}
        </Button>
      </StickyActions>
    </Form>
  );
}
