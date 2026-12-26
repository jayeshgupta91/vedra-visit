/**
 * @file features/admin/VisitorTypeSettings.tsx
 * @module web/features/admin
 *
 * Settings form of one visitor type (`VisitorTypeUpsertSchema`): code, name, colour, whether
 * approval and a photo are required, maximum stay (on/off + minutes), active flag and sort order. Validated with the
 * shared schema before saving (`POST` for a new type, `PUT /admin/visitor-types/:id`); every save
 * is audited as CONFIG by the server. Governing permission: config.manage (route).
 * Props: `type` (undefined = new type), `onSaved`.
 */
import { useState } from 'react';
import { Alert, Button, ColorPicker, Flex, Input, InputNumber, Switch, Typography } from 'antd';
import {
  VisitorTypeUpsertSchema,
  type VisitorType,
  type VisitorTypeUpsert,
} from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useSaveVisitorType } from '@/api/visits';
import { useLabels } from '@/i18n/labels';
import { useUnsavedChanges } from '@/pwa/busy';

/** Props of {@link VisitorTypeSettings}. */
export interface VisitorTypeSettingsProps {
  type?: VisitorType;
  onSaved: (saved: VisitorType) => void;
}

const DEFAULTS: VisitorTypeUpsert = {
  code: '',
  name: '',
  color: '#1677ff',
  requiresApproval: false,
  photoRequired: true,
  maxDurationMinutes: 240,
  maxStayEnabled: true,
  isActive: true,
  sortOrder: 10,
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Flex align="center" justify="space-between" gap={12} style={{ padding: '8px 0' }}>
      <span style={{ fontWeight: 600 }}>{label}</span>
      {children}
    </Flex>
  );
}

/** Visitor type settings form. */
export function VisitorTypeSettings({ type, onSaved }: VisitorTypeSettingsProps) {
  const t = useLabels();
  const save = useSaveVisitorType();
  const [value, setValue] = useState<VisitorTypeUpsert>(
    type
      ? {
          code: type.code,
          name: type.name,
          color: type.color,
          requiresApproval: type.requiresApproval,
          photoRequired: type.photoRequired,
          maxDurationMinutes: type.maxDurationMinutes,
          maxStayEnabled: type.maxStayEnabled,
          isActive: type.isActive,
          sortOrder: type.sortOrder,
        }
      : DEFAULTS,
  );
  const [saved, setSaved] = useState(false);
  // What the form holds when nothing is unsaved.
  const [baseline, setBaseline] = useState(value);
  useUnsavedChanges(value, baseline);
  const parsed = VisitorTypeUpsertSchema.safeParse(value);
  const set = (changes: Partial<VisitorTypeUpsert>) => {
    setSaved(false);
    setValue((v) => ({ ...v, ...changes }));
  };

  return (
    <Flex vertical style={{ maxWidth: 560 }}>
      <Row label={t('vt.code')}>
        <Input
          style={{ width: 220 }}
          value={value.code}
          disabled={!!type}
          aria-label={t('vt.code')}
          onChange={(e) => set({ code: e.target.value.toUpperCase() })}
        />
      </Row>
      <Row label={t('vt.name')}>
        <Input
          style={{ width: 220 }}
          value={value.name}
          aria-label={t('vt.name')}
          onChange={(e) => set({ name: e.target.value })}
        />
      </Row>
      <Row label={t('vt.color')}>
        <ColorPicker
          value={value.color}
          disabledAlpha
          showText
          onChange={(c) => set({ color: c.toHexString().slice(0, 7) })}
        />
      </Row>
      <Row label={t('vt.requiresApproval')}>
        <Switch
          checked={value.requiresApproval}
          aria-label={t('vt.requiresApproval')}
          onChange={(v) => set({ requiresApproval: v })}
        />
      </Row>
      <Row label={t('vt.photoRequired')}>
        <Switch
          checked={value.photoRequired}
          aria-label={t('vt.photoRequired')}
          onChange={(v) => set({ photoRequired: v })}
        />
      </Row>
      <Row label={t('vt.maxStay')}>
        <Switch
          checked={value.maxStayEnabled}
          aria-label={t('vt.maxStay')}
          onChange={(v) => set({ maxStayEnabled: v })}
        />
      </Row>
      {value.maxStayEnabled ? (
        <Row label={t('vt.maxDuration')}>
          <InputNumber
            min={15}
            max={1440}
            step={15}
            value={value.maxDurationMinutes}
            aria-label={t('vt.maxDuration')}
            onChange={(v) => set({ maxDurationMinutes: v ?? 15 })}
          />
        </Row>
      ) : (
        <Typography.Text type="secondary">{t('vt.maxStayOff')}</Typography.Text>
      )}
      <Row label={t('vt.sortOrder')}>
        <InputNumber
          min={0}
          max={999}
          value={value.sortOrder}
          aria-label={t('vt.sortOrder')}
          onChange={(v) => set({ sortOrder: v ?? 0 })}
        />
      </Row>
      <Row label={t('vt.active')}>
        <Switch
          checked={value.isActive}
          aria-label={t('vt.active')}
          onChange={(v) => set({ isActive: v })}
        />
      </Row>
      {!parsed.success && (
        <Typography.Text type="danger">{parsed.error.issues[0]?.message}</Typography.Text>
      )}
      {save.isError && (
        <Alert
          type="error"
          showIcon
          title={t(errorLabelKey(save.error))}
          style={{ marginTop: 8 }}
        />
      )}
      {saved && <Alert type="success" showIcon title={t('vt.saved')} style={{ marginTop: 8 }} />}
      <Button
        type="primary"
        size="large"
        style={{ marginTop: 12, alignSelf: 'flex-start' }}
        loading={save.isPending}
        disabled={!parsed.success}
        onClick={() =>
          parsed.success &&
          save.mutate(
            { id: type?.id, body: parsed.data },
            {
              onSuccess: (s) => {
                setSaved(true);
                setBaseline(value);
                onSaved(s);
              },
            },
          )
        }
      >
        {t('vt.save')}
      </Button>
    </Flex>
  );
}
