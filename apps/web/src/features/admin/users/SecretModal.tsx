/**
 * @file features/admin/users/SecretModal.tsx
 * @module web/features/admin/users
 *
 * Two dialogs for passwords (ADR-025, ADR-041; the server never returns a password):
 *   - `SecretModal`: "Set / reset password" for one person. Validates with the shared password
 *     policy, saves, and then shows the password once with a Copy button so the admin can hand it
 *     over.
 *   - `CredentialsModal`: shown once after creating a user that has a password.
 * Both are mounted only while open, so their state (the secret) is discarded the moment they
 * close; nothing is cached, stored or logged. Governing permission: user.manage (the calling
 * screen).
 */
import { useState } from 'react';
import { Alert, Button, Descriptions, Flex, Modal, Typography } from 'antd';
import { errorLabelKey } from '@/api/errors';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { CopyButton, PasswordField } from './fields';
import { isValidPassword } from './usersModel';
import { useFormInProgress } from '@/pwa/busy';

/** Props of {@link SecretModal}. */
export interface SecretModalProps {
  /** Name of the person, shown in the title. */
  personName: string;
  /** Saves the password; rejects with the API error. */
  onSubmit: (password: string) => Promise<unknown>;
  /** Called after a successful save (for the toast). */
  onSaved: () => void;
  /** Closes the dialog (the parent unmounts it). */
  onClose: () => void;
}

/** Set / reset password dialog. */
export function SecretModal({ personName, onSubmit, onSaved, onClose }: SecretModalProps) {
  const t = useLabels();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<LabelKey | undefined>();
  const [saved, setSaved] = useState(false);
  // Typed, or saved and on screen for its one and only time.
  useFormInProgress(value !== '');
  const valid = isValidPassword(value);

  const submit = async () => {
    if (!valid) {
      setError('users.err.password');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await onSubmit(value);
      onSaved();
      setSaved(true);
    } catch (e) {
      setError(errorLabelKey(e));
    } finally {
      setBusy(false);
    }
  };

  const title = t('users.password.title', { name: personName });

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
            {t('users.password.save')}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={8}>
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          {t('users.password.note')}
        </Typography.Paragraph>
        <PasswordField
          id="reset-secret"
          label={t('users.field.newPassword')}
          value={value}
          onChange={setValue}
          error={error}
          required
        />
      </Flex>
    </Modal>
  );
}

/** Props of {@link CredentialsModal}. */
export interface CredentialsModalProps {
  /** Name of the person created. */
  personName: string;
  /** Email the person signs in with, if any. */
  email?: string;
  /** Mobile number the person signs in with, if any. */
  phone?: string;
  /** The password the admin set (shown once). */
  password: string;
  onClose: () => void;
}

/** "User created" hand-over sheet: the sign-in email / mobile and the password, shown once, with Copy. */
export function CredentialsModal({
  personName,
  email,
  phone,
  password,
  onClose,
}: CredentialsModalProps) {
  const t = useLabels();
  // The password is shown this once: a reload would lose it.
  useFormInProgress(true);
  const rows: { key: string; label: string; value: string; secret?: boolean }[] = [];
  if (email) rows.push({ key: 'email', label: t('users.field.email'), value: email });
  if (phone) rows.push({ key: 'phone', label: t('users.field.phone'), value: phone });
  rows.push({ key: 'pw', label: t('users.field.password'), value: password, secret: true });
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
