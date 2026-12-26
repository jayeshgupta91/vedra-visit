/**
 * @file features/studio/LabelsTab.tsx
 * @module web/features/studio
 *
 * Config Studio "Labels & languages" tab (SYSTEM_DESIGN §5.9): rename any text of the app for this
 * organisation, per language (English / Hindi), for example "Visitor" to "Guest". Search by the
 * text or its key; each match shows the built-in text and a box for the override; Save stores it
 * (`PUT /admin/labels`), "Use built-in text" removes it (`DELETE /admin/labels/:locale/:key`).
 * Overrides win over the built-in dictionaries on every screen as soon as the snapshot refreshes
 * (the live stream triggers that). The default language and the offered languages are settings
 * on the Settings tab (Language group). Registry setting names (`config.<key>.label`) can be
 * renamed here too.
 * Governing permission: config.manage (route). Data: `/admin/labels`.
 */
import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Segmented,
  Skeleton,
  Tag,
  Typography,
  message,
} from 'antd';
import { SearchOutlined, UndoOutlined } from '@ant-design/icons';
import { CONFIG_REGISTRY, type LabelOverride } from '@entrygate/shared';
import { useLabelOverrides, useResetLabel, useSetLabel } from '@/api/configStudio';
import { errorLabelKey } from '@/api/errors';
import { ErrorState } from '@/components/ErrorState';
import { en, type LabelKey } from '@/i18n/en';
import { enScreens } from '@/i18n/enScreens';
import { loadLanguage, resolveLabel, type Language } from '@/i18n/labels';
import { useLabels } from '@/i18n/labels';
import { formatDateTime } from '@/lib/format';
import { useFormInProgress } from '@/pwa/busy';

/** At most this many search matches are drawn; refine the search to narrow down. */
const MAX_RESULTS = 40;

const REGISTRY_TEXT: Record<string, string> = Object.fromEntries(
  CONFIG_REGISTRY.map((d) => [d.labelKey, d.label]),
);
/** Every key an admin may rename: both dictionaries and the registry setting names. */
const ALL_KEYS: string[] = [
  ...Object.keys(en),
  ...Object.keys(enScreens),
  ...Object.keys(REGISTRY_TEXT),
];

/** Built-in text of a key in a language (no overrides). */
function builtIn(locale: Language, key: string): string {
  const text = resolveLabel(locale, key as LabelKey);
  return text === key ? (REGISTRY_TEXT[key] ?? key) : text;
}

/** One label: built-in text, override box, Save and "Use built-in text". Remount on change. */
function LabelRow({
  locale,
  labelKey,
  override,
}: {
  locale: Language;
  labelKey: string;
  override?: LabelOverride;
}) {
  const t = useLabels();
  const set = useSetLabel();
  const reset = useResetLabel();
  const [text, setText] = useState(override?.text ?? '');
  useFormInProgress(text.trim() !== (override?.text ?? ''));
  const [messageApi, holder] = message.useMessage();
  const error = set.error ?? reset.error;
  return (
    <div style={{ padding: '12px 0', borderBottom: '1px solid rgba(128,128,128,.2)' }}>
      {holder}
      <Flex gap={8} wrap align="center" style={{ marginBottom: 4 }}>
        <code style={{ overflowWrap: 'anywhere' }}>{labelKey}</code>
        {override && <Tag color="blue">{t('studio.labels.overridden')}</Tag>}
      </Flex>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 6 }}>
        {t('studio.labels.builtIn')}: {builtIn(locale, labelKey)}
      </Typography.Paragraph>
      <Flex gap={8} wrap>
        <Input.TextArea
          style={{ flex: '1 1 280px' }}
          autoSize={{ minRows: 1, maxRows: 4 }}
          maxLength={500}
          value={text}
          placeholder={t('studio.labels.placeholder')}
          aria-label={`${t('studio.labels.override')}: ${labelKey}`}
          onChange={(e) => setText(e.target.value)}
        />
        <Button
          type="primary"
          disabled={!text.trim() || text.trim() === override?.text}
          loading={set.isPending}
          onClick={() =>
            set.mutate(
              { locale, key: labelKey, text: text.trim() },
              {
                onSuccess: () =>
                  void messageApi.success(t('studio.settings.saved', { name: labelKey })),
              },
            )
          }
        >
          {t('studio.save')}
        </Button>
        {override && (
          <Button
            icon={<UndoOutlined />}
            loading={reset.isPending}
            onClick={() =>
              reset.mutate({ locale, key: labelKey }, { onSuccess: () => setText('') })
            }
          >
            {t('studio.labels.reset')}
          </Button>
        )}
      </Flex>
      {override && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {formatDateTime(override.updatedAt)}
          {override.updatedByName ? ` - ${override.updatedByName}` : ''}
        </Typography.Text>
      )}
      {error && (
        <Alert style={{ marginTop: 6 }} type="error" showIcon title={t(errorLabelKey(error))} />
      )}
    </div>
  );
}

/** The labels tab. */
export default function LabelsTab() {
  const t = useLabels();
  const [locale, setLocale] = useState<Language>('en');
  const [search, setSearch] = useState('');
  const query = useLabelOverrides();
  const overrides = useMemo(
    () => (query.data ?? []).filter((o) => o.locale === locale),
    [query.data, locale],
  );
  const byKey = useMemo(() => new Map(overrides.map((o) => [o.key, o])), [overrides]);

  const needle = search.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!needle) return [];
    return ALL_KEYS.filter(
      (k) => k.toLowerCase().includes(needle) || builtIn(locale, k).toLowerCase().includes(needle),
    ).slice(0, MAX_RESULTS);
    // `locale` changes which text is searched; Hindi texts arrive asynchronously (see onChange).
  }, [needle, locale]);

  const shown = needle ? matches : overrides.map((o) => o.key);

  return (
    <div>
      <Typography.Paragraph type="secondary">{t('studio.labels.intro')}</Typography.Paragraph>
      <Flex gap={12} wrap style={{ marginBottom: 16 }}>
        <Segmented
          size="large"
          value={locale}
          aria-label={t('studio.labels.language')}
          options={[
            { value: 'en', label: 'English' },
            { value: 'hi', label: 'हिन्दी' },
          ]}
          onChange={(v) => {
            const next = v as Language;
            // Make sure the built-in Hindi texts are there before they are searched and shown.
            void loadLanguage(next).then(
              () => setLocale(next),
              () => setLocale(next),
            );
          }}
        />
        <Input
          allowClear
          size="large"
          style={{ maxWidth: 360 }}
          prefix={<SearchOutlined />}
          placeholder={t('studio.labels.search')}
          aria-label={t('studio.labels.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </Flex>
      {query.isError && (
        <ErrorState
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      {query.isLoading && <Skeleton active paragraph={{ rows: 5 }} />}
      {query.data && (
        <Card
          title={
            needle
              ? t('studio.labels.results', { count: matches.length })
              : t('studio.labels.current', { count: overrides.length })
          }
        >
          {shown.length === 0 ? (
            <Empty description={needle ? t('studio.labels.noMatch') : t('studio.labels.none')} />
          ) : (
            shown.map((key) => {
              const ov = byKey.get(key);
              return (
                <LabelRow
                  key={`${locale}-${key}-${ov?.text ?? ''}`}
                  locale={locale}
                  labelKey={key}
                  {...(ov ? { override: ov } : {})}
                />
              );
            })
          )}
          {needle && matches.length === MAX_RESULTS && (
            <Typography.Text type="secondary">{t('studio.labels.refine')}</Typography.Text>
          )}
        </Card>
      )}
    </div>
  );
}
