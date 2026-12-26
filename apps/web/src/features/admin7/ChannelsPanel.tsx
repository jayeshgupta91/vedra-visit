/**
 * @file features/admin7/ChannelsPanel.tsx
 * @module web/features/admin7
 *
 * "Channels" part of the Notifications tab (SYSTEM_DESIGN §6.1): one card per delivery channel
 * showing whether the server can deliver on it (`available`: PUSH needs VAPID keys on the server;
 * EMAIL / SMS / WHATSAPP / VOICE have no provider yet and are clearly marked "not available yet"),
 * whether it is switched on, and whether provider credentials are stored (`hasSecrets`; the
 * secrets themselves are never returned). "Edit" opens a drawer for the on / off switch, plain
 * settings (key / value) and WRITE-ONLY credentials: typing new ones replaces the stored set,
 * "Remove stored credentials" clears it; both ask first. An unavailable channel cannot be switched
 * on. Governing permission: config.manage. Data: `GET /admin/channels`, `PUT /admin/channels/:channel`.
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Col,
  Drawer,
  Flex,
  Input,
  InputNumber,
  Modal,
  Row,
  Skeleton,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { ChannelConfig } from '@entrygate/shared';
import { useChannels, useUpdateChannel } from '@/api/admin7';
import { errorLabelKey } from '@/api/errors';
import { ErrorState } from '@/components/ErrorState';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { useDrawerWidth } from '@/lib/useMediaQuery';
import { useFormInProgress } from '@/pwa/busy';

/** A plain setting value. */
type SettingValue = string | number | boolean;

/** One editable key / value row. `uid` is a local React key. */
interface Row {
  uid: string;
  key: string;
  value: SettingValue;
}

let rowCounter = 0;
const newRow = (key = '', value: SettingValue = ''): Row => ({
  uid: `row-${++rowCounter}`,
  key,
  value,
});

/** Narrows a stored setting to something the editor can show. */
function asSetting(v: unknown): SettingValue {
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
    ? v
    : typeof v === 'string'
      ? v
      : '';
}

/** Props of {@link ChannelEditor}. */
interface ChannelEditorProps {
  channel: ChannelConfig;
  onClose: () => void;
  onSaved: () => void;
}

/** Editor of one channel (mounted per open). */
function ChannelEditor({ channel, onClose, onSaved }: ChannelEditorProps) {
  const t = useLabels();
  const update = useUpdateChannel();
  const [enabled, setEnabled] = useState(channel.isEnabled);
  const [rows, setRows] = useState<Row[]>(() =>
    Object.entries(channel.settings).map(([k, v]) => newRow(k, asSetting(v))),
  );
  const [secretRows, setSecretRows] = useState<Row[]>([]);
  const [removeSecrets, setRemoveSecrets] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const cleanSecrets = secretRows.filter((r) => r.key.trim() !== '' && String(r.value) !== '');
  const secretsChange = removeSecrets || cleanSecrets.length > 0;
  const settings: Record<string, SettingValue> = Object.fromEntries(
    rows.filter((r) => r.key.trim() !== '').map((r) => [r.key.trim(), r.value]),
  );

  useFormInProgress(
    enabled !== channel.isEnabled ||
      secretsChange ||
      JSON.stringify(settings) !==
        JSON.stringify(
          Object.fromEntries(Object.entries(channel.settings).map(([k, v]) => [k, asSetting(v)])),
        ),
  );

  const submit = () => {
    setError(null);
    update.mutate(
      {
        channel: channel.channel,
        body: {
          isEnabled: enabled,
          settings,
          // Omitted keeps the stored credentials; null removes them; an object replaces them.
          ...(removeSecrets
            ? { secrets: null }
            : cleanSecrets.length > 0
              ? {
                  secrets: Object.fromEntries(
                    cleanSecrets.map((r) => [r.key.trim(), String(r.value)]),
                  ),
                }
              : {}),
        },
      },
      {
        onSuccess: () => {
          setConfirming(false);
          onSaved();
          onClose();
        },
        onError: (e) => {
          setConfirming(false);
          setError(e);
        },
      },
    );
  };

  return (
    <Flex vertical gap={20}>
      {!channel.available && (
        <Alert
          type="warning"
          showIcon
          title={t('a7.channels.unavailable')}
          description={t('a7.channels.unavailableHelp')}
        />
      )}
      {error !== null && <Alert type="error" showIcon title={t(errorLabelKey(error))} />}
      <Flex gap={8} align="center">
        <Switch
          checked={enabled}
          disabled={!channel.available}
          aria-label={t('a7.channels.enabled')}
          onChange={setEnabled}
        />
        <span>{t('a7.channels.enabled')}</span>
      </Flex>

      <div>
        <Typography.Text strong>{t('a7.channels.settings')}</Typography.Text>
        <Flex vertical gap={8} style={{ marginTop: 6 }}>
          {rows.length === 0 && (
            <Typography.Text type="secondary">{t('a7.channels.noSettings')}</Typography.Text>
          )}
          {rows.map((r) => (
            <Flex key={r.uid} gap={8} wrap align="center">
              <Input
                size="large"
                style={{ flex: '1 1 150px' }}
                aria-label={t('a7.channels.key')}
                placeholder={t('a7.channels.key')}
                value={r.key}
                onChange={(e) =>
                  setRows(rows.map((x) => (x.uid === r.uid ? { ...x, key: e.target.value } : x)))
                }
              />
              {typeof r.value === 'boolean' ? (
                <Switch
                  checked={r.value}
                  aria-label={r.key}
                  onChange={(value) =>
                    setRows(rows.map((x) => (x.uid === r.uid ? { ...x, value } : x)))
                  }
                />
              ) : typeof r.value === 'number' ? (
                <InputNumber
                  size="large"
                  style={{ flex: '1 1 150px' }}
                  aria-label={r.key || t('a7.channels.value')}
                  value={r.value}
                  onChange={(v) =>
                    setRows(rows.map((x) => (x.uid === r.uid ? { ...x, value: v ?? 0 } : x)))
                  }
                />
              ) : (
                <Input
                  size="large"
                  style={{ flex: '1 1 150px' }}
                  aria-label={t('a7.channels.value')}
                  placeholder={t('a7.channels.value')}
                  maxLength={500}
                  value={r.value}
                  onChange={(e) =>
                    setRows(
                      rows.map((x) => (x.uid === r.uid ? { ...x, value: e.target.value } : x)),
                    )
                  }
                />
              )}
              <Button
                icon={<DeleteOutlined />}
                aria-label={t('a7.channels.removeRow')}
                onClick={() => setRows(rows.filter((x) => x.uid !== r.uid))}
              />
            </Flex>
          ))}
          <Button
            icon={<PlusOutlined />}
            style={{ alignSelf: 'flex-start' }}
            onClick={() => setRows([...rows, newRow()])}
          >
            {t('a7.channels.addSetting')}
          </Button>
        </Flex>
      </div>

      <div>
        <Typography.Text strong>{t('a7.channels.secrets')}</Typography.Text>
        <Typography.Paragraph type="secondary" style={{ margin: '2px 0 8px' }}>
          {channel.hasSecrets ? t('a7.channels.secretsStored') : t('a7.channels.secretsNone')}{' '}
          {t('a7.channels.secretsHelp')}
        </Typography.Paragraph>
        <Flex vertical gap={8}>
          {secretRows.map((r) => (
            <Flex key={r.uid} gap={8} wrap align="center">
              <Input
                size="large"
                style={{ flex: '1 1 150px' }}
                aria-label={t('a7.channels.key')}
                placeholder={t('a7.channels.key')}
                autoComplete="off"
                value={r.key}
                disabled={removeSecrets}
                onChange={(e) =>
                  setSecretRows(
                    secretRows.map((x) => (x.uid === r.uid ? { ...x, key: e.target.value } : x)),
                  )
                }
              />
              <Input.Password
                size="large"
                style={{ flex: '1 1 150px' }}
                aria-label={t('a7.channels.secretValue')}
                placeholder={t('a7.channels.secretValue')}
                autoComplete="new-password"
                value={String(r.value)}
                disabled={removeSecrets}
                onChange={(e) =>
                  setSecretRows(
                    secretRows.map((x) => (x.uid === r.uid ? { ...x, value: e.target.value } : x)),
                  )
                }
              />
              <Button
                icon={<DeleteOutlined />}
                aria-label={t('a7.channels.removeRow')}
                onClick={() => setSecretRows(secretRows.filter((x) => x.uid !== r.uid))}
              />
            </Flex>
          ))}
          <Flex gap={8} wrap>
            <Button
              icon={<PlusOutlined />}
              disabled={removeSecrets}
              onClick={() => setSecretRows([...secretRows, newRow()])}
            >
              {t('a7.channels.addSecret')}
            </Button>
            {channel.hasSecrets && (
              <Button
                danger={!removeSecrets}
                onClick={() => {
                  setRemoveSecrets(!removeSecrets);
                  setSecretRows([]);
                }}
              >
                {removeSecrets ? t('a7.channels.keepSecrets') : t('a7.channels.removeSecrets')}
              </Button>
            )}
          </Flex>
        </Flex>
      </div>

      <Flex
        gap={8}
        wrap
        justify="flex-end"
        style={{ position: 'sticky', bottom: 0, paddingBlock: 8 }}
      >
        <Button size="large" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          type="primary"
          size="large"
          loading={update.isPending}
          onClick={() => (secretsChange ? setConfirming(true) : submit())}
        >
          {t('studio.save')}
        </Button>
      </Flex>
      <Modal
        open={confirming}
        title={t('a7.channels.confirmTitle')}
        okText={t('a7.confirm')}
        cancelText={t('common.cancel')}
        okButtonProps={{ danger: removeSecrets }}
        confirmLoading={update.isPending}
        onOk={submit}
        onCancel={() => setConfirming(false)}
      >
        {removeSecrets ? t('a7.channels.confirmRemove') : t('a7.channels.confirmReplace')}
      </Modal>
    </Flex>
  );
}

/** The channels panel. */
export function ChannelsPanel() {
  const t = useLabels();
  const width = useDrawerWidth(560);
  const query = useChannels();
  const [editing, setEditing] = useState<ChannelConfig | null>(null);
  const [messageApi, holder] = message.useMessage();

  if (query.isLoading) return <Skeleton active paragraph={{ rows: 6 }} />;
  if (query.isError && !query.data) {
    return (
      <ErrorState
        error={query.error}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return (
    <div>
      {holder}
      <Typography.Paragraph type="secondary">{t('a7.channels.intro')}</Typography.Paragraph>
      <Row gutter={[16, 16]}>
        {(query.data ?? []).map((c) => (
          <Col key={c.channel} xs={24} md={12} xl={8}>
            <Card
              size="small"
              title={t(`a7.channel.${c.channel}` as LabelKey)}
              style={c.available ? undefined : { opacity: 0.8 }}
              extra={
                c.available ? (
                  <Tag color={c.isEnabled ? 'green' : 'default'}>
                    {c.isEnabled ? t('a7.channels.on') : t('a7.channels.off')}
                  </Tag>
                ) : (
                  <Tag color="orange">{t('a7.channels.unavailable')}</Tag>
                )
              }
            >
              <Flex vertical gap={8}>
                <Typography.Text type="secondary">
                  {t(`a7.channel.${c.channel}.help` as LabelKey)}
                </Typography.Text>
                <Flex gap={6} wrap>
                  <Tag>
                    {c.hasSecrets
                      ? t('a7.channels.secretsStoredTag')
                      : t('a7.channels.secretsNoneTag')}
                  </Tag>
                  {Object.keys(c.settings).length > 0 && (
                    <Tag>
                      {t('a7.channels.settingCount', { n: Object.keys(c.settings).length })}
                    </Tag>
                  )}
                </Flex>
                <Button style={{ alignSelf: 'flex-start' }} onClick={() => setEditing(c)}>
                  {t('a7.edit')}
                </Button>
              </Flex>
            </Card>
          </Col>
        ))}
      </Row>
      <Drawer
        open={editing !== null}
        onClose={() => setEditing(null)}
        size={width}
        destroyOnHidden
        title={
          editing
            ? t('a7.channels.editTitle', { name: t(`a7.channel.${editing.channel}` as LabelKey) })
            : ''
        }
      >
        {editing && (
          <ChannelEditor
            channel={editing}
            onClose={() => setEditing(null)}
            onSaved={() => void messageApi.success(t('a7.channels.saved'))}
          />
        )}
      </Drawer>
    </div>
  );
}
