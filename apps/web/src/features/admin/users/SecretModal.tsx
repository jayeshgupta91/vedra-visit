/**
 * @file features/admin/users/SecretModal.tsx
 * @module web/features/admin/users
 *
 * Two dialogs for secrets (ADR-025; the server never returns a password or PIN):
 *   - `SecretModal`: "Reset password" / "Set PIN" for one person. Validates with the shared
 *     password / PIN policy, saves, and for a password then shows it once with a Copy button so
 *     the admin can hand it over. A PIN closes straight away (the admin typed it).
 *   - `CredentialsModal`: shown once after creating a staff login that has a password and/or PIN.
 * Both are mounted only while open, so their state (the secret) is discarded the moment they
 * close; nothing is cached, stored or logged. Governing permission: user.manage / org.manage (the
 * calling tab).
 */
import { useState } from 'react';
import { Alert, Button, Descriptions, Flex, Modal, Typography } from 'antd';
import { errorLabelKey } from '@/api/errors';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { CopyButton, PasswordField, PinField } from './fields';
import { isValidPassword, isValidPin } from './usersModel';

/** Props of {@link SecretModal}. */
export interface SecretModalProps {
  /** Which secret is being set. */
  kind: 'password' | 'pin';
  /** Name of the person, shown in the title. */
  personName: string;
  /** Saves the secret; rejects with the API error. */
  onSubmit: (secret: string) => Promise<unknown>;
  /** Called after a successful save (for the toast). */
  onSaved: () => void;
  /** Closes the dialog (the parent unmounts it). */
  onClose: () => void;
}

/** Reset password / Set PIN dialog. */
export function SecretModal({ kind, personName, onSubmit, onSaved, onClose }: SecretModalProps) {
  const t = useLabels();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<LabelKey | undefined>();
  const [saved, setSaved] = useState(false);
  const valid = kind === 'password' ? isValidPassword(value) : isValidPin(value);

  const submit = async () => {
    if (!valid) {
      setError(kind === 'password' ? 'users.err.password' : 'users.err.pin');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit(value);
      onSaved();
      if (kind === 'password') setSaved(true);
      else onClose();
    } catch (e) {
      setError(errorLabelKey(e));
    } finally {
      setBusy(false);
    }
  };

  const title = t(kind === 'password' ? 'users.password.title' : 'users.pin.title', {
    name: personName,
  });

  if (saved) {
    return (
      <Modal
        open
        title={title}
        onCancel={onClose}
        footer={
          <Button type="primary" size="large" onClick={onClose}>
            {t('users.done')}
          </Button>
        }
      >
        <Flex vertical gap={12}>
          <Alert type="success" showIcon title={t('users.password.savedOnce')} />
          <Typography.Text
            strong
            style={{ fontFamily: 'monospace', fontSize: 20 }}
            data-testid="revealed-secret"
          >
            {value}
          </Typography.Text>
          <div>
            <CopyButton value={value} />
          </div>
        </Flex>
      </Modal>
    );
  }

  return (
    <Modal
      open
      title={title}
      onCancel={onClose}
      destroyOnHidden
      footer={
        <Flex gap={8} justify="flex-end">
          <Button size="large" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="primary"
            size="large"
            loading={busy}
            disabled={!valid}
            onClick={() => void submit()}
          >
            {t(kind === 'password' ? 'users.password.save' : 'users.pin.save')}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={8}>
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          {t(kind === 'password' ? 'users.password.note' : 'users.pin.note')}
        </Typography.Paragraph>
        {kind === 'password' ? (
          <PasswordField
            id="reset-secret"
            label={t('users.field.newPassword')}
            value={value}
            onChange={setValue}
            error={error}
            required
          />
        ) : (
          <PinField
            id="reset-secret"
            label={t('users.field.newPin')}
            value={value}
            onChange={setValue}
            error={error}
          />
        )}
      </Flex>
    </Modal>
  );
}

/** Props of {@link CredentialsModal}. */
export interface CredentialsModalProps {
  /** Name of the person created. */
  personName: string;
  /** Email the person logs in with, if any. */
  email?: string;
  /** Employee code the person logs in with, if any. */
  employeeCode?: string;
  /** The password the admin set (shown once). */
  password?: string;
  /** The PIN the admin set (shown once). */
  pin?: string;
  onClose: () => void;
}

/** "User created" hand-over sheet: the login ids and the secrets, shown once, with Copy buttons. */
export function CredentialsModal({
  personName,
  email,
  employeeCode,
  password,
  pin,
  onClose,
}: CredentialsModalProps) {
  const t = useLabels();
  const rows: { key: string; label: string; value: string; secret?: boolean }[] = [];
  if (email) rows.push({ key: 'email', label: t('users.field.email'), value: email });
  if (employeeCode) rows.push({ key: 'code', label: t('users.field.code'), value: employeeCode });
  if (password)
    rows.push({ key: 'pw', label: t('users.field.password'), value: password, secret: true });
  if (pin) rows.push({ key: 'pin', label: t('users.field.pin'), value: pin, secret: true });
  return (
    <Modal
      open
      title={t('users.created.title', { name: personName })}
      onCancel={onClose}
      footer={
        <Button type="primary" size="large" onClick={onClose}>
          {t('users.done')}
        </Button>
      }
    >
      <Flex vertical gap={12}>
        <Alert type="warning" showIcon title={t('users.created.once')} />
        <Descriptions
          column={1}
          size="small"
          bordered
          items={rows.map((r) => ({
            key: r.key,
            label: r.label,
            children: (
              <Flex justify="space-between" align="center" gap={8}>
                <span style={{ fontFamily: 'monospace' }}>{r.value}</span>
                {r.secret && <CopyButton value={r.value} />}
              </Flex>
            ),
          }))}
        />
      </Flex>
    </Modal>
  );
}
