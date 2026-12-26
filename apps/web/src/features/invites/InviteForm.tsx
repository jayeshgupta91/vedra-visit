/**
 * @file features/invites/InviteForm.tsx
 * @module web/features/invites
 *
 * The "Invite visitors" form (ADR-038, ADR-039): when (date + from/until time, or "Any time that
 * day": 00:00-23:59, ticked by default, ADR-057), where (site and
 * optional gate), visitor type, purpose (lookup chips like check-in plus free text), a note for
 * the guard, and a list of 1..`invite.maxVisitorsPerInvite` people (name, mobile, optional company
 * and email). "Review invite" validates everything with the shared schemas (inline messages in the
 * user's language) and shows a summary; "Save invite" posts `POST /invites` and the screen shows
 * the result. Used by the host page (`/host/invites/new`) and, with `admin`, by the admin Invites
 * page, where the admin also picks the host (`hostEmployeeId`).
 *
 * Nothing is sent to the visitors (no e-mail / SMS / link): the guard sees the people on the
 * "Expected today" list. Mobile-first (one column at 390 px, two-column person cards from 768 px).
 * Config: `invite.enabled`, `invite.maxDaysAhead`, `invite.maxVisitorsPerInvite`,
 * `invite.autoApprove` (summary text). Governing permission: invite.create or invite.manage.
 */
import { useMemo, useState } from 'react';
import { Alert, Button, Card, Checkbox, Flex, Input, Select, Tag, Typography } from 'antd';
import { StickyActions } from '@/components/PageHeader';
import {
  ArrowLeftOutlined,
  CheckCircleFilled,
  DeleteOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router';
import {
  CreateInviteSchema,
  INVITE_ALL_DAY_FROM,
  INVITE_ALL_DAY_TO,
  INVITE_PAST_SKEW_MINUTES,
  InviteVisitorInputSchema,
  type CreateInvite,
  type Invite,
} from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useGates } from '@/api/gate';
import { useCreateInvite } from '@/api/invites';
import { useVisitorTypes } from '@/api/visits';
import { useAuth } from '@/auth/authContext';
import { ErrorState } from '@/components/ErrorState';
import { useConfig } from '@/config/appConfig';
import { PurposePicker } from '@/pages/guard/checkin/steps';
import { TimeField } from '@/components/TimeField';
import { useLabels } from '@/i18n/labels';
import { useIsMobile } from '@/lib/useMediaQuery';
import { EmployeePicker } from './EmployeePicker';
import { addDays, fmtWindow, localDate, localTime, toIso } from './inviteFormat';
import { useFormInProgress } from '@/pwa/busy';

/** One person row of the form (strings while typing). */
interface PersonDraft {
  key: number;
  name: string;
  mobile: string;
  company: string;
  email: string;
}

/** Inline errors per person. */
interface PersonErrors {
  name?: string;
  mobile?: string;
  email?: string;
}

/** Props of {@link InviteForm}. */
export interface InviteFormProps {
  /** Admin mode: the host is chosen (`hostEmployeeId`), "on behalf of". */
  admin?: boolean;
  /**
   * Called with the saved invite. When given, the form does not show its own "saved" screen (the
   * caller, e.g. the admin drawer, handles it).
   */
  onCreated?: (invite: Invite) => void;
}

let personKey = 0;
const blankPerson = (): PersonDraft => ({
  key: ++personKey,
  name: '',
  mobile: '',
  company: '',
  email: '',
});

/** The next quarter hour from `now`, as the default start of the window. */
function defaultWindow(now: Date): { date: string; from: string; to: string } {
  const start = new Date(now.getTime() + 15 * 60_000);
  start.setMinutes(Math.ceil(start.getMinutes() / 15) * 15, 0, 0);
  const end = new Date(start.getTime() + 2 * 3_600_000);
  // A window past 22:00 starts tomorrow morning instead of running over midnight.
  if (start.getHours() >= 22 || localDate(end) !== localDate(start)) {
    return { date: addDays(localDate(now), 1), from: '10:00', to: '12:00' };
  }
  return { date: localDate(start), from: localTime(start), to: localTime(end) };
}

/** The invite form (see file header). */
export function InviteForm({ admin = false, onCreated }: InviteFormProps) {
  const t = useLabels();
  const navigate = useNavigate();
  const mobile = useIsMobile();
  const { user } = useAuth();
  const config = useConfig();
  const types = useVisitorTypes();
  const gates = useGates();
  const create = useCreateInvite();

  const initial = useMemo(() => defaultWindow(new Date()), []);
  const [date, setDate] = useState(initial.date);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  // "Any time that day": no fixed time, the window is the whole day (ADR-057). On by default
  // (owner, 2026-12-22): the host unticks it only to give a time.
  const [anyTime, setAnyTime] = useState(true);
  const startTime = anyTime ? INVITE_ALL_DAY_FROM : from;
  const endTime = anyTime ? INVITE_ALL_DAY_TO : to;
  const [siteId, setSiteId] = useState(user?.sites[0]?.id ?? '');
  const [gateId, setGateId] = useState<string | undefined>(undefined);
  const [typeId, setTypeId] = useState<string | null>(null);
  const [hostId, setHostId] = useState<string | null>(null);
  const [hostName, setHostName] = useState<string | undefined>(undefined);
  const [purpose, setPurpose] = useState('');
  const [purposeItemId, setPurposeItemId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [people, setPeople] = useState<PersonDraft[]>(() => [blankPerson()]);
  const [mode, setMode] = useState<'edit' | 'review' | 'done'>('edit');
  const [showErrors, setShowErrors] = useState(false);
  const [saved, setSaved] = useState<Invite | null>(null);

  useFormInProgress(
    mode !== 'done' &&
      (purpose !== '' ||
        note !== '' ||
        hostId !== null ||
        people.length > 1 ||
        people.some((p) => p.name || p.mobile || p.company || p.email)),
  );

  // The host is picked by an admin, or by a login that is not linked to an employee.
  const needsHost = admin || !user?.employeeId;
  const today = localDate();
  const maxDate = addDays(today, config.inviteMaxDaysAhead);
  const siteGates = gates.filter((g) => !g.siteId || g.siteId === siteId);
  const activeTypes = types.data ?? [];
  // The first type is preselected once the list arrives (one tap less).
  const effectiveTypeId = typeId ?? activeTypes[0]?.id ?? null;

  /** All inline errors for the current entries (count 0 = valid). */
  const errors = useMemo(() => {
    const out: {
      window?: string;
      date?: string;
      purpose?: string;
      type?: string;
      host?: string;
      people: Record<number, PersonErrors>;
      count: number;
    } = { people: {}, count: 0 };
    if (!date) out.date = t('inv.v.date');
    else if (date > maxDate) out.date = t('inv.v.ahead', { days: config.inviteMaxDaysAhead });
    else if (!(endTime > startTime)) out.window = t('inv.v.end');
    else if (
      // A whole-day invite for today starts at 00:00 on purpose: only its end must be ahead.
      new Date(toIso(date, anyTime ? endTime : startTime)).getTime() <
      Date.now() - INVITE_PAST_SKEW_MINUTES * 60_000
    ) {
      out.window = t('inv.v.past');
    }
    if (purpose.trim().length === 0) out.purpose = t('inv.v.purpose');
    if (!effectiveTypeId) out.type = t('inv.v.type');
    if (needsHost && !hostId) out.host = t('inv.v.host');
    const seen = new Set<string>();
    for (const p of people) {
      const e: PersonErrors = {};
      const parsed = InviteVisitorInputSchema.safeParse({
        name: p.name,
        mobile: p.mobile,
        company: p.company.trim() || undefined,
        email: p.email.trim() || undefined,
      });
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          const field = issue.path[0];
          if (field === 'name') e.name = t('inv.v.name');
          else if (field === 'mobile') e.mobile = t('inv.v.mobile');
          else if (field === 'email') e.email = t('inv.v.email');
        }
      } else if (seen.has(parsed.data.mobile)) {
        e.mobile = t('inv.v.dup');
      } else {
        seen.add(parsed.data.mobile);
      }
      if (e.name || e.mobile || e.email) out.people[p.key] = e;
    }
    out.count =
      Object.keys(out.people).length +
      [out.window, out.date, out.purpose, out.type, out.host].filter(Boolean).length;
    return out;
  }, [
    date,
    startTime,
    endTime,
    anyTime,
    maxDate,
    purpose,
    effectiveTypeId,
    needsHost,
    hostId,
    people,
    config.inviteMaxDaysAhead,
    t,
  ]);

  const patchPerson = (key: number, changes: Partial<PersonDraft>) =>
    setPeople((list) => list.map((p) => (p.key === key ? { ...p, ...changes } : p)));

  const body = (): CreateInvite | null => {
    if (!effectiveTypeId || !siteId) return null;
    const candidate = {
      siteId,
      visitorTypeId: effectiveTypeId,
      ...(needsHost && hostId ? { hostEmployeeId: hostId } : {}),
      expectedFrom: toIso(date, startTime),
      expectedTo: toIso(date, endTime),
      purpose: purpose.trim(),
      ...(purposeItemId ? { purposeItemId } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(gateId ? { gateId } : {}),
      visitors: people.map((p) => ({
        name: p.name.trim(),
        mobile: p.mobile.trim(),
        ...(p.company.trim() ? { company: p.company.trim() } : {}),
        ...(p.email.trim() ? { email: p.email.trim() } : {}),
      })),
    };
    const parsed = CreateInviteSchema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  };

  const review = () => {
    setShowErrors(true);
    if (errors.count > 0 || !body()) return;
    create.reset();
    setMode('review');
    window.scrollTo({ top: 0 });
  };

  const save = () => {
    const payload = body();
    if (!payload) return;
    create.mutate(payload, {
      onSuccess: (invite) => {
        if (onCreated) onCreated(invite);
        else {
          setSaved(invite);
          setMode('done');
          window.scrollTo({ top: 0 });
        }
      },
    });
  };

  const reset = () => {
    const next = defaultWindow(new Date());
    setDate(next.date);
    setFrom(next.from);
    setTo(next.to);
    setAnyTime(true);
    setPurpose('');
    setPurposeItemId(null);
    setNote('');
    setPeople([blankPerson()]);
    setShowErrors(false);
    setSaved(null);
    create.reset();
    setMode('edit');
  };

  if (!config.inviteEnabled) {
    return <Alert type="info" showIcon title={t('inv.form.disabled')} />;
  }
  if (types.isError && !types.data) {
    return (
      <ErrorState
        error={types.error}
        retrying={types.isFetching}
        onRetry={() => void types.refetch()}
      />
    );
  }

  const typeName = activeTypes.find((x) => x.id === effectiveTypeId)?.name ?? '';
  const siteName = user?.sites.find((s) => s.id === siteId)?.name ?? '';
  const gateName = gates.find((g) => g.id === gateId)?.name;
  const windowText =
    date && endTime > startTime
      ? fmtWindow(toIso(date, startTime), toIso(date, endTime), t('inv.anyTime'))
      : '';

  /* ------------------------------------------------------------------------------ saved -- */
  if (mode === 'done' && saved) {
    return (
      <Card>
        <Flex vertical align="center" gap={12} style={{ textAlign: 'center', padding: '8px 0' }}>
          <CheckCircleFilled style={{ fontSize: 56, color: '#389e0d' }} aria-hidden="true" />
          <Typography.Title level={3} style={{ margin: 0 }} role="status">
            {t('inv.form.done.title')}
          </Typography.Title>
          <Typography.Text>
            {t(saved.counts.total === 1 ? 'inv.form.done.textOne' : 'inv.form.done.text', {
              count: saved.counts.total,
              window: fmtWindow(saved.expectedFrom, saved.expectedTo, t('inv.anyTime')),
            })}
          </Typography.Text>
          <Flex gap={12} wrap justify="center" style={{ width: '100%' }}>
            <Button size="large" style={{ minHeight: 56 }} onClick={reset}>
              {t('inv.form.done.more')}
            </Button>
            <Button
              type="primary"
              size="large"
              style={{ minHeight: 56 }}
              onClick={() => void navigate('/host/invites')}
            >
              {t('inv.form.done.mine')}
            </Button>
          </Flex>
        </Flex>
      </Card>
    );
  }

  /* ----------------------------------------------------------------------------- review -- */
  if (mode === 'review') {
    return (
      <Flex vertical gap={16}>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {t('inv.form.summary')}
        </Typography.Title>
        <Card styles={{ body: { padding: 16 } }}>
          <Flex vertical gap={8}>
            <Typography.Text strong style={{ fontSize: 18 }}>
              {windowText}
            </Typography.Text>
            <Typography.Text>
              {siteName}
              {gateName ? ` · ${gateName}` : ''}
            </Typography.Text>
            {needsHost && hostName && (
              <Typography.Text>{t('inv.card.host', { name: hostName })}</Typography.Text>
            )}
            <Flex gap={8} wrap align="center">
              <Tag style={{ fontSize: 14 }}>{typeName}</Tag>
              <Typography.Text>{purpose.trim()}</Typography.Text>
            </Flex>
            {note.trim() && (
              <Typography.Text type="secondary">
                {t('inv.card.note', { note: note.trim() })}
              </Typography.Text>
            )}
          </Flex>
        </Card>
        <Card
          title={
            people.length === 1
              ? t('inv.form.summary.person')
              : t('inv.form.summary.people', { count: people.length })
          }
          styles={{ body: { padding: 0 } }}
        >
          {people.map((p, i) => (
            <Flex
              key={p.key}
              vertical
              style={{
                padding: '12px 16px',
                borderTop: i === 0 ? undefined : '1px solid rgba(128,128,128,0.25)',
              }}
            >
              <Typography.Text strong>{p.name.trim()}</Typography.Text>
              <Typography.Text type="secondary">
                {p.mobile.trim()}
                {p.company.trim() ? ` · ${p.company.trim()}` : ''}
              </Typography.Text>
            </Flex>
          ))}
        </Card>
        <Alert
          type="info"
          showIcon
          title={
            config.inviteAutoApprove
              ? t('inv.form.summary.noApproval')
              : t('inv.form.summary.approval')
          }
          description={t('inv.form.summary.noGuardMsg')}
        />
        {create.isError && (
          <Alert type="error" showIcon title={t(errorLabelKey(create.error))} role="alert" />
        )}
        <Flex gap={12} style={{ position: 'sticky', bottom: 0, paddingBottom: 8 }}>
          <Button
            size="large"
            icon={<ArrowLeftOutlined />}
            style={{ minHeight: 56 }}
            onClick={() => setMode('edit')}
            disabled={create.isPending}
          >
            {t('inv.form.edit')}
          </Button>
          <Button
            type="primary"
            size="large"
            icon={<CheckCircleFilled />}
            loading={create.isPending}
            style={{ minHeight: 56, flex: 1, fontSize: 18 }}
            onClick={save}
          >
            {t('inv.form.save')}
          </Button>
        </Flex>
      </Flex>
    );
  }

  /* -------------------------------------------------------------------------------- form -- */
  const err = (message?: string) =>
    showErrors && message ? (
      <Typography.Text type="danger" role="alert" style={{ display: 'block', marginTop: 4 }}>
        {message}
      </Typography.Text>
    ) : null;
  const label = (text: string, htmlFor?: string) => (
    <label htmlFor={htmlFor} style={{ fontWeight: 600, display: 'block', marginBottom: 6 }}>
      {text}
    </label>
  );
  const tomorrow = addDays(today, 1);

  return (
    <Flex vertical gap={16}>
      {/* When */}
      <Card title={t('inv.form.when')} styles={{ body: { padding: 16 } }}>
        <Flex vertical gap={12}>
          <Flex gap={8} wrap>
            <Button
              size="large"
              type={date === today ? 'primary' : 'default'}
              onClick={() => setDate(today)}
              style={{ minHeight: 48 }}
            >
              {t('inv.form.today')}
            </Button>
            <Button
              size="large"
              type={date === tomorrow ? 'primary' : 'default'}
              onClick={() => setDate(tomorrow)}
              style={{ minHeight: 48 }}
            >
              {t('inv.form.tomorrow')}
            </Button>
          </Flex>
          <div>
            {label(t('inv.form.date'), 'inv-date')}
            <Input
              id="inv-date"
              type="date"
              size="large"
              value={date}
              min={today}
              max={maxDate}
              status={showErrors && errors.date ? 'error' : undefined}
              onChange={(e) => setDate(e.target.value)}
            />
            {err(errors.date)}
          </div>
          <Checkbox checked={anyTime} onChange={(e) => setAnyTime(e.target.checked)}>
            {t('inv.form.anyTime')}
          </Checkbox>
          <div
            style={{
              display: anyTime ? 'none' : 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 12,
            }}
          >
            <div>
              {label(t('inv.form.from'), 'inv-from')}
              <TimeField
                id="inv-from"
                value={from}
                status={showErrors && errors.window ? 'error' : undefined}
                onChange={setFrom}
              />
            </div>
            <div>
              {label(t('inv.form.to'), 'inv-to')}
              <TimeField
                id="inv-to"
                value={to}
                status={showErrors && errors.window ? 'error' : undefined}
                onChange={setTo}
              />
            </div>
          </div>
          {err(errors.window)}
        </Flex>
      </Card>

      {/* Where, host and type */}
      <Card title={t('inv.form.where')} styles={{ body: { padding: 16 } }}>
        <Flex vertical gap={12}>
          {(user?.sites.length ?? 0) > 1 && (
            <div>
              {label(t('inv.form.site'), 'inv-site')}
              <Select
                id="inv-site"
                size="large"
                style={{ width: '100%' }}
                value={siteId}
                options={user?.sites.map((s) => ({ value: s.id, label: s.name }))}
                onChange={(v) => {
                  setSiteId(v);
                  setGateId(undefined);
                }}
              />
            </div>
          )}
          {siteGates.length > 0 && (
            <div>
              {label(t('inv.form.gate'), 'inv-gate')}
              <Select
                id="inv-gate"
                size="large"
                allowClear
                style={{ width: '100%' }}
                placeholder={t('inv.form.gate.any')}
                value={gateId}
                options={siteGates.map((g) => ({ value: g.id, label: g.name }))}
                onChange={(v) => setGateId(v)}
              />
            </div>
          )}
          {needsHost && (
            <div>
              {label(t('inv.form.host'))}
              <EmployeePicker
                value={hostId}
                selectedLabel={hostName}
                placeholder={t('inv.form.host.search')}
                ariaLabel={t('inv.form.host')}
                invalid={showErrors && !!errors.host}
                onChange={(e) => {
                  setHostId(e?.id ?? null);
                  setHostName(e?.name);
                }}
              />
              {err(errors.host)}
            </div>
          )}
          <div>
            {label(t('inv.form.type'))}
            {types.isLoading ? (
              <Typography.Text type="secondary">…</Typography.Text>
            ) : activeTypes.length === 0 ? (
              <Alert type="warning" showIcon title={t('inv.form.noTypes')} />
            ) : (
              <Flex gap={8} wrap role="radiogroup" aria-label={t('inv.form.type')}>
                {activeTypes.map((x) => {
                  const on = x.id === effectiveTypeId;
                  return (
                    <Button
                      key={x.id}
                      size="large"
                      role="radio"
                      aria-checked={on}
                      type={on ? 'primary' : 'default'}
                      style={{ minHeight: 48 }}
                      onClick={() => setTypeId(x.id)}
                    >
                      {x.name}
                    </Button>
                  );
                })}
              </Flex>
            )}
            {err(errors.type)}
          </div>
          <div>
            {label(t('inv.form.purpose'))}
            <PurposePicker
              value={purpose}
              onChange={(text, itemId) => {
                setPurpose(text);
                setPurposeItemId(itemId);
              }}
            />
            {err(errors.purpose)}
          </div>
          <div>
            {label(t('inv.form.note'), 'inv-note')}
            <Input.TextArea
              id="inv-note"
              size="large"
              rows={2}
              maxLength={500}
              showCount
              value={note}
              placeholder={t('inv.form.note.placeholder')}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </Flex>
      </Card>

      {/* People */}
      <Card title={t('inv.form.people')} styles={{ body: { padding: 16 } }}>
        <Flex vertical gap={12}>
          {people.map((p, i) => {
            const pe = showErrors ? errors.people[p.key] : undefined;
            return (
              <Card
                key={p.key}
                size="small"
                type="inner"
                title={t('inv.form.person', { n: i + 1 })}
                extra={
                  people.length > 1 && (
                    <Button
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      aria-label={t('inv.form.remove', { n: i + 1 })}
                      style={{ minWidth: 44, minHeight: 44 }}
                      onClick={() => setPeople((list) => list.filter((x) => x.key !== p.key))}
                    />
                  )
                }
              >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: mobile ? '1fr' : '1fr 1fr',
                    gap: 12,
                  }}
                >
                  <div>
                    {label(t('inv.form.name'), `inv-name-${p.key}`)}
                    <Input
                      id={`inv-name-${p.key}`}
                      size="large"
                      autoComplete="off"
                      maxLength={100}
                      value={p.name}
                      status={pe?.name ? 'error' : undefined}
                      onChange={(e) => patchPerson(p.key, { name: e.target.value })}
                    />
                    {err(pe?.name)}
                  </div>
                  <div>
                    {label(t('inv.form.mobile'), `inv-mobile-${p.key}`)}
                    <Input
                      id={`inv-mobile-${p.key}`}
                      size="large"
                      type="tel"
                      inputMode="tel"
                      autoComplete="off"
                      maxLength={10}
                      value={p.mobile}
                      status={pe?.mobile ? 'error' : undefined}
                      onChange={(e) =>
                        patchPerson(p.key, { mobile: e.target.value.replace(/\D/g, '') })
                      }
                    />
                    {err(pe?.mobile)}
                  </div>
                  <div>
                    {label(t('inv.form.company'), `inv-company-${p.key}`)}
                    <Input
                      id={`inv-company-${p.key}`}
                      size="large"
                      autoComplete="off"
                      maxLength={100}
                      value={p.company}
                      onChange={(e) => patchPerson(p.key, { company: e.target.value })}
                    />
                  </div>
                  <div>
                    {label(t('inv.form.email'), `inv-email-${p.key}`)}
                    <Input
                      id={`inv-email-${p.key}`}
                      size="large"
                      type="email"
                      inputMode="email"
                      autoComplete="off"
                      maxLength={200}
                      value={p.email}
                      status={pe?.email ? 'error' : undefined}
                      onChange={(e) => patchPerson(p.key, { email: e.target.value })}
                    />
                    {err(pe?.email)}
                  </div>
                </div>
              </Card>
            );
          })}
          {people.length < config.inviteMaxVisitors ? (
            <Button
              size="large"
              icon={<PlusOutlined />}
              style={{ minHeight: 56 }}
              onClick={() => setPeople((list) => [...list, blankPerson()])}
            >
              {t('inv.form.add')}
            </Button>
          ) : (
            <Typography.Text type="secondary">
              {t('inv.form.maxPeople', { max: config.inviteMaxVisitors })}
            </Typography.Text>
          )}
        </Flex>
      </Card>

      {showErrors && errors.count > 0 && (
        <Alert type="error" showIcon title={t('inv.form.fixErrors')} role="alert" />
      )}
      {/* In the admin drawer the primary action stays pinned to the drawer's bottom edge. */}
      {admin ? (
        <StickyActions>
          <Button type="primary" size="large" block onClick={review}>
            {t('inv.form.review')}
          </Button>
        </StickyActions>
      ) : (
        <Button
          type="primary"
          size="large"
          style={{ minHeight: 64, fontSize: 20 }}
          block
          onClick={review}
        >
          {t('inv.form.review')}
        </Button>
      )}
    </Flex>
  );
}
