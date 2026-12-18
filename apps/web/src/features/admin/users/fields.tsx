/**
 * @file features/admin/users/fields.tsx
 * @module web/features/admin/users
 *
 * Small building blocks shared by the user form and the password dialog:
 *   - `Field`: a labelled form row with an inline error (`role="alert"`) and optional hint;
 *   - `PolicyList`: the live password policy checklist (tick + text, never colour only);
 *   - `CopyButton`: copies a value to the clipboard and says "Copied";
 *   - `PasswordField`: password input with a "Generate strong password" helper and a Copy button.
 * Secrets stay in the caller's component state only; these components never store or log them.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Button, Flex, Form, Input, Typography } from 'antd';
import {
  CheckCircleFilled,
  CheckOutlined,
  CopyOutlined,
  KeyOutlined,
  MinusCircleOutlined,
} from '@ant-design/icons';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { generatePassword, passwordChecks, type PolicyCheck } from './usersModel';

/** Props of {@link Field}. */
export interface FieldProps {
  /** DOM id of the control, wired to the visible label. */
  id: string;
  /** Visible label text. */
  label: string;
  /** Label key of the inline error, if any. */
  error?: LabelKey;
  /** Hint under the control. */
  hint?: ReactNode;
  /** Marks the label as required. */
  required?: boolean;
  children: ReactNode;
}

/** A labelled form row with an inline, announced error message. */
export function Field({ id, label, error, hint, required, children }: FieldProps) {
  const t = useLabels();
  return (
    <Form.Item
      // Vertical on its own: the reset dialogs render Fields outside a <Form>, where the label
      // would otherwise sit beside the control and squeeze it on a phone.
      layout="vertical"
      label={label}
      htmlFor={id}
      required={required}
      validateStatus={error ? 'error' : undefined}
      help={error ? <span role="alert">{t(error)}</span> : undefined}
      extra={error ? undefined : hint}
      style={{ marginBottom: 18 }}
    >
      {children}
    </Form.Item>
  );
}

/** The password policy checklist (ticks as the value satisfies each rule; the icon AND the text carry the state). */
export function PolicyList({ checks, id }: { checks: readonly PolicyCheck[]; id?: string }) {
  const t = useLabels();
  return (
    <ul
      id={id}
      style={{ listStyle: 'none', margin: '6px 0 0', padding: 0 }}
      aria-label={t('users.rule.title')}
    >
      {checks.map((c) => (
        <li key={c.key} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {c.ok ? (
            <CheckCircleFilled
              style={{ color: '#389e0d' }}
              role="img"
              aria-label={t('users.rule.met')}
            />
          ) : (
            <MinusCircleOutlined
              style={{ color: '#8c8c8c' }}
              role="img"
              aria-label={t('users.rule.notMet')}
            />
          )}
          <Typography.Text type={c.ok ? 'success' : 'secondary'}>{t(c.key)}</Typography.Text>
        </li>
      ))}
    </ul>
  );
}

/** Copies `value` to the clipboard; the button reads "Copied" for two seconds. */
export function CopyButton({ value, disabled }: { value: string; disabled?: boolean }) {
  const t = useLabels();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      disabled={disabled}
      icon={copied ? <CheckOutlined /> : <CopyOutlined />}
      onClick={() => {
        void navigator.clipboard
          ?.writeText(value)
          .then(() => setCopied(true))
          .catch(() => undefined);
      }}
    >
      {copied ? t('users.copied') : t('users.copy')}
    </Button>
  );
}

/** Props of {@link PasswordField}. */
export interface PasswordFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: LabelKey;
  required?: boolean;
  /** Hint under the field, e.g. what happens without a password. */
  hint?: ReactNode;
}

/**
 * Password input with the live policy checklist, a "Generate strong password" button (the value
 * is then shown, so the admin can read it out or copy it) and a Copy button.
 */
export function PasswordField({
  id,
  label,
  value,
  onChange,
  error,
  required,
  hint,
}: PasswordFieldProps) {
  const t = useLabels();
  const [visible, setVisible] = useState(false);
  return (
    <Field id={id} label={label} error={error} required={required} hint={hint}>
      <Flex vertical gap={8}>
        <Input.Password
          id={id}
          size="large"
          autoComplete="new-password"
          spellCheck={false}
          maxLength={128}
          value={value}
          status={error ? 'error' : undefined}
          visibilityToggle={{ visible, onVisibleChange: setVisible }}
          aria-describedby={`${id}-policy`}
          onChange={(e) => onChange(e.target.value)}
        />
        <Flex gap={8} wrap>
          <Button
            icon={<KeyOutlined />}
            onClick={() => {
              onChange(generatePassword());
              setVisible(true);
            }}
          >
            {t('users.password.generate')}
          </Button>
          <CopyButton value={value} disabled={value === ''} />
        </Flex>
        <PolicyList id={`${id}-policy`} checks={passwordChecks(value)} />
      </Flex>
    </Field>
  );
}
