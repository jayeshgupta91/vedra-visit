/**
 * @file features/security/EditVisitDrawer.tsx
 * @module web/features/security
 *
 * The "Edit visit" drawer (ADR-026, `PATCH /visits/:id`), opened from the visit detail drawer of
 * Inside now and Today's log for visits that are PENDING_APPROVAL or CHECKED_IN:
 *   - Purpose and the visit's own custom fields (`DynamicForm` with the form version the visit was
 *     captured with; ID-number fields are shown as fixed because they are stored masked);
 *   - "Extend stay" (CHECKED_IN only): a new expected-out time with quick buttons +30 min / +1 h /
 *     +2 h that count from the later of the current expected time and now, so an overstayer turns
 *     back to normal;
 *   - a mandatory reason (it goes into the audit trail).
 * Only the changed fields are sent (`buildEditPayload`). `INVALID_EXPECTED_OUT` appears under the
 * time field; `INVALID_STATE` (someone else changed the visit) in a banner. After saving, the
 * mutation refreshes the visit, inside-now, log and dashboard queries.
 * Props: `visit`, `open`, `onClose`, `onSaved`. Governing permission: visit.edit (the caller).
 */
import { useState } from 'react';
import { Alert, Button, Drawer, Flex, Form, Input, Typography } from 'antd';
import { ClockCircleOutlined } from '@ant-design/icons';
import type { VisitDetail } from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { useEditVisit } from '@/api/security';
import { DynamicForm } from '@/components/DynamicForm';
import { TimeField } from '@/components/TimeField';
import { Field } from '@/features/admin/users/fields';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';
import { formatDateTime } from '@/lib/format';
import {
  EXTEND_MINUTES,
  buildEditPayload,
  canExtendStay,
  editableDefinition,
  extendedLocal,
  initialEditValues,
  type EditVisitErrors,
  type EditVisitValues,
} from './editVisitModel';
import { useUnsavedChanges } from '@/pwa/busy';

/** Props of {@link EditVisitDrawer}. */
export interface EditVisitDrawerProps {
  /** The visit to edit (as loaded by the detail drawer). */
  visit: VisitDetail;
  open: boolean;
  onClose: () => void;
  /** After a successful save. */
  onSaved: (visit: VisitDetail) => void;
}

/** Edit-visit drawer. */
export function EditVisitDrawer({ visit, open, onClose, onSaved }: EditVisitDrawerProps) {
  const t = useLabels();
  return (
    <Drawer
      open={open}
      onClose={onClose}
      destroyOnHidden
      size={520}
      title={t('editVisit.title', { name: visit.visitor.fullName })}
    >
      <EditVisitForm visit={visit} onClose={onClose} onSaved={onSaved} />
    </Drawer>
  );
}

function EditVisitForm({ visit, onClose, onSaved }: Omit<EditVisitDrawerProps, 'open'>) {
  const t = useLabels();
  const edit = useEditVisit();
  const [values, setValues] = useState<EditVisitValues>(() => initialEditValues(visit));
  useUnsavedChanges(values);
  const [errors, setErrors] = useState<EditVisitErrors>({});
  const [banner, setBanner] = useState<LabelKey | undefined>();
  const definition = editableDefinition(visit.formDefinition);
  const hasFixedFields = definition.fields.length < visit.formDefinition.fields.length;
  const extendable = canExtendStay(visit.status);
  const [outDate = '', outTime = ''] = values.expectedOutLocal.split('T');

  const set = <K extends keyof EditVisitValues>(key: K, value: EditVisitValues[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    setBanner(undefined);
    setErrors((e) => {
      const { form: _form, ...rest } = e;
      if (key === 'expectedOutLocal') delete rest.expectedOut;
      else if (key === 'purpose') delete rest.purpose;
      else if (key === 'reason') delete rest.reason;
      else if (key === 'customData') delete rest.customData;
      return rest;
    });
  };

  const submit = async () => {
    setBanner(undefined);
    const payload = buildEditPayload(visit, values);
    if (!payload.ok) return setErrors(payload.errors);
    try {
      onSaved(await edit.mutateAsync({ id: visit.id, body: payload.data }));
      onClose();
    } catch (e) {
      if (e instanceof ApiRequestError && e.code === 'INVALID_EXPECTED_OUT')
        setErrors({ expectedOut: 'error.INVALID_EXPECTED_OUT' });
      else setBanner(errorLabelKey(e));
    }
  };

  return (
    <Form layout="vertical" onFinish={() => void submit()} noValidate>
      {banner && <Alert type="error" showIcon title={t(banner)} style={{ marginBottom: 16 }} />}
      {errors.form && (
        <Alert type="warning" showIcon title={t(errors.form)} style={{ marginBottom: 16 }} />
      )}

      <Field id="ev-purpose" label={t('detail.purpose')} error={errors.purpose} required>
        <Input
          id="ev-purpose"
          size="large"
          maxLength={200}
          autoComplete="off"
          value={values.purpose}
          status={errors.purpose ? 'error' : undefined}
          onChange={(e) => set('purpose', e.target.value)}
        />
      </Field>

      {definition.fields.length > 0 && (
        <>
          <Typography.Title level={5}>{t('editVisit.answers')}</Typography.Title>
          <DynamicForm
            definition={definition}
            value={values.customData}
            errors={errors.customData}
            size="large"
            onChange={(next) => set('customData', next)}
          />
        </>
      )}
      {hasFixedFields && (
        <Typography.Paragraph type="secondary">{t('editVisit.fixedFields')}</Typography.Paragraph>
      )}

      {extendable && (
        <>
          <Typography.Title level={5}>{t('editVisit.extend.title')}</Typography.Title>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
            {t('editVisit.extend.current', {
              time: visit.expectedOutAt ? formatDateTime(visit.expectedOutAt) : t('badge.noLimit'),
            })}
          </Typography.Paragraph>
          <Flex gap={8} wrap style={{ marginBottom: 12 }}>
            {EXTEND_MINUTES.map((minutes) => (
              <Button
                key={minutes}
                size="large"
                icon={<ClockCircleOutlined />}
                onClick={() =>
                  set('expectedOutLocal', extendedLocal(values.expectedOutLocal, minutes))
                }
              >
                {minutes % 60 === 0
                  ? t('editVisit.extend.hours', { n: minutes / 60 })
                  : t('editVisit.extend.minutes', { n: minutes })}
              </Button>
            ))}
          </Flex>
          <Field
            id="ev-expected"
            label={t('editVisit.extend.newTime')}
            error={errors.expectedOut}
            hint={t('editVisit.extend.hint')}
          >
            {/* Two inputs, not `datetime-local`: that one ignores the app's time format. */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 165px), 1fr))',
                gap: 12,
              }}
            >
              <Input
                id="ev-expected"
                type="date"
                size="large"
                value={outDate}
                status={errors.expectedOut ? 'error' : undefined}
                onChange={(e) =>
                  set(
                    'expectedOutLocal',
                    e.target.value ? `${e.target.value}T${outTime || '18:00'}` : '',
                  )
                }
              />
              <TimeField
                aria-label={t('editVisit.extend.newTime')}
                value={outTime}
                disabled={!outDate}
                status={errors.expectedOut ? 'error' : undefined}
                onChange={(time) => set('expectedOutLocal', `${outDate}T${time}`)}
              />
            </div>
          </Field>
        </>
      )}

      <Field
        id="ev-reason"
        label={t('editVisit.reason')}
        error={errors.reason}
        hint={t('editVisit.reason.hint')}
        required
      >
        <Input.TextArea
          id="ev-reason"
          rows={3}
          maxLength={300}
          showCount
          value={values.reason}
          status={errors.reason ? 'error' : undefined}
          onChange={(e) => set('reason', e.target.value)}
        />
      </Field>

      <Flex gap={8} justify="flex-end" style={{ marginTop: 8 }}>
        <Button size="large" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="primary" size="large" htmlType="submit" loading={edit.isPending}>
          {t('users.save')}
        </Button>
      </Flex>
    </Form>
  );
}
