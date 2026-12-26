/**
 * @file features/studio/SettingInput.tsx
 * @module web/features/studio
 *
 * The input of one setting on the generated settings page. The widget comes from the registry
 * (`def.ui.widget`): switch, number (with unit), text, textarea, url, colour, select, multiselect, secret,
 * json and tri-state (Use the visitor type's setting / Yes / No). Options of select widgets come
 * from the registry (English names), so the registry stays the single source. Values are plain
 * JSON; `null` in a tri-state means "use the visitor type's setting" (ADR-032).
 *
 * Props: `def` (registry entry), `value` (current draft value), `onChange`, `disabled`.
 */
import { useState } from 'react';
import { Input, InputNumber, Radio, Select, Switch } from 'antd';
import type { ConfigDefinition } from '@entrygate/shared';
import { useLabels } from '@/i18n/labels';

/** Props of {@link SettingInput}. */
export interface SettingInputProps {
  def: ConfigDefinition;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled?: boolean;
  /** Accessible name of the input (the setting's label). */
  label: string;
}

/** JSON editor that only commits valid JSON and keeps the typed text while it is invalid. */
function JsonInput({ value, onChange, disabled, label }: Omit<SettingInputProps, 'def'>) {
  const t = useLabels();
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [bad, setBad] = useState(false);
  return (
    <>
      <Input.TextArea
        rows={6}
        disabled={disabled}
        aria-label={label}
        spellCheck={false}
        style={{ fontFamily: 'monospace' }}
        status={bad ? 'error' : undefined}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            setBad(false);
          } catch {
            setBad(true);
          }
        }}
      />
      {bad && <span style={{ color: '#cf1322' }}>{t('studio.rule.jsonInvalid')}</span>}
    </>
  );
}

/** Renders the right input for a registry entry's widget. */
export function SettingInput({ def, value, onChange, disabled, label }: SettingInputProps) {
  const t = useLabels();
  const { widget, unit, options } = def.ui;
  switch (widget) {
    case 'switch':
      return (
        <Switch
          checked={value === true}
          disabled={disabled}
          aria-label={label}
          checkedChildren={t('common.yes')}
          unCheckedChildren={t('common.no')}
          onChange={onChange}
        />
      );
    case 'triState':
      return (
        <Radio.Group
          value={value === true ? 'yes' : value === false ? 'no' : 'inherit'}
          disabled={disabled}
          aria-label={label}
          optionType="button"
          onChange={(e) =>
            onChange(e.target.value === 'yes' ? true : e.target.value === 'no' ? false : null)
          }
          options={[
            { value: 'inherit', label: t('studio.settings.useTypeSetting') },
            { value: 'yes', label: t('common.yes') },
            { value: 'no', label: t('common.no') },
          ]}
        />
      );
    case 'number':
      return (
        <InputNumber
          style={{ minWidth: 160 }}
          size="large"
          disabled={disabled}
          aria-label={label}
          value={typeof value === 'number' ? value : null}
          suffix={unit}
          onChange={(n) => onChange(n === null ? undefined : n)}
        />
      );
    case 'color':
      return (
        <Input
          type="color"
          disabled={disabled}
          aria-label={label}
          style={{ width: 96, height: 44, padding: 4 }}
          value={typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#1d4ed8'}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case 'select':
      return (
        <Select
          style={{ minWidth: 220 }}
          size="large"
          disabled={disabled}
          aria-label={label}
          value={typeof value === 'string' ? value : undefined}
          options={options?.map((o) => ({ value: o.value, label: o.label }))}
          onChange={onChange}
        />
      );
    case 'multiselect':
      return (
        <Select
          mode="multiple"
          style={{ minWidth: 260 }}
          size="large"
          disabled={disabled}
          aria-label={label}
          value={Array.isArray(value) ? (value as string[]) : []}
          options={options?.map((o) => ({ value: o.value, label: o.label }))}
          onChange={onChange}
        />
      );
    case 'secret':
      return (
        <Input.Password
          size="large"
          style={{ maxWidth: 360 }}
          disabled={disabled}
          aria-label={label}
          autoComplete="new-password"
          placeholder={t('studio.settings.secretPlaceholder')}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case 'json':
      return <JsonInput value={value} onChange={onChange} disabled={disabled} label={label} />;
    case 'textarea':
      return (
        <Input.TextArea
          autoSize={{ minRows: 4, maxRows: 12 }}
          style={{ maxWidth: 560 }}
          disabled={disabled}
          aria-label={label}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case 'url':
    case 'text':
    default:
      return (
        <Input
          size="large"
          style={{ maxWidth: 420 }}
          disabled={disabled}
          aria-label={label}
          inputMode={widget === 'url' ? 'url' : undefined}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
}
