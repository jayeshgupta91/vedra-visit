/**
 * @file features/studio/SettingsTab.tsx
 * @module web/features/studio
 *
 * Config Studio "Settings" tab: every registry key that can be overridden at the chosen scope,
 * generated from `CONFIG_REGISTRY` (so a new key needs no new screen). Each row shows the name and
 * help text, an input chosen by the key's widget, a badge saying where the value comes from
 * (Default / Inherited from <scope> / Set here), Save and "Use inherited value" (reset). Values
 * are validated with the key's own Zod schema before sending, and again by the server.
 * Secrets are write-only: the API only says whether one is set.
 * Governing permission: config.manage (route). Data: `GET /admin/config` and its writes.
 */
import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Flex,
  Input,
  Popconfirm,
  Skeleton,
  Tag,
  Typography,
  message,
} from 'antd';
import { SearchOutlined, UndoOutlined } from '@ant-design/icons';
import type { ConfigAdminItem, ConfigDefinition } from '@entrygate/shared';
import {
  useAdminConfig,
  useResetConfig,
  useSetConfig,
  type SettingsScope,
} from '@/api/configStudio';
import { errorLabelKey } from '@/api/errors';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useLabels } from '@/i18n/labels';
import { ScopePicker } from './ScopePicker';
import { SettingInput } from './SettingInput';
import { jsonEqual, secretIsSet, settingsGroups, shownValue, sourceOf } from './studioModel';
import { useRegistryText } from './useRegistryText';
import { useFormInProgress } from '@/pwa/busy';

/** Props of {@link SettingRow}. */
interface SettingRowProps {
  def: ConfigDefinition;
  item: ConfigAdminItem;
  scope: SettingsScope;
  onSaved: (text: string) => void;
}

/** One setting: input, source badge and the Save / Reset actions. */
function SettingRow({ def, item, scope, onSaved }: SettingRowProps) {
  const t = useLabels();
  const name = useRegistryText();
  const setConfig = useSetConfig();
  const resetConfig = useResetConfig();
  const source = sourceOf(item, scope);
  const current = shownValue(item.effective);
  const [draft, setDraft] = useState<unknown>(def.sensitive ? '' : current);
  const [problem, setProblem] = useState<string | null>(null);
  const label = name(def);

  const dirty = def.sensitive
    ? typeof draft === 'string' && draft.length > 0
    : !jsonEqual(draft, current);
  // A saved secret stays typed in its box: once stored it is no longer unsaved work.
  const [sent, setSent] = useState<unknown>(undefined);
  useFormInProgress(dirty && !jsonEqual(draft, sent));

  const save = () => {
    const parsed = def.schema.safeParse(draft);
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? t('error.VALIDATION_FAILED'));
      return;
    }
    setProblem(null);
    setConfig.mutate(
      { key: def.key, scope, value: parsed.data },
      {
        onSuccess: () => {
          setSent(draft);
          onSaved(t('studio.settings.saved', { name: label }));
        },
      },
    );
  };

  const error = setConfig.error ?? resetConfig.error;
  return (
    <div
      style={{ padding: '14px 0', borderBottom: '1px solid rgba(128,128,128,.2)' }}
      data-testid={`setting-${def.key}`}
    >
      <Flex justify="space-between" align="start" wrap gap={8}>
        <div style={{ flex: '1 1 260px', minWidth: 0 }}>
          <Typography.Text strong>{label}</Typography.Text>{' '}
          {def.sensitive ? (
            <Tag color={secretIsSet(item.effective) ? 'green' : 'default'}>
              {secretIsSet(item.effective)
                ? t('studio.settings.secretSet')
                : t('studio.settings.secretNotSet')}
            </Tag>
          ) : source.kind === 'here' ? (
            <Tag color="blue">{t('studio.settings.setHere')}</Tag>
          ) : source.kind === 'inherited' ? (
            <Tag color="gold">{t('studio.settings.inheritedFrom', { scope: source.label })}</Tag>
          ) : (
            <Tag>{t('studio.settings.default')}</Tag>
          )}
          <Typography.Paragraph type="secondary" style={{ margin: '2px 0 0', fontSize: 13 }}>
            {def.description}
          </Typography.Paragraph>
        </div>
        <div style={{ flex: '1 1 280px', minWidth: 0 }}>
          <SettingInput def={def} value={draft} onChange={setDraft} label={label} />
          <Flex gap={8} wrap style={{ marginTop: 8 }}>
            <Button type="primary" disabled={!dirty} loading={setConfig.isPending} onClick={save}>
              {t('studio.save')}
            </Button>
            {dirty && !def.sensitive && (
              <Button onClick={() => setDraft(current)}>{t('common.cancel')}</Button>
            )}
            {source.kind === 'here' && (
              <Popconfirm
                title={t('studio.settings.resetConfirm')}
                okText={t('studio.settings.reset')}
                cancelText={t('common.cancel')}
                onConfirm={() =>
                  resetConfig.mutate(
                    { key: def.key, scope },
                    { onSuccess: () => onSaved(t('studio.settings.resetDone', { name: label })) },
                  )
                }
              >
                <Button icon={<UndoOutlined />} loading={resetConfig.isPending}>
                  {t('studio.settings.reset')}
                </Button>
              </Popconfirm>
            )}
          </Flex>
          {problem && <Alert style={{ marginTop: 8 }} type="warning" showIcon title={problem} />}
          {error && (
            <Alert style={{ marginTop: 8 }} type="error" showIcon title={t(errorLabelKey(error))} />
          )}
        </div>
      </Flex>
      {item.overrides.length > 0 && !def.sensitive && (
        <Flex gap={4} wrap style={{ marginTop: 6 }} aria-label={t('studio.settings.overrides')}>
          {item.overrides.map((o) => (
            <Tag key={`${o.scopeType}-${o.scopeId}`}>
              {o.scopeLabel}:{' '}
              {'value' in o.shown ? JSON.stringify(o.shown.value) : t('studio.settings.secretSet')}
            </Tag>
          ))}
        </Flex>
      )}
    </div>
  );
}

/** The settings tab. */
export default function SettingsTab() {
  const t = useLabels();
  const [scope, setScope] = useState<SettingsScope>({ scopeType: 'TENANT' });
  const [search, setSearch] = useState('');
  const [messageApi, holder] = message.useMessage();
  const query = useAdminConfig(scope);

  const groups = useMemo(() => settingsGroups(scope.scopeType, search), [scope.scopeType, search]);
  const byKey = useMemo(
    () => new Map((query.data?.items ?? []).map((i) => [i.key, i])),
    [query.data],
  );
  const scopeReady = scope.scopeType === 'TENANT' || !!scope.scopeId;

  return (
    <div>
      {holder}
      <Typography.Paragraph type="secondary">{t('studio.settings.intro')}</Typography.Paragraph>
      <Flex gap={12} wrap align="center" style={{ marginBottom: 16 }}>
        <ScopePicker value={scope} onChange={setScope} />
        <Input
          allowClear
          size="large"
          style={{ maxWidth: 280 }}
          prefix={<SearchOutlined />}
          placeholder={t('studio.settings.search')}
          aria-label={t('studio.settings.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </Flex>
      {query.isError && (
        <ErrorState
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
          style={{ marginBottom: 16 }}
        />
      )}
      {(query.isLoading || !scopeReady) && <Skeleton active paragraph={{ rows: 8 }} />}
      {query.data && scopeReady && groups.length === 0 && (
        <EmptyState title={t('studio.settings.none')} description={t('studio.settings.noneHint')} />
      )}
      {query.data &&
        scopeReady &&
        groups.map((g) => (
          <Card
            key={g.category}
            title={t(`studio.category.${g.category}` as 'studio.category.Visits')}
            style={{ marginBottom: 16 }}
          >
            {g.definitions.map((def) => {
              const item = byKey.get(def.key);
              if (!item) return null;
              return (
                <SettingRow
                  key={`${scope.scopeType}-${scope.scopeId ?? ''}-${def.key}-${JSON.stringify(item.effective)}-${item.source === 'DEFAULT' ? 'd' : `${item.source.scopeType}${item.source.scopeId}`}`}
                  def={def}
                  item={item}
                  scope={scope}
                  onSaved={(text) => void messageApi.success(text)}
                />
              );
            })}
          </Card>
        ))}
    </div>
  );
}
