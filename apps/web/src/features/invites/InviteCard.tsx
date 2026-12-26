/**
 * @file features/invites/InviteCard.tsx
 * @module web/features/invites
 *
 * One invite with its people, shared by the host's "My invites" page and the admin Invites page
 * (inside a drawer). Shows the window, site/gate, status, counts and every person's state; while
 * the invite is ACTIVE and `canEdit` is true it offers "Change time or note" (`PUT /invites/:id`),
 * "Cancel invite" (confirm + optional reason) and "Remove" per person that has not arrived yet.
 * Props: `invite`. Governing permission: invite.create (own) or invite.manage; the API decides
 * through `invite.canEdit` and enforces it again.
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Flex,
  Input,
  Modal,
  Select,
  Tag,
  Typography,
  message,
  theme,
} from 'antd';
import { CloseCircleOutlined, EditOutlined } from '@ant-design/icons';
import {
  INVITE_ALL_DAY_FROM,
  INVITE_ALL_DAY_TO,
  type Invite,
  type InviteVisitor,
  inviteCreatedOnBehalf,
  isAllDayWindow,
} from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useGates } from '@/api/gate';
import { useCancelInvite, useCancelInviteVisitor, useUpdateInvite } from '@/api/invites';
import { PurposePicker } from '@/pages/guard/checkin/steps';
import { TimeField } from '@/components/TimeField';
import { useLabels } from '@/i18n/labels';
import {
  fmtWindow,
  INVITE_STATUS_TAG,
  inviteCountsText,
  localDate,
  localTime,
  toIso,
  VISITOR_STATE_TAG,
} from './inviteFormat';
import { useFormInProgress, useUnsavedChanges } from '@/pwa/busy';

/** Props of {@link InviteCard}. */
export interface InviteCardProps {
  /** The invite to show. */
  invite: Invite;
  /** Flat look (no outer card border) for use inside a drawer. */
  bare?: boolean;
}

/** Modal to change the window, purpose, note and gate of an ACTIVE invite. */
function EditInviteModal({ invite, onClose }: { invite: Invite; onClose: () => void }) {
  const t = useLabels();
  const update = useUpdateInvite();
  const gates = useGates().filter((g) => !g.siteId || g.siteId === invite.site.id);
  const from = new Date(invite.expectedFrom);
  const to = new Date(invite.expectedTo);
  const [date, setDate] = useState(localDate(from));
  // A window over several days keeps its end date; a one-day window follows the date field.
  const sameDay = localDate(from) === localDate(to);
  const [endDate] = useState(localDate(to));
  const [fromTime, setFromTime] = useState(localTime(from));
  const [toTime, setToTime] = useState(localTime(to));
  // "Any time that day" (ADR-057): only for a one-day window.
  const [anyTime, setAnyTime] = useState(() => isAllDayWindow(from, to));
  const [purpose, setPurpose] = useState(invite.purpose);
  const [purposeItemId, setPurposeItemId] = useState<string | null>(invite.purposeItemId);
  const [note, setNote] = useState(invite.note ?? '');
  const [gateId, setGateId] = useState<string | undefined>(invite.gate?.id);
  const [messageApi, holder] = message.useMessage();
  useUnsavedChanges([date, fromTime, toTime, anyTime, purpose, note, gateId ?? null]);

  const expectedFrom = toIso(date, anyTime ? INVITE_ALL_DAY_FROM : fromTime);
  const expectedTo = anyTime
    ? toIso(date, INVITE_ALL_DAY_TO)
    : toIso(sameDay ? date : endDate, toTime);
  const valid = Date.parse(expectedTo) > Date.parse(expectedFrom) && purpose.trim().length > 0;

  const save = () =>
    update.mutate(
      {
        id: invite.id,
        body: {
          expectedFrom,
          expectedTo,
          purpose: purpose.trim(),
          ...(purposeItemId ? { purposeItemId } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(gateId ? { gateId } : {}),
        },
      },
      {
        onSuccess: () => {
          void messageApi.success(t('inv.edit.saved'));
          onClose();
        },
      },
    );

  const lab = (text: string, id: string) => (
    <label htmlFor={id} style={{ fontWeight: 600, display: 'block', marginBottom: 6 }}>
      {text}
    </label>
  );

  return (
    <Modal
      open
      title={t('inv.edit.title')}
      onCancel={onClose}
      okText={t('inv.edit.save')}
      cancelText={t('common.cancel')}
      okButtonProps={{ disabled: !valid, loading: update.isPending, size: 'large' }}
      cancelButtonProps={{ size: 'large' }}
      onOk={save}
      destroyOnHidden
    >
      {holder}
      <Flex vertical gap={12}>
        <Typography.Text type="secondary">{t('inv.edit.hint')}</Typography.Text>
        <div>
          {lab(t('inv.form.date'), 'ie-date')}
          <Input
            id="ie-date"
            type="date"
            size="large"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        {sameDay && (
          <Checkbox checked={anyTime} onChange={(e) => setAnyTime(e.target.checked)}>
            {t('inv.form.anyTime')}
          </Checkbox>
        )}
        <div
          style={{
            display: anyTime ? 'none' : 'grid',
            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
            gap: 12,
          }}
        >
          <div>
            {lab(t('inv.form.from'), 'ie-from')}
            <TimeField id="ie-from" value={fromTime} onChange={setFromTime} />
          </div>
          <div>
            {lab(t('inv.form.to'), 'ie-to')}
            <TimeField id="ie-to" value={toTime} onChange={setToTime} />
          </div>
        </div>
        {!valid && Date.parse(expectedTo) <= Date.parse(expectedFrom) && (
          <Typography.Text type="danger" role="alert">
            {t('inv.v.end')}
          </Typography.Text>
        )}
        {gates.length > 0 && (
          <div>
            {lab(t('inv.form.gate'), 'ie-gate')}
            <Select
              id="ie-gate"
              size="large"
              allowClear
              style={{ width: '100%' }}
              placeholder={t('inv.form.gate.any')}
              value={gateId}
              options={gates.map((g) => ({ value: g.id, label: g.name }))}
              onChange={(v) => setGateId(v)}
            />
          </div>
        )}
        <div>
          {lab(t('inv.form.purpose'), 'ie-purpose')}
          <PurposePicker
            value={purpose}
            onChange={(text, id) => {
              setPurpose(text);
              setPurposeItemId(id);
            }}
          />
        </div>
        <div>
          {lab(t('inv.form.note'), 'ie-note')}
          <Input.TextArea
            id="ie-note"
            rows={2}
            maxLength={500}
            showCount
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
        {update.isError && (
          <Alert type="error" showIcon title={t(errorLabelKey(update.error))} role="alert" />
        )}
      </Flex>
    </Modal>
  );
}

/** Confirm dialog with an optional reason (cancel the invite, or remove one person). */
function CancelModal({
  title,
  text,
  confirm,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  text: string;
  confirm: string;
  pending: boolean;
  error: unknown;
  onConfirm: (reason: string | undefined) => void;
  onClose: () => void;
}) {
  const t = useLabels();
  const [reason, setReason] = useState('');
  useFormInProgress(reason !== '');
  return (
    <Modal
      open
      title={title}
      onCancel={onClose}
      okText={confirm}
      cancelText={t('inv.cancel.keep')}
      okButtonProps={{ danger: true, loading: pending, size: 'large' }}
      cancelButtonProps={{ size: 'large' }}
      onOk={() => onConfirm(reason.trim() || undefined)}
      destroyOnHidden
    >
      <Flex vertical gap={12}>
        <Typography.Text>{text}</Typography.Text>
        <Input.TextArea
          rows={2}
          maxLength={300}
          showCount
          aria-label={t('inv.cancel.reason')}
          placeholder={t('inv.cancel.reason')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {error != null && (
          <Alert type="error" showIcon title={t(errorLabelKey(error))} role="alert" />
        )}
      </Flex>
    </Modal>
  );
}

/** One invite with its people and (when allowed) edit / cancel actions. */
export function InviteCard({ invite, bare = false }: InviteCardProps) {
  const t = useLabels();
  const { token } = theme.useToken();
  const [editing, setEditing] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [removing, setRemoving] = useState<InviteVisitor | null>(null);
  const [messageApi, holder] = message.useMessage();
  const cancelInvite = useCancelInvite();
  const cancelPerson = useCancelInviteVisitor();
  const statusTag = INVITE_STATUS_TAG[invite.status];
  const canAct = invite.canEdit && invite.status === 'ACTIVE';
  // Only when an admin invited on the host's behalf, never "Created by <the host>".
  const onBehalf = inviteCreatedOnBehalf(invite);

  return (
    <Card
      variant={bare ? 'borderless' : 'outlined'}
      // Inside a drawer the card must not paint its own box: in the dark theme its background
      // differs from the drawer's and showed as a dark panel with the text touching its edges.
      style={bare ? { background: 'transparent', boxShadow: 'none' } : undefined}
      styles={{ body: { padding: bare ? 0 : 16 } }}
      data-testid="invite-card"
    >
      {holder}
      <Flex vertical gap={10}>
        <Flex justify="space-between" align="start" gap={8} wrap>
          <Typography.Text strong style={{ fontSize: 17 }}>
            {fmtWindow(invite.expectedFrom, invite.expectedTo, t('inv.anyTime'))}
          </Typography.Text>
          <Tag color={statusTag.color} style={{ margin: 0, fontSize: 14 }}>
            {t(statusTag.key)}
          </Tag>
        </Flex>
        <Typography.Text>
          {invite.site.name}
          {invite.gate ? ` · ${t('inv.card.gate', { gate: invite.gate.name })}` : ''}
        </Typography.Text>
        <Flex gap={8} wrap align="center">
          <Tag
            style={{
              background: invite.visitorType.color,
              color: '#fff',
              border: 'none',
              fontWeight: 600,
              margin: 0,
            }}
          >
            {invite.visitorType.name}
          </Tag>
          <Typography.Text>{invite.purpose}</Typography.Text>
        </Flex>
        <Typography.Text type="secondary">
          {t('inv.card.host', { name: invite.host.name })}
          {onBehalf ? ` · ${t('inv.card.createdBy', { name: onBehalf.name })}` : ''}
        </Typography.Text>
        {invite.note && (
          <Typography.Text type="secondary">
            {t('inv.card.note', { note: invite.note })}
          </Typography.Text>
        )}
        {invite.status === 'CANCELLED' && invite.cancelReason && (
          <Typography.Text type="secondary">
            {t('inv.card.cancelledWhy', { reason: invite.cancelReason })}
          </Typography.Text>
        )}
        <Typography.Text strong>{inviteCountsText(t, invite.counts)}</Typography.Text>

        <ul aria-label={t('inv.card.people')} style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {invite.visitors.map((p) => {
            const st = VISITOR_STATE_TAG[p.state];
            return (
              <li
                key={p.visitId}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 0',
                  borderTop: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
                  flexWrap: 'wrap',
                }}
              >
                <span style={{ flex: 1, minWidth: 160 }}>
                  <strong>{p.name}</strong>
                  <br />
                  <Typography.Text type="secondary">
                    {/* Full for visitor.mobile_view holders (hosts by default), else masked by the API (ADR-053). */}
                    {p.mobile ?? p.mobileMasked}
                    {p.company ? ` · ${p.company}` : ''}
                    {p.badgeNo ? ` · ${t('inv.card.badge', { badge: p.badgeNo })}` : ''}
                  </Typography.Text>
                </span>
                <Tag color={st.color} style={{ margin: 0 }}>
                  {t(st.key)}
                </Tag>
                {canAct && p.state === 'INVITED' && (
                  <Button
                    danger
                    type="text"
                    icon={<CloseCircleOutlined />}
                    style={{ minHeight: 44 }}
                    onClick={() => {
                      cancelPerson.reset();
                      setRemoving(p);
                    }}
                  >
                    {t('inv.card.removePerson')}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>

        {canAct && (
          <Flex gap={8} wrap>
            <Button
              icon={<EditOutlined />}
              size="large"
              style={{ minHeight: 48 }}
              onClick={() => setEditing(true)}
            >
              {t('inv.card.edit')}
            </Button>
            <Button
              danger
              size="large"
              style={{ minHeight: 48 }}
              onClick={() => {
                cancelInvite.reset();
                setCancelling(true);
              }}
            >
              {t('inv.card.cancel')}
            </Button>
          </Flex>
        )}
      </Flex>

      {editing && <EditInviteModal invite={invite} onClose={() => setEditing(false)} />}
      {cancelling && (
        <CancelModal
          title={t('inv.cancel.title')}
          text={t('inv.cancel.text', { n: invite.counts.invited })}
          confirm={t('inv.cancel.confirm')}
          pending={cancelInvite.isPending}
          error={cancelInvite.error}
          onClose={() => setCancelling(false)}
          onConfirm={(reason) =>
            cancelInvite.mutate(
              { id: invite.id, body: reason ? { reason } : {} },
              {
                onSuccess: () => {
                  setCancelling(false);
                  void messageApi.success(t('inv.cancel.done'));
                },
              },
            )
          }
        />
      )}
      {removing && (
        <CancelModal
          title={t('inv.cancelPerson.title', { name: removing.name })}
          text={t('inv.cancelPerson.text')}
          confirm={t('inv.cancelPerson.confirm')}
          pending={cancelPerson.isPending}
          error={cancelPerson.error}
          onClose={() => setRemoving(null)}
          onConfirm={(reason) =>
            cancelPerson.mutate(
              { id: invite.id, visitId: removing.visitId, body: reason ? { reason } : {} },
              {
                onSuccess: () => {
                  setRemoving(null);
                  void messageApi.success(t('inv.cancelPerson.done'));
                },
              },
            )
          }
        />
      )}
    </Card>
  );
}
