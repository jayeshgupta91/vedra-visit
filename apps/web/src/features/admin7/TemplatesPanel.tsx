/**
 * @file features/admin7/TemplatesPanel.tsx
 * @module web/features/admin7
 *
 * "Message texts" part of the Notifications tab (SYSTEM_DESIGN §5.8, §6.2): the title and body of
 * the message for one event, channel and language. The admin picks the three, edits the text,
 * sees a live preview with invented sample values and can insert only the allowed placeholders
 * (`{{visitorType}} {{gate}} {{site}} {{badgeNo}} {{decision}} {{minutes}}`; none is personal
 * data, and the server refuses others). "Use built-in text" deletes the override after a
 * confirmation. A list of the texts already set lets the admin jump to one.
 * Governing permission: config.manage. Data: `GET|PUT /admin/notification-templates`,
 * `DELETE /admin/notification-templates/:id`.
 */
import { useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Flex,
  Input,
  Popconfirm,
  Select,
  Tag,
  Typography,
  message,
} from 'antd';
import type { InputRef } from 'antd';
import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENTS,
  type NotificationChannel,
  type NotificationEvent,
  type NotificationTemplate,
} from '@entrygate/shared';
import {
  useChannels,
  useDeleteTemplate,
  useNotificationTemplates,
  useUpsertTemplate,
} from '@/api/admin7';
import { errorLabelKey } from '@/api/errors';
import { useConfig } from '@/config/appConfig';
import { ResponsiveList } from '@/components/ResponsiveList';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { formatDateTime } from '@/lib/format';
import { PLACEHOLDER_TOKENS, badPlaceholders, previewTemplate } from './notifyModel';
import { useFormInProgress } from '@/pwa/busy';

/** Display names of languages (their own script, so they are recognisable in any UI language). */
const LOCALE_NAMES: Record<string, string> = { en: 'English', hi: 'हिन्दी' };

/** Props of the editor of one text. */
interface TemplateEditorProps {
  event: NotificationEvent;
  channel: NotificationChannel;
  locale: string;
  existing: NotificationTemplate | undefined;
  available: boolean;
  onDone: () => void;
}

/** Title + body editor with preview for one event / channel / locale. */
function TemplateEditor({
  event,
  channel,
  locale,
  existing,
  available,
  onDone,
}: TemplateEditorProps) {
  const t = useLabels();
  const upsert = useUpsertTemplate();
  const remove = useDeleteTemplate();
  const [title, setTitle] = useState(existing?.title ?? '');
  const [body, setBody] = useState(existing?.body ?? '');
  const [error, setError] = useState<unknown>(null);
  const [messageApi, holder] = message.useMessage();
  const titleRef = useRef<InputRef>(null);
  const bodyRef = useRef<InputRef>(null);
  // Chips insert into whichever field was focused last (body by default).
  const [target, setTarget] = useState<'title' | 'body'>('body');

  const bad = [...new Set([...badPlaceholders(title), ...badPlaceholders(body)])];
  const empty = title.trim() === '' || body.trim() === '';
  const unchanged =
    existing !== undefined && existing.title === title.trim() && existing.body === body.trim();

  useFormInProgress(title !== (existing?.title ?? '') || body !== (existing?.body ?? ''));

  const insert = (token: string) => {
    if (target === 'title') setTitle((v) => `${v}${token}`);
    else setBody((v) => `${v}${token}`);
    (target === 'title' ? titleRef : bodyRef).current?.focus();
  };

  const save = () => {
    setError(null);
    upsert.mutate(
      { event, channel, locale, title: title.trim(), body: body.trim(), isActive: true },
      {
        onSuccess: () => {
          void messageApi.success(t('a7.tpl.saved'));
          onDone();
        },
        onError: setError,
      },
    );
  };

  const reset = () => {
    if (!existing) return;
    setError(null);
    remove.mutate(existing.id, {
      onSuccess: () => {
        void messageApi.success(t('a7.tpl.resetDone'));
        setTitle('');
        setBody('');
        onDone();
      },
      onError: setError,
    });
  };

  return (
    <Flex vertical gap={12}>
      {holder}
      {!available && <Alert type="warning" showIcon title={t('a7.tpl.channelUnavailable')} />}
      {!existing && <Alert type="info" showIcon title={t('a7.tpl.builtIn')} />}
      {error !== null && <Alert type="error" showIcon title={t(errorLabelKey(error))} />}
      <label>
        <Typography.Text strong>{t('a7.tpl.title')}</Typography.Text>
        <Input
          ref={titleRef}
          size="large"
          maxLength={120}
          value={title}
          onFocus={() => setTarget('title')}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label>
        <Typography.Text strong>{t('a7.tpl.body')}</Typography.Text>
        <Input.TextArea
          ref={bodyRef}
          rows={4}
          maxLength={2000}
          showCount
          value={body}
          onFocus={() => setTarget('body')}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      <div>
        <Typography.Text type="secondary">{t('a7.tpl.placeholders')}</Typography.Text>
        <Flex gap={6} wrap style={{ marginTop: 6 }}>
          {PLACEHOLDER_TOKENS.map((p) => (
            <Button key={p} size="small" onClick={() => insert(p)}>
              {p}
            </Button>
          ))}
        </Flex>
      </div>
      {bad.length > 0 && (
        <Alert
          type="error"
          showIcon
          title={t('a7.tpl.badPlaceholders', { names: bad.join(', ') })}
        />
      )}
      <Card size="small" title={t('a7.tpl.preview')} aria-live="polite">
        <strong>{previewTemplate(title) || '…'}</strong>
        <div>{previewTemplate(body) || '…'}</div>
        <Typography.Text type="secondary">{t('a7.tpl.previewNote')}</Typography.Text>
      </Card>
      <Flex gap={8} wrap justify="flex-end">
        {existing && (
          <Popconfirm
            title={t('a7.tpl.resetConfirm')}
            okText={t('a7.confirm')}
            cancelText={t('common.cancel')}
            onConfirm={reset}
          >
            <Button size="large" danger loading={remove.isPending}>
              {t('a7.tpl.reset')}
            </Button>
          </Popconfirm>
        )}
        <Button
          type="primary"
          size="large"
          loading={upsert.isPending}
          disabled={empty || bad.length > 0 || unchanged}
          onClick={save}
        >
          {t('studio.save')}
        </Button>
      </Flex>
    </Flex>
  );
}

/** The message texts panel. */
export function TemplatesPanel() {
  const t = useLabels();
  const config = useConfig();
  const templates = useNotificationTemplates();
  const channels = useChannels();
  const [event, setEvent] = useState<NotificationEvent>('APPROVAL_REQUESTED');
  const [channel, setChannel] = useState<NotificationChannel>('PUSH');
  const [locale, setLocale] = useState<string>(config.enabledLocales[0] ?? 'en');
  const existing = templates.data?.find(
    (x) => x.event === event && x.channel === channel && x.locale === locale,
  );
  const available = channels.data?.find((c) => c.channel === channel)?.available ?? true;

  return (
    <div>
      <Typography.Paragraph type="secondary">{t('a7.tpl.intro')}</Typography.Paragraph>
      <Alert type="info" showIcon style={{ marginBottom: 16 }} title={t('a7.tpl.privacy')} />
      <Flex gap={12} wrap style={{ marginBottom: 16 }}>
        <Select
          size="large"
          style={{ flex: '1 1 220px' }}
          aria-label={t('a7.rule.event')}
          value={event}
          onChange={setEvent}
          options={NOTIFICATION_EVENTS.map((e) => ({
            value: e,
            label: t(`a7.event.${e}` as LabelKey),
          }))}
        />
        <Select
          size="large"
          style={{ flex: '1 1 200px' }}
          aria-label={t('a7.tpl.channel')}
          value={channel}
          onChange={setChannel}
          options={NOTIFICATION_CHANNELS.map((c) => ({
            value: c,
            label: t(`a7.channel.${c}` as LabelKey),
          }))}
        />
        <Select
          size="large"
          style={{ flex: '1 1 160px' }}
          aria-label={t('a7.tpl.language')}
          value={locale}
          onChange={setLocale}
          options={config.enabledLocales.map((l) => ({ value: l, label: LOCALE_NAMES[l] ?? l }))}
        />
      </Flex>
      <TemplateEditor
        key={`${event}|${channel}|${locale}|${existing?.id ?? 'none'}|${existing?.version ?? 0}`}
        event={event}
        channel={channel}
        locale={locale}
        existing={existing}
        available={available}
        onDone={() => void templates.refetch()}
      />
      <Typography.Title level={5} style={{ marginTop: 28 }}>
        {t('a7.tpl.setTitle')}
      </Typography.Title>
      <ResponsiveList<NotificationTemplate>
        rows={templates.isLoading ? undefined : (templates.data ?? [])}
        loading={templates.isLoading}
        error={templates.isError ? templates.error : undefined}
        onRetry={() => void templates.refetch()}
        emptyText={t('a7.tpl.empty')}
        emptyHint={t('a7.tpl.emptyHint')}
        scrollX={760}
        columns={[
          { title: t('a7.rule.event'), render: (_, r) => t(`a7.event.${r.event}` as LabelKey) },
          {
            title: t('a7.tpl.channel'),
            render: (_, r) => t(`a7.channel.${r.channel}` as LabelKey),
          },
          {
            title: t('a7.tpl.language'),
            width: 110,
            render: (_, r) => LOCALE_NAMES[r.locale] ?? r.locale,
          },
          { title: t('a7.tpl.title'), render: (_, r) => r.title },
          { title: t('a7.col.updated'), width: 170, render: (_, r) => formatDateTime(r.updatedAt) },
          {
            title: '',
            width: 100,
            render: (_, r) => (
              <Button
                onClick={() => {
                  setEvent(r.event);
                  setChannel(r.channel);
                  setLocale(r.locale);
                }}
              >
                {t('a7.edit')}
              </Button>
            ),
          },
        ]}
        renderCard={(r) => (
          <Flex vertical gap={4}>
            <strong>{r.title}</strong>
            <Flex gap={6} wrap>
              <Tag>{t(`a7.event.${r.event}` as LabelKey)}</Tag>
              <Tag>{t(`a7.channel.${r.channel}` as LabelKey)}</Tag>
              <Tag>{LOCALE_NAMES[r.locale] ?? r.locale}</Tag>
            </Flex>
            <Button
              style={{ alignSelf: 'flex-start' }}
              onClick={() => {
                setEvent(r.event);
                setChannel(r.channel);
                setLocale(r.locale);
              }}
            >
              {t('a7.edit')}
            </Button>
          </Flex>
        )}
      />
    </div>
  );
}
