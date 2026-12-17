/**
 * @file components/DynamicForm.tsx
 * @module web/components
 *
 * Renders the extra fields of a configurable visitor form (shared `FormDefinition`, SYSTEM_DESIGN
 * §5.2) as large touch-friendly inputs: text, textarea, number, phone, email, select, date and
 * boolean. It is a controlled component: the parent owns the answers and validates them with
 * `validateCustomData` (lib/customData.ts), passing the per-field errors back in. Used by the
 * guard check-in (the real form) and by the admin form builder (live preview, `preview` mode).
 * Governing permission: none (a presentational component); config: the form definition.
 */
import type { ReactNode } from 'react';
import { Input, InputNumber, Segmented, Select, Typography } from 'antd';
import type { FormDefinition, FormField } from '@entrygate/shared';
import { useLabels, type LabelVars } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import type { CustomDataErrorKind } from '@/lib/customData';

/** Props of {@link DynamicForm}. */
export interface DynamicFormProps {
  /** The form version to render. */
  definition: FormDefinition;
  /** Current answers, keyed by field key. */
  value: Record<string, unknown>;
  /** Called with the full new answers on every change. */
  onChange: (next: Record<string, unknown>) => void;
  /** Error kinds by field key, shown under the field once present. */
  errors?: Record<string, CustomDataErrorKind>;
  /** Input size; `large` (default) for the guard tablet. */
  size?: 'middle' | 'large';
}

const ERROR_LABEL: Record<CustomDataErrorKind, LabelKey> = {
  required: 'form.error.required',
  phone: 'form.error.phone',
  email: 'form.error.email',
  number: 'form.error.number',
  select: 'form.error.select',
  date: 'form.error.date',
  invalid: 'form.error.invalid',
};

function FieldShell({
  field,
  error,
  children,
}: {
  field: FormField;
  error?: string;
  children: ReactNode;
}) {
  const id = `df-${field.key}`;
  return (
    <div style={{ marginBottom: 20 }} data-field={field.key}>
      <label
        htmlFor={id}
        style={{ display: 'block', fontWeight: 600, fontSize: 16, marginBottom: 6 }}
      >
        {field.label}
        {field.required && (
          <span aria-hidden="true" style={{ color: '#cf1322' }}>
            {' *'}
          </span>
        )}
      </label>
      {children}
      {field.helpText && !error && (
        <Typography.Text type="secondary" style={{ display: 'block', marginTop: 4 }}>
          {field.helpText}
        </Typography.Text>
      )}
      {error && (
        <Typography.Text type="danger" role="alert" style={{ display: 'block', marginTop: 4 }}>
          {error}
        </Typography.Text>
      )}
    </div>
  );
}

/**
 * The dynamic form.
 *
 * @param props - See {@link DynamicFormProps}.
 */
export function DynamicForm({
  definition,
  value,
  onChange,
  errors,
  size = 'large',
}: DynamicFormProps) {
  const t = useLabels();
  const set = (key: string, v: unknown) => onChange({ ...value, [key]: v });
  const status = (key: string) => (errors?.[key] ? 'error' : undefined);

  return (
    <div>
      {definition.fields.map((field) => {
        const id = `df-${field.key}`;
        const raw = value[field.key];
        const err = errors?.[field.key];
        const vars: LabelVars = { label: field.label };
        const errorText = err ? t(ERROR_LABEL[err], vars) : undefined;
        let control: ReactNode;
        switch (field.type) {
          case 'textarea':
            control = (
              <Input.TextArea
                id={id}
                size={size}
                rows={3}
                value={(raw as string | undefined) ?? ''}
                maxLength={field.maxLength ?? 1000}
                placeholder={field.placeholder}
                status={status(field.key)}
                onChange={(e) => set(field.key, e.target.value)}
              />
            );
            break;
          case 'number':
            control = (
              <InputNumber
                id={id}
                size={size}
                style={{ width: '100%' }}
                inputMode="decimal"
                value={typeof raw === 'number' ? raw : null}
                placeholder={field.placeholder}
                status={status(field.key)}
                onChange={(n) => set(field.key, n ?? undefined)}
              />
            );
            break;
          case 'phone':
            control = (
              <Input
                id={id}
                size={size}
                inputMode="numeric"
                maxLength={10}
                value={(raw as string | undefined) ?? ''}
                placeholder={field.placeholder ?? '9876543210'}
                status={status(field.key)}
                onChange={(e) => set(field.key, e.target.value.replace(/\D/g, ''))}
              />
            );
            break;
          case 'email':
            control = (
              <Input
                id={id}
                size={size}
                type="email"
                inputMode="email"
                value={(raw as string | undefined) ?? ''}
                placeholder={field.placeholder ?? 'name@company.com'}
                status={status(field.key)}
                onChange={(e) => set(field.key, e.target.value)}
              />
            );
            break;
          case 'select':
            control = (
              <Select
                id={id}
                size={size}
                style={{ width: '100%' }}
                value={(raw as string | undefined) ?? undefined}
                placeholder={field.placeholder ?? t('form.select.placeholder')}
                status={status(field.key)}
                options={(field.options ?? []).map((o) => ({ value: o, label: o }))}
                allowClear={!field.required}
                onChange={(v) => set(field.key, v)}
              />
            );
            break;
          case 'date':
            // The native date input gives a big touch-friendly picker and an ISO value.
            control = (
              <Input
                id={id}
                size={size}
                type="date"
                value={(raw as string | undefined) ?? ''}
                status={status(field.key)}
                onChange={(e) => set(field.key, e.target.value)}
              />
            );
            break;
          case 'boolean':
            control = (
              <Segmented
                id={id}
                size={size}
                value={raw === true ? 'yes' : 'no'}
                options={[
                  { value: 'yes', label: t('common.yes') },
                  { value: 'no', label: t('common.no') },
                ]}
                onChange={(v) => set(field.key, v === 'yes')}
              />
            );
            break;
          default:
            control = (
              <Input
                id={id}
                size={size}
                value={(raw as string | undefined) ?? ''}
                maxLength={field.maxLength ?? 200}
                placeholder={field.placeholder}
                status={status(field.key)}
                // ID numbers are sensitive: no autofill/spellcheck so nothing is kept by the browser.
                autoComplete={field.sensitive ? 'off' : undefined}
                spellCheck={field.sensitive ? false : undefined}
                onChange={(e) => set(field.key, e.target.value)}
              />
            );
        }
        return (
          <FieldShell key={field.key} field={field} error={errorText}>
            {control}
          </FieldShell>
        );
      })}
    </div>
  );
}
