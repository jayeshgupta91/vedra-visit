/**
 * @file features/admin/org/SiteDrawers.tsx
 * @module web/features/admin/org
 *
 * The "Add site" / "Edit site" and "Add gate" / "Edit gate" drawers of Sites & gates.
 *   - Site: code (read-only when editing, because it is printed in badge numbers), name, address,
 *     timezone (searchable select, default Asia/Kolkata).
 *   - Gate: code (read-only when editing) and name.
 * Validated with the shared Zod schemas; server errors land on their field (`SITE_CODE_TAKEN`,
 * `GATE_CODE_TAKEN`, `INVALID_TIMEZONE`) or in a banner. Governing permission: org.manage (the page).
 */
import { useMemo, useState } from 'react';
import { Alert, Form, Input, Select } from 'antd';
import type { GateAdmin, SiteAdmin } from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { useCreateGate, useCreateSite, useUpdateGate, useUpdateSite } from '@/api/orgAdmin';
import { Field } from '@/features/admin/users/fields';
import type { LabelKey } from '@/i18n/en';
import { WithHistory } from '@/features/audit/EntityHistory';
import { useLabels } from '@/i18n/labels';
import { OrgDrawer, FormActions } from './OrgDrawer';
import { orgFieldOfErrorCode, orgServerErrors, type OrgFieldErrors } from './orgForm';
import {
  EMPTY_GATE_FORM,
  EMPTY_SITE_FORM,
  siteToForm,
  timezoneOptions,
  validateGateCreate,
  validateGateUpdate,
  validateSiteCreate,
  validateSiteUpdate,
  type GateFormValues,
  type SiteFormValues,
} from './siteModel';
import { useUnsavedChanges } from '@/pwa/busy';

/** Turns a failed save into field errors or a banner key. */
function describeFailure(error: unknown): { fields: OrgFieldErrors; banner?: LabelKey } {
  const server = orgServerErrors(error);
  if (Object.keys(server).length > 0) return { fields: server };
  const field = error instanceof ApiRequestError ? orgFieldOfErrorCode(error.code) : undefined;
  if (field) return { fields: { [field]: errorLabelKey(error) } };
  return { fields: {}, banner: errorLabelKey(error) };
}

/** Props of {@link SiteDrawer}. */
export interface SiteDrawerProps {
  open: boolean;
  /** The site to edit; omit to add. */
  site?: SiteAdmin;
  onClose: () => void;
  onCreated: (site: SiteAdmin) => void;
  onUpdated: (site: SiteAdmin) => void;
}

/** Add / edit drawer of a site. */
export function SiteDrawer({ open, site, onClose, ...rest }: SiteDrawerProps) {
  const t = useLabels();
  return (
    <OrgDrawer
      open={open}
      onClose={onClose}
      title={site ? t('sites.site.edit', { name: site.name }) : t('sites.site.add')}
    >
      <WithHistory entity="Site" id={site?.id}>
        <SiteForm site={site} onClose={onClose} {...rest} />
      </WithHistory>
    </OrgDrawer>
  );
}

function SiteForm({ site, onClose, onCreated, onUpdated }: Omit<SiteDrawerProps, 'open'>) {
  const t = useLabels();
  const create = useCreateSite();
  const update = useUpdateSite();
  const [values, setValues] = useState<SiteFormValues>(site ? siteToForm(site) : EMPTY_SITE_FORM);
  useUnsavedChanges(values);
  const [errors, setErrors] = useState<OrgFieldErrors>({});
  const [banner, setBanner] = useState<LabelKey | undefined>();
  const zones = useMemo(() => timezoneOptions(site?.timezone), [site?.timezone]);
  const set = <K extends keyof SiteFormValues>(key: K, value: SiteFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => {
      if (!(key in e)) return e;
      const { [key]: _drop, ...left } = e;
      return left;
    });
  };

  const submit = async () => {
    setBanner(undefined);
    try {
      if (site) {
        const body = validateSiteUpdate(values);
        if (!body.ok) return setErrors(body.errors);
        onUpdated(await update.mutateAsync({ id: site.id, body: body.data }));
      } else {
        const body = validateSiteCreate(values);
        if (!body.ok) return setErrors(body.errors);
        onCreated(await create.mutateAsync(body.data));
      }
      onClose();
    } catch (e) {
      const failure = describeFailure(e);
      setErrors(failure.fields);
      setBanner(failure.banner);
    }
  };

  return (
    <Form id="site-form" layout="vertical" onFinish={() => void submit()} noValidate>
      {banner && <Alert type="error" showIcon title={t(banner)} style={{ marginBottom: 16 }} />}

      <Field
        id="site-code"
        label={t('sites.field.code')}
        error={errors.code}
        required
        hint={site ? t('sites.code.locked') : t('sites.code.hint')}
      >
        <Input
          id="site-code"
          size="large"
          autoFocus={!site}
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={10}
          disabled={site !== undefined}
          style={{ textTransform: 'uppercase' }}
          value={values.code}
          status={errors.code ? 'error' : undefined}
          onChange={(e) => set('code', e.target.value)}
        />
      </Field>

      <Field id="site-name" label={t('sites.field.name')} error={errors.name} required>
        <Input
          id="site-name"
          size="large"
          autoFocus={site !== undefined}
          autoComplete="off"
          maxLength={100}
          value={values.name}
          status={errors.name ? 'error' : undefined}
          onChange={(e) => set('name', e.target.value)}
        />
      </Field>

      <Field id="site-address" label={t('sites.field.address')} error={errors.address}>
        <Input.TextArea
          id="site-address"
          size="large"
          rows={2}
          maxLength={300}
          autoComplete="off"
          value={values.address}
          status={errors.address ? 'error' : undefined}
          onChange={(e) => set('address', e.target.value)}
        />
      </Field>

      <Field
        id="site-tz"
        label={t('sites.field.timezone')}
        error={errors.timezone}
        required
        hint={t('sites.timezone.hint')}
      >
        <Select
          id="site-tz"
          size="large"
          style={{ width: '100%' }}
          showSearch={{ optionFilterProp: 'label' }}
          status={errors.timezone ? 'error' : undefined}
          value={values.timezone}
          options={zones}
          onChange={(v: string) => set('timezone', v)}
        />
      </Field>

      <FormActions
        onCancel={onClose}
        busy={create.isPending || update.isPending}
        saveText={t(site ? 'users.save' : 'sites.site.create')}
      />
    </Form>
  );
}

/** Props of {@link GateDrawer}. */
export interface GateDrawerProps {
  open: boolean;
  /** The site a new gate is added to (or the site of the gate being edited). */
  site: SiteAdmin | null;
  /** The gate to edit; omit to add. */
  gate?: GateAdmin;
  onClose: () => void;
  onCreated: (gate: GateAdmin) => void;
  onUpdated: (gate: GateAdmin) => void;
}

/** Add / edit drawer of a gate. */
export function GateDrawer({ open, site, gate, onClose, ...rest }: GateDrawerProps) {
  const t = useLabels();
  return (
    <OrgDrawer
      open={open && site !== null}
      onClose={onClose}
      title={
        gate
          ? t('sites.gate.edit', { name: gate.name })
          : t('sites.gate.addTo', { site: site?.name ?? '' })
      }
    >
      {site && (
        <WithHistory entity="Gate" id={gate?.id}>
          <GateForm site={site} gate={gate} onClose={onClose} {...rest} />
        </WithHistory>
      )}
    </OrgDrawer>
  );
}

function GateForm({
  site,
  gate,
  onClose,
  onCreated,
  onUpdated,
}: Omit<GateDrawerProps, 'open' | 'site'> & { site: SiteAdmin }) {
  const t = useLabels();
  const create = useCreateGate();
  const update = useUpdateGate();
  const [values, setValues] = useState<GateFormValues>(
    gate ? { code: gate.code, name: gate.name } : EMPTY_GATE_FORM,
  );
  useUnsavedChanges(values);
  const [errors, setErrors] = useState<OrgFieldErrors>({});
  const [banner, setBanner] = useState<LabelKey | undefined>();
  const set = <K extends keyof GateFormValues>(key: K, value: GateFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => {
      if (!(key in e)) return e;
      const { [key]: _drop, ...left } = e;
      return left;
    });
  };

  const submit = async () => {
    setBanner(undefined);
    try {
      if (gate) {
        const body = validateGateUpdate(values);
        if (!body.ok) return setErrors(body.errors);
        onUpdated(await update.mutateAsync({ id: gate.id, body: body.data }));
      } else {
        const body = validateGateCreate(values);
        if (!body.ok) return setErrors(body.errors);
        onCreated(await create.mutateAsync({ siteId: site.id, body: body.data }));
      }
      onClose();
    } catch (e) {
      const failure = describeFailure(e);
      setErrors(failure.fields);
      setBanner(failure.banner);
    }
  };

  return (
    <Form id="gate-form" layout="vertical" onFinish={() => void submit()} noValidate>
      {banner && <Alert type="error" showIcon title={t(banner)} style={{ marginBottom: 16 }} />}

      <Field
        id="gate-code"
        label={t('sites.field.gateCode')}
        error={errors.code}
        required
        hint={gate ? t('sites.gate.code.locked') : t('sites.gate.code.hint')}
      >
        <Input
          id="gate-code"
          size="large"
          autoFocus={!gate}
          autoComplete="off"
          autoCapitalize="characters"
          maxLength={10}
          disabled={gate !== undefined}
          style={{ textTransform: 'uppercase' }}
          value={values.code}
          status={errors.code ? 'error' : undefined}
          onChange={(e) => set('code', e.target.value)}
        />
      </Field>

      <Field id="gate-name" label={t('sites.field.gateName')} error={errors.name} required>
        <Input
          id="gate-name"
          size="large"
          autoFocus={gate !== undefined}
          autoComplete="off"
          maxLength={100}
          value={values.name}
          status={errors.name ? 'error' : undefined}
          onChange={(e) => set('name', e.target.value)}
        />
      </Field>

      <FormActions
        onCancel={onClose}
        busy={create.isPending || update.isPending}
        saveText={t(gate ? 'users.save' : 'sites.gate.create')}
      />
    </Form>
  );
}
