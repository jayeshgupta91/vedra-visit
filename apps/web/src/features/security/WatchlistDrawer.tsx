/**
 * @file features/security/WatchlistDrawer.tsx
 * @module web/features/security
 *
 * The "Add to watchlist" / "Edit entry" drawer.
 * Adding: name, mobile, ID number (with a hint that it is stored masked), the action as two large
 * radio cards that explain what each does at the gate (Alert: the guard is warned; Block: the guard
 * is told not to admit), and a reason. At least one of mobile / ID number is needed; the shared
 * `CreateWatchlistEntrySchema` validates, errors appear under each field in plain language.
 * Editing: name, action and reason only; the mobile and masked ID are shown read-only with a note
 * (to change identifiers, deactivate and add a new entry).
 * Server errors (`WATCHLIST_DUPLICATE`, `WATCHLIST_IDENTIFIER_REQUIRED`, `WATCHLIST_NOT_FOUND`) are
 * explained on the field or in a banner. The body renders only while open (`destroyOnHidden`), so
 * a typed ID number disappears when it closes. Governing permission: watchlist.manage (the page).
 */
import { useState } from 'react';
import { Alert, Button, Descriptions, Drawer, Flex, Form, Input, Radio, Typography } from 'antd';
import type { WatchlistActionType, WatchlistEntry } from '@entrygate/shared';
import { WATCHLIST_ACTION_TYPES } from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useCreateWatchlistEntry, useUpdateWatchlistEntry } from '@/api/security';
import { Field } from '@/features/admin/users/fields';
import type { LabelKey } from '@/i18n/en';
import { WithHistory } from '@/features/audit/EntityHistory';
import { useLabels } from '@/i18n/labels';
import { WatchlistActionTag } from './WatchlistActionTag';
import {
  EMPTY_WATCHLIST_FORM,
  validateWatchlistCreate,
  validateWatchlistUpdate,
  watchlistServerError,
  type WatchlistErrors,
  type WatchlistFormValues,
} from './watchlistModel';
import { useUnsavedChanges } from '@/pwa/busy';

/** Props of {@link WatchlistDrawer}. */
export interface WatchlistDrawerProps {
  open: boolean;
  /** The entry to edit; omit to add. */
  entry?: WatchlistEntry;
  onClose: () => void;
  /** After adding. */
  onCreated: (entry: WatchlistEntry) => void;
  /** After editing. */
  onUpdated: (entry: WatchlistEntry) => void;
  /** The entry was deleted by someone else (404): the page refreshes its list. */
  onGone?: () => void;
  /** "View existing entry" after a duplicate: the page shows the active entry that matches. */
  onViewExisting?: (entryId: string) => void;
}

/** Add / edit drawer of the watchlist. */
export function WatchlistDrawer({ open, entry, onClose, ...rest }: WatchlistDrawerProps) {
  const t = useLabels();
  return (
    <Drawer
      open={open}
      onClose={onClose}
      destroyOnHidden
      size={520}
      title={entry ? t('watchlist.edit.title') : t('watchlist.add')}
    >
      <WithHistory entity="WatchlistEntry" id={entry?.id}>
        <WatchlistForm key={entry?.id ?? 'new'} entry={entry} onClose={onClose} {...rest} />
      </WithHistory>
    </Drawer>
  );
}

function WatchlistForm({
  entry,
  onClose,
  onCreated,
  onUpdated,
  onGone,
  onViewExisting,
}: Omit<WatchlistDrawerProps, 'open'>) {
  const t = useLabels();
  const create = useCreateWatchlistEntry();
  const update = useUpdateWatchlistEntry();
  const [values, setValues] = useState<WatchlistFormValues>(
    entry
      ? { ...EMPTY_WATCHLIST_FORM, name: entry.name, action: entry.action, reason: entry.reason }
      : EMPTY_WATCHLIST_FORM,
  );
  useUnsavedChanges(values);
  const [errors, setErrors] = useState<WatchlistErrors>({});
  const [banner, setBanner] = useState<LabelKey | undefined>();
  /** The active entry that already matches (from `details.entryId` of a duplicate). */
  const [existingId, setExistingId] = useState<string | undefined>();
  const busy = create.isPending || update.isPending;

  const set = <K extends keyof WatchlistFormValues>(key: K, value: WatchlistFormValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    setErrors((e) => {
      // Typing a mobile or ID also clears the "give one of them" message under the mobile field.
      const drop = new Set<string>([key]);
      if (key === 'idNumber' || key === 'mobile') drop.add('mobile');
      if (![...drop].some((k) => k in e)) return e;
      return Object.fromEntries(Object.entries(e).filter(([k]) => !drop.has(k)));
    });
  };

  const submit = async () => {
    setBanner(undefined);
    setExistingId(undefined);
    try {
      if (entry) {
        const body = validateWatchlistUpdate(values);
        if (!body.ok) return setErrors(body.errors);
        onUpdated(await update.mutateAsync({ id: entry.id, body: body.data }));
      } else {
        const body = validateWatchlistCreate(values);
        if (!body.ok) return setErrors(body.errors);
        onCreated(await create.mutateAsync(body.data));
      }
      onClose();
    } catch (e) {
      const mapped = watchlistServerError(e, errorLabelKey(e));
      if (mapped.field && !entry) setErrors({ [mapped.field]: mapped.key });
      else setBanner(mapped.key);
      setExistingId(mapped.entryId);
      if (mapped.gone) onGone?.();
    }
  };

  const actionOption = (action: WatchlistActionType) => (
    <Radio.Button
      key={action}
      value={action}
      style={{
        display: 'block',
        height: 'auto',
        lineHeight: 1.4,
        padding: '10px 14px',
        marginBottom: 8,
        borderRadius: 8,
        whiteSpace: 'normal',
      }}
    >
      <Flex vertical gap={2}>
        <WatchlistActionTag action={action} />
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          {t(`watchlist.action.${action}.help` as LabelKey)}
        </Typography.Text>
      </Flex>
    </Radio.Button>
  );

  return (
    <Form layout="vertical" onFinish={() => void submit()} noValidate>
      {banner && <Alert type="error" showIcon title={t(banner)} style={{ marginBottom: 16 }} />}

      <Field id="wl-name" label={t('watchlist.field.name')} error={errors.name} required>
        <Input
          id="wl-name"
          size="large"
          autoFocus
          maxLength={100}
          autoComplete="off"
          value={values.name}
          status={errors.name ? 'error' : undefined}
          onChange={(e) => set('name', e.target.value)}
        />
      </Field>

      {entry ? (
        <>
          <Descriptions
            column={1}
            size="small"
            bordered
            style={{ marginBottom: 8 }}
            items={[
              { key: 'mobile', label: t('watchlist.field.mobile'), children: entry.mobile ?? '—' },
              {
                key: 'id',
                label: t('watchlist.field.idNumber'),
                children: entry.idNumberMasked ?? '—',
              },
            ]}
          />
          <Typography.Paragraph type="secondary" style={{ marginBottom: 18 }}>
            {t('watchlist.edit.identifiersFixed')}
          </Typography.Paragraph>
        </>
      ) : (
        <>
          <Field id="wl-mobile" label={t('watchlist.field.mobile')} error={errors.mobile}>
            <Input
              id="wl-mobile"
              size="large"
              inputMode="tel"
              maxLength={10}
              autoComplete="off"
              value={values.mobile}
              status={errors.mobile ? 'error' : undefined}
              onChange={(e) => set('mobile', e.target.value.replace(/\D/g, ''))}
            />
          </Field>
          {existingId && onViewExisting && (
            <Button
              type="link"
              style={{ marginTop: -12, marginBottom: 8, paddingLeft: 0 }}
              onClick={() => onViewExisting(existingId)}
            >
              {t('watchlist.viewExisting')}
            </Button>
          )}
          <Field
            id="wl-id"
            label={t('watchlist.field.idNumber')}
            error={errors.idNumber}
            hint={t('watchlist.field.idNumber.hint')}
          >
            <Input
              id="wl-id"
              size="large"
              maxLength={24}
              autoComplete="off"
              autoCapitalize="characters"
              value={values.idNumber}
              status={errors.idNumber ? 'error' : undefined}
              onChange={(e) => set('idNumber', e.target.value)}
            />
          </Field>
          <Typography.Paragraph type="secondary" style={{ marginTop: -8 }}>
            {t('watchlist.field.identifierRule')}
          </Typography.Paragraph>
        </>
      )}

      <Field id="wl-action" label={t('watchlist.field.action')} error={errors.action} required>
        <Radio.Group
          id="wl-action"
          value={values.action}
          style={{ width: '100%' }}
          onChange={(e) => set('action', e.target.value as WatchlistActionType)}
        >
          {WATCHLIST_ACTION_TYPES.map(actionOption)}
        </Radio.Group>
      </Field>

      <Field
        id="wl-reason"
        label={t('watchlist.field.reason')}
        error={errors.reason}
        hint={t('watchlist.field.reason.hint')}
        required
      >
        <Input.TextArea
          id="wl-reason"
          rows={3}
          maxLength={300}
          showCount
          value={values.reason}
          status={errors.reason ? 'error' : undefined}
          onChange={(e) => set('reason', e.target.value)}
        />
      </Field>

      <Flex gap={8} justify="flex-end" style={{ marginTop: 8 }}>
        <Button size="large" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="primary" size="large" htmlType="submit" loading={busy}>
          {t(entry ? 'users.save' : 'watchlist.create')}
        </Button>
      </Flex>
    </Form>
  );
}
