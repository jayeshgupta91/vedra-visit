/**
 * @file components/DynamicForm.tsx
 * @module web/components
 *
 * Renders the extra fields of a configurable visitor form (shared `FormDefinition`, SYSTEM_DESIGN
 * §5.2) as large touch-friendly inputs: text, textarea, number, phone, email, select, date and
 * boolean. It is a controlled component: the parent owns the answers and validates them with
 * `validateCustomData` (lib/customData.ts), passing the per-field errors back in. Used by the
 * guard check-in (the real form) and by the admin form builder (live preview, `preview` mode).
 * A field with a `showIf` rule is only shown while the rule is true, decided by the shared
 * `visibleFormFieldKeys` (the same function the API validates with).
 * Governing permission: none (a presentational component); config: the form definition.
 */
import type { ReactNode } from 'react';
import { Input, InputNumber, Segmented, Select, Typography } from 'antd';
import {
  visibleFormFieldKeys,
  type FormDefinition,
  type FormField,
  type FormRuleContext,
} from '@entrygate/shared';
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
  /** Visit facts for `visit.*` show-if rules (type, site, gate codes, purpose). */
  context?: FormRuleContext;
  /**
   * Layout only: `2` puts short fields side by side (textareas stay full width). Default `1`, which
   * is the phone / builder-preview layout; the guard check-in passes 2 from 768 px up.
   */
  columns?: 1 | 2;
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
  fullRow,
  children,
}: {
  field: FormField;
  error?: string;
  /** In the two-column layout, span both columns (long text). */
  fullRow?: boolean;
  children: ReactNode;
}) {
  const id = `df-${field.key}`;
  return (
    <div
      style={{ marginBottom: 20, gridColumn: fullRow ? '1 / -1' : undefined, minWidth: 0 }}
      data-field={field.key}
    >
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
  context,
  columns = 1,
}: DynamicFormProps) {
  const t = useLabels();
  // Fields whose show-if rule is false are not rendered (and the server drops their answers).
  const visible = new Set(visibleFormFieldKeys(definition, value, context));
  const set = (key: string, v: unknown) => onChange({ ...value, [key]: v });
  const status = (key: string) => (errors?.[key] ? 'error' : undefined);

  return (
    <div
      style={
        columns === 2
          ? { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', columnGap: 20 }
          : undefined
      }
    >
      {definition.fields
        .filter((field) => visible.has(field.key))
        .map((field) => {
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
            <FieldShell
              key={field.key}
              field={field}
              error={errorText}
              fullRow={field.type === 'textarea'}
            >
              {control}
            </FieldShell>
          );
        })}
    </div>
  );
}
