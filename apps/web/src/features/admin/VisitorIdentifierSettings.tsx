/**
 * @file features/admin/VisitorIdentifierSettings.tsx
 * @module web/features/admin
 *
 * Admin card "Visitor identifier" (ADR-024): which one value the guard types to recognise a
 * returning visitor (mobile number, email, ID number or a custom code with an optional pattern).
 * Shows a plain-language explanation per type, a live "Test a value" box that runs the SAME shared
 * `normalizeVisitorIdentifier` the guard screen and the API use, and a warning that changing the
 * type means visitors recorded under the old one will not be recognised. Saves with
 * `PUT /admin/settings/visitor-identifier` (audited by the server) and shows a success toast.
 * Governing permission: config.manage (route). Data: `GET /settings/visitor-identifier`.
 */
import { useState } from 'react';
import { Alert, Button, Flex, Input, Radio, Skeleton, Switch, Typography, message } from 'antd';
import {
  normalizeVisitorIdentifier,
  VISITOR_IDENTIFIER_TYPES,
  VisitorIdentifierConfigSchema,
  type VisitorIdentifierConfig,
  type VisitorIdentifierType,
} from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useSaveVisitorIdentifier, useVisitorIdentifierConfig } from '@/api/visits';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { useUnsavedChanges } from '@/pwa/busy';

/** Default label offered when the admin switches type and has not edited the label. */
const DEFAULT_LABEL: Record<VisitorIdentifierType, string> = {
  MOBILE: 'Mobile number',
  EMAIL: 'Email address',
  ID_NUMBER: 'ID number',
  CUSTOM: 'Visitor code',
};

/** Props of {@link VisitorIdentifierEditor}. */
export interface VisitorIdentifierEditorProps {
  /** The saved setting the form starts from. */
  initial: VisitorIdentifierConfig;
  /** Called with the validated setting when the admin presses Save. */
  onSave: (value: VisitorIdentifierConfig) => void;
  /** True while the save request runs. */
  saving?: boolean;
  /** Plain-language error of the last save, if any. */
  error?: string;
}

/**
 * The editor form (pure view over props, so it is unit tested without the network).
 * The type radio, label, help text, and for CUSTOM only the pattern and the uppercase switch.
 */
export function VisitorIdentifierEditor({
  initial,
  onSave,
  saving = false,
  error,
}: VisitorIdentifierEditorProps) {
  const t = useLabels();
  const [draft, setDraft] = useState<VisitorIdentifierConfig>(initial);
  useUnsavedChanges(draft, initial);
  const [sample, setSample] = useState('');

  const parsed = VisitorIdentifierConfigSchema.safeParse(draft);
  const patternError =
    draft.type === 'CUSTOM' && draft.pattern
      ? parsed.success
        ? undefined
        : t('identifier.invalidPattern')
      : undefined;
  const typeChanged = draft.type !== initial.type;
  const testable = parsed.success ? parsed.data : null;
  const test = testable && sample.trim() ? normalizeVisitorIdentifier(testable, sample) : null;

  const changeType = (type: VisitorIdentifierType) => {
    setDraft((d) => {
      // Keep a label the admin wrote; swap it when it is still the previous type's default.
      const label = d.label === DEFAULT_LABEL[d.type] ? DEFAULT_LABEL[type] : d.label;
      // A pattern only exists for CUSTOM; the shared schema rejects it for other types.
      return type === 'CUSTOM' ? { ...d, type, label } : { ...d, type, label, pattern: undefined };
    });
  };

  return (
    <Flex vertical gap={20} style={{ maxWidth: 720 }}>
      <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
        {t('identifier.intro')}
      </Typography.Paragraph>

      <div>
        <Typography.Text strong>{t('identifier.type')}</Typography.Text>
        <Radio.Group
          value={draft.type}
          onChange={(e) => changeType(e.target.value as VisitorIdentifierType)}
          style={{ display: 'block', marginTop: 8 }}
        >
          <Flex vertical gap={10}>
            {VISITOR_IDENTIFIER_TYPES.map((type) => (
              <Radio key={type} value={type} style={{ alignItems: 'flex-start' }}>
                <strong>{t(`identifier.type.${type}` as LabelKey)}</strong>
                <br />
                <Typography.Text type="secondary">
                  {t(`identifier.type.${type}.help` as LabelKey)}
                </Typography.Text>
              </Radio>
            ))}
          </Flex>
        </Radio.Group>
      </div>

      {typeChanged && (
        <Alert
          type="warning"
          showIcon
          title={t('identifier.warning.title')}
          description={t('identifier.warning.text')}
        />
      )}

      <div>
        <label htmlFor="identifier-label" style={{ fontWeight: 600 }}>
          {t('identifier.label')}
        </label>
        <Input
          id="identifier-label"
          size="large"
          maxLength={40}
          value={draft.label}
          status={draft.label.trim() ? undefined : 'error'}
          onChange={(e) => setDraft({ ...draft, label: e.target.value })}
          style={{ marginTop: 6 }}
        />
      </div>

      <div>
        <label htmlFor="identifier-help" style={{ fontWeight: 600 }}>
          {t('identifier.helpText')}
        </label>
        <Input
          id="identifier-help"
          size="large"
          maxLength={120}
          value={draft.helpText ?? ''}
          onChange={(e) =>
            setDraft({ ...draft, helpText: e.target.value === '' ? undefined : e.target.value })
          }
          style={{ marginTop: 6 }}
        />
      </div>

      {draft.type === 'CUSTOM' && (
        <>
          <div>
            <label htmlFor="identifier-pattern" style={{ fontWeight: 600 }}>
              {t('identifier.pattern')}
            </label>
            <Input
              id="identifier-pattern"
              size="large"
              maxLength={100}
              spellCheck={false}
              autoCapitalize="none"
              value={draft.pattern ?? ''}
              status={patternError ? 'error' : undefined}
              onChange={(e) =>
                setDraft({ ...draft, pattern: e.target.value === '' ? undefined : e.target.value })
              }
              style={{ marginTop: 6, fontFamily: 'monospace' }}
            />
            <Typography.Text
              type={patternError ? 'danger' : 'secondary'}
              role={patternError ? 'alert' : undefined}
            >
              {patternError ?? t('identifier.pattern.help')}
            </Typography.Text>
          </div>
          <Flex align="center" gap={12}>
            <Switch
              checked={draft.uppercase}
              onChange={(uppercase) => setDraft({ ...draft, uppercase })}
              aria-labelledby="identifier-upper-label"
            />
            <span id="identifier-upper-label" style={{ fontWeight: 600 }}>
              {t('identifier.uppercase')}
            </span>
          </Flex>
        </>
      )}

      <div
        style={{ padding: 16, borderRadius: 12, border: '1px dashed #bfbfbf' }}
        aria-live="polite"
      >
        <label htmlFor="identifier-test" style={{ fontWeight: 600 }}>
          {t('identifier.test.title')}
        </label>
        <Input
          id="identifier-test"
          size="large"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          placeholder={t('identifier.test.placeholder')}
          value={sample}
          onChange={(e) => setSample(e.target.value)}
          style={{ marginTop: 6 }}
        />
        {test && (
          <Typography.Text
            type={test.ok ? 'success' : 'danger'}
            style={{ display: 'block', marginTop: 8 }}
          >
            {test.ok
              ? t('identifier.test.ok', { value: test.value })
              : t('identifier.test.error', { message: test.message })}
          </Typography.Text>
        )}
      </div>

      {error && <Alert type="error" showIcon title={error} />}

      <Flex>
        <Button
          type="primary"
          size="large"
          loading={saving}
          disabled={!parsed.success}
          style={{ minHeight: 56, minWidth: 160 }}
          onClick={() => parsed.success && onSave(parsed.data)}
        >
          {t('identifier.save')}
        </Button>
      </Flex>
    </Flex>
  );
}

/**
 * The "Visitor identifier" card: loads the setting, renders {@link VisitorIdentifierEditor} and
 * saves it. The editor is remounted (via `key`) after a save so "changed" is measured against the
 * newly saved value.
 */
export function VisitorIdentifierSettings() {
  const t = useLabels();
  const query = useVisitorIdentifierConfig();
  const save = useSaveVisitorIdentifier();
  const [messageApi, holder] = message.useMessage();

  if (query.isLoading) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (!query.data) {
    return <Alert type="error" showIcon title={t(errorLabelKey(query.error))} />;
  }

  return (
    <>
      {holder}
      <VisitorIdentifierEditor
        key={JSON.stringify(query.data)}
        initial={query.data}
        saving={save.isPending}
        error={save.isError ? t(errorLabelKey(save.error)) : undefined}
        onSave={(value) =>
          save.mutate(value, {
            onSuccess: () => void messageApi.success(t('identifier.saved')),
          })
        }
      />
    </>
  );
}
