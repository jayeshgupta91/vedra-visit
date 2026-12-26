/**
 * @file pages/guard/checkin/steps.tsx
 * @module web/pages/guard/checkin
 *
 * The screens (steps) of the guard check-in: mobile + lookup, visitor type, details (name + the
 * type's DynamicForm), host + purpose (PURPOSE lookup list), an optional consent screen, review +
 * consent. (The photo screen is in FlowRunner.tsx.) Each step is a pure view over `CheckInState`
 * plus callbacks; the orchestration (which screens run, Next, upload, submit) is in
 * FlowRunner.tsx and the rules in checkinFlow.ts / flowPlan.ts.
 * Layout: every step keeps its single column on a phone and uses the extra width from 768 px
 * (`useCheckinLayout`): identifier + repeat-visitor card side by side, two-column details form,
 * host list beside the purpose, review as details | purpose + consent.
 * Governing permission: visit.checkin. Config: visitor types and their forms (`/visitor-types`),
 * the PURPOSE lookup list and the visit flags of the config snapshot.
 * Contact mobile (ADR-053): a number the server already has arrives masked;
 * {@link ContactMobileField} shows it read-only with "Change number" (an empty input for a new one).
 */
import { useEffect, useState, type CSSProperties } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Flex,
  Input,
  Skeleton,
  Tag,
  Typography,
} from 'antd';
import {
  CheckCircleFilled,
  SearchOutlined,
  ThunderboltFilled,
  WarningFilled,
} from '@ant-design/icons';
import {
  maskVisitorIdentifier,
  normalizeVisitorIdentifier,
  VISITOR_IDENTIFIER_MAX_LENGTH,
  type FormRuleContext,
  type VisitorIdentifierConfig,
  type VisitorLookupResponse,
  type VisitorType,
} from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useEmployees, useVisitorLookup } from '@/api/visits';
import { DynamicForm } from '@/components/DynamicForm';
import { useConfig } from '@/config/appConfig';
import { effectiveVisitFlags } from '@/config/visitFlags';
import { useLookup, type SnapshotLookupItem } from '@/config/useLookup';
import { TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import type { LabelKey } from '@/i18n/en';
import { resolveLabel, useLabels, useLanguage } from '@/i18n/labels';
import { validateCustomData } from '@/lib/customData';
import { formatDate } from '@/lib/format';
import {
  canQuickCheckIn,
  contactMobileText,
  hasContactMobile,
  identifierInputProps,
  prefillFromLookup,
  showsContactField,
  type CheckInState,
  type HostChoice,
  type KnownMobile,
} from './checkinFlow';
import { InviteMatch } from './InviteMatch';
import { useCheckinLayout } from './useCheckinLayout';

/** Common props of all steps. */
export interface StepProps {
  state: CheckInState;
  patch: (changes: Partial<CheckInState>) => void;
  type: VisitorType | undefined;
  types: readonly VisitorType[];
  /** The tenant's visitor-identifier setting (what the first screen asks for). */
  cfg: VisitorIdentifierConfig;
  /** Visit facts for `visit.*` show-if rules; the same values the API evaluates with. */
  context?: FormRuleContext;
  /** A pre-invited person is being checked in: the host is fixed by the invite (ADR-039). */
  lockHost?: boolean;
}

/* ------------------------------------------------------------------------------ identifier -- */

/**
 * Large input for the visitor identifier (mobile, email, ID number, custom code): configured label
 * and help text, the right on-screen keyboard, and the shared normalisation's message under it
 * once something has been typed.
 */
export function IdentifierInput({
  cfg,
  value,
  onChange,
}: {
  cfg: VisitorIdentifierConfig;
  value: string;
  onChange: (value: string) => void;
}) {
  const result = normalizeVisitorIdentifier(cfg, value);
  // A mobile number is only judged once 10 digits are in, so the guard isn't nagged mid-typing.
  const stillTyping = cfg.type === 'MOBILE' && value.replace(/\D/g, '').length < 10;
  const showError = value.trim().length > 0 && !stillTyping && !result.ok;
  const hints = identifierInputProps(cfg);
  return (
    <div style={{ width: '100%', maxWidth: 560 }}>
      <label
        htmlFor="visitor-identifier"
        style={{ display: 'block', fontWeight: 600, fontSize: 18, marginBottom: 6 }}
      >
        {cfg.label}
      </label>
      <Input
        id="visitor-identifier"
        size="large"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        autoCorrect="off"
        value={value}
        maxLength={VISITOR_IDENTIFIER_MAX_LENGTH}
        status={showError ? 'error' : undefined}
        style={{
          fontSize: 28,
          minHeight: 72,
          textTransform: hints.autoCapitalize === 'characters' ? 'uppercase' : 'none',
        }}
        {...hints}
        onChange={(e) => onChange(e.target.value)}
      />
      {cfg.helpText && !showError && (
        <Typography.Text type="secondary" style={{ display: 'block', marginTop: 6 }}>
          {cfg.helpText}
        </Typography.Text>
      )}
      {showError && !result.ok && (
        <Typography.Text type="danger" role="alert" style={{ display: 'block', marginTop: 6 }}>
          {result.message}
        </Typography.Text>
      )}
    </div>
  );
}

/**
 * The repeat-visitor card: stored photo, name, identifier, visit count, last visit and last host,
 * with the two actions "Same as last time" (when possible) and "Change details".
 */
export function RepeatVisitorCard({
  visitor,
  quickReady,
  onQuick,
  onContinue,
}: {
  visitor: NonNullable<VisitorLookupResponse['visitor']>;
  quickReady: boolean;
  onQuick: () => void;
  onContinue: () => void;
}) {
  const t = useLabels();
  return (
    <Card styles={{ body: { padding: 16 } }} aria-label={t('checkin.repeat.title')}>
      <Flex align="center" gap={16}>
        <VisitorAvatar
          fileId={visitor.photoFileId}
          name={visitor.fullName}
          size={104}
          shape="square"
        />
        <Flex vertical flex={1} gap={2}>
          <Typography.Text type="secondary">{t('checkin.repeat.title')}</Typography.Text>
          <Typography.Text strong style={{ fontSize: 24 }}>
            {visitor.fullName}
          </Typography.Text>
          <Typography.Text style={{ fontSize: 16 }}>{visitor.identifier.display}</Typography.Text>
          <Typography.Text type="secondary">
            {t('checkin.visitCount', {
              count: visitor.visitCount,
              date: formatDate(visitor.lastVisitAt),
            })}
          </Typography.Text>
          {visitor.lastHost && (
            <Typography.Text type="secondary">
              {t('checkin.lastHost')}: {visitor.lastHost.name}
            </Typography.Text>
          )}
        </Flex>
      </Flex>
      <Flex vertical gap={10} style={{ marginTop: 16 }}>
        {quickReady && (
          <Button
            type="primary"
            size="large"
            icon={<ThunderboltFilled />}
            style={{ minHeight: 72, fontSize: 22 }}
            onClick={onQuick}
          >
            {t('checkin.sameAsLast')}
          </Button>
        )}
        <Button
          size="large"
          type={quickReady ? 'default' : 'primary'}
          style={{ minHeight: 56 }}
          onClick={onContinue}
        >
          {t('checkin.changeDetails')}
        </Button>
      </Flex>
    </Card>
  );
}

/* -------------------------------------------------------------------------------- mobile -- */

/**
 * Step 1: identify the visitor by the configured identifier (`useVisitorIdentifierConfig`).
 * MOBILE uses the big number pad; EMAIL / ID_NUMBER / CUSTOM use a large text input. The lookup
 * runs by itself once the value normalises; a known visitor gets the "Same as last time"
 * shortcut, a watchlist ALERT shows a warning and BLOCK stops the check-in.
 * When the number has an invite today (`lookup.invites`, ADR-056) the invite comes first
 * ({@link InviteMatch}, "Use invite"); while one can be used, the walk-in cards stay hidden until
 * the guard chooses "Check in as a walk-in instead", so a quick repeat check-in cannot skip it.
 */
export function MobileStep({
  state,
  patch,
  types,
  cfg,
  onQuick,
  onContinue,
  inviteMode = false,
}: StepProps & {
  onQuick: (next: CheckInState) => void;
  onContinue: () => void;
  /** Already checking in an invited person: no invite matching. */
  inviteMode?: boolean;
}) {
  const t = useLabels();
  const normalized = normalizeVisitorIdentifier(cfg, state.identifier);
  const complete = normalized.ok;
  const lookup = useVisitorLookup(normalized.ok ? normalized.value : null);
  const data = lookup.data;

  // Copy the lookup into the state once it arrives (prefill for repeat visitors).
  useEffect(() => {
    if (!complete) {
      if (state.lookup) patch({ lookup: null });
      return;
    }
    if (data && state.lookup !== data) {
      // The same stored visitor again (a refetch, or the number retyped): what the guard has
      // changed since it was filled in stays.
      if (data.visitor && data.visitor.id === state.prefilledVisitorId) patch({ lookup: data });
      else patch(prefillFromLookup(state, data, types, cfg));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `patch`/`state` change every render; the lookup result is the trigger.
  }, [data, complete]);

  const visitor = data?.visitor ?? null;
  // Invites for this number (never for a blocked visitor; the API sends none then either).
  const offered = !inviteMode && data && data.watchlist !== 'BLOCK' ? data.invites : [];
  // Remembered per typed value, so another number starts with the invite check again.
  const [walkInFor, setWalkInFor] = useState<string | null>(null);
  const inviteFirst = offered.some((i) => i.canArrive) && walkInFor !== state.identifier;
  const quickReady = !!data && canQuickCheckIn(prefillFromLookup(state, data, types, cfg), types);
  // Desktop / landscape tablet: the number on the left, who it matched on the right, so the result
  // never pushes the input down the screen. Below 992 px they stack as on a phone.
  const { landscape } = useCheckinLayout();

  return (
    <Flex
      vertical={!landscape}
      align={landscape ? 'flex-start' : 'center'}
      justify={landscape ? 'center' : undefined}
      gap={landscape ? 40 : 20}
    >
      {/* One real input for every identifier type, using the device keyboard (tel pad for mobile). */}
      <IdentifierInput
        cfg={cfg}
        value={state.identifier}
        onChange={(identifier) => {
          const n = normalizeVisitorIdentifier(cfg, identifier);
          // A different identifier: the last answer is not about it, so Next waits for the new one.
          const same = n.ok && normalized.ok && n.value === normalized.value;
          const changes = same ? { identifier } : { identifier, lookup: null };
          // For MOBILE the identifier is also the contact number: keep the canonical 10 digits.
          patch(
            cfg.type === 'MOBILE'
              ? { ...changes, mobile: n.ok ? n.value : identifier.replace(/\D/g, '') }
              : changes,
          );
        }}
      />

      <div style={{ width: '100%', maxWidth: 560, minHeight: 120 }} aria-live="polite">
        {complete && lookup.isLoading && <Skeleton active avatar paragraph={{ rows: 1 }} />}
        {complete && lookup.isError && (
          <Alert type="error" showIcon title={t(errorLabelKey(lookup.error))} />
        )}
        {data?.watchlist === 'BLOCK' && (
          <Alert
            type="error"
            showIcon
            icon={<WarningFilled />}
            title={t('checkin.watchlist.block.title')}
            description={t('checkin.watchlist.block.text')}
          />
        )}
        {data?.watchlist === 'ALERT' && (
          <Alert
            type="warning"
            showIcon
            icon={<WarningFilled />}
            title={t('checkin.watchlist.alert.title')}
            description={t('checkin.watchlist.alert.text')}
            style={{ marginBottom: 12 }}
          />
        )}
        {offered.length > 0 && <InviteMatch invites={offered} />}
        {inviteFirst && (
          <Button type="link" size="large" block onClick={() => setWalkInFor(state.identifier)}>
            {t('inv.guard.walkinInstead')}
          </Button>
        )}
        {!inviteFirst && data && data.watchlist !== 'BLOCK' && visitor && (
          <RepeatVisitorCard
            visitor={visitor}
            quickReady={quickReady}
            onQuick={() => onQuick(prefillFromLookup(state, data, types, cfg))}
            onContinue={onContinue}
          />
        )}
        {!inviteFirst && data && data.watchlist !== 'BLOCK' && !visitor && (
          <Alert type="info" showIcon title={t('checkin.newVisitor')} />
        )}
      </div>
    </Flex>
  );
}

/* ---------------------------------------------------------------------------------- type -- */

/** Step 2: big coloured visitor-type cards; one tap chooses and advances. */
export function TypeStep({
  types,
  state,
  onPick,
}: StepProps & { onPick: (type: VisitorType) => void }) {
  const t = useLabels();
  const config = useConfig();
  return (
    <Flex vertical gap={16}>
      <Typography.Title level={3} style={{ margin: 0, textAlign: 'center' }}>
        {t('checkin.type.title')}
      </Typography.Title>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
          gap: 16,
        }}
      >
        {types.map((type) => {
          const selected = state.typeId === type.id;
          // What will really happen here: the type's flags with the site/gate overrides applied.
          const flags = effectiveVisitFlags(type, config);
          return (
            <button
              key={type.id}
              type="button"
              onClick={() => onPick(type)}
              aria-pressed={selected}
              style={{
                minHeight: 120,
                borderRadius: 16,
                border: selected ? '5px solid #111' : '5px solid transparent',
                background: type.color,
                color: '#fff',
                cursor: 'pointer',
                padding: 16,
                textAlign: 'left',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              <span style={{ fontSize: 28, fontWeight: 700 }}>
                {selected && <CheckCircleFilled aria-hidden="true" />} {type.name}
              </span>
              <span style={{ fontSize: 15, opacity: 0.95 }}>
                {flags.requiresApproval
                  ? t('checkin.type.needsApproval')
                  : t('checkin.type.direct')}
                {flags.photoRequired ? ` · ${t('checkin.type.photo')}` : ''}
              </span>
            </button>
          );
        })}
      </div>
    </Flex>
  );
}

/* --------------------------------------------------------------------------------- details -- */

/** Two equal columns for short fields (tablet / desktop). `minmax(0, 1fr)` stops long values widening a column. */
const TWO_COLUMNS: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  columnGap: 20,
};

/**
 * The visitor's contact number on the details screen. When the server already has it
 * (`knownMobile`: the invite's or the stored visitor's) the guard sees it only masked, read-only,
 * with "Change number"; nothing is sent and the API keeps its copy (ADR-053). "Change number"
 * opens an empty input (the guard types what the visitor tells them); "Keep the number on file"
 * goes back to the stored one.
 */
export function ContactMobileField({
  state,
  patch,
  invalid,
}: {
  state: CheckInState;
  patch: (changes: Partial<CheckInState>) => void;
  invalid: boolean;
}) {
  const t = useLabels();
  // The number on file the guard set aside with "Change number", so it can be restored.
  const [setAside, setSetAside] = useState<KnownMobile | null>(null);
  const known = state.knownMobile && state.mobile === '' ? state.knownMobile : null;
  return (
    <div style={{ marginBottom: 20 }}>
      <label
        htmlFor="visitor-mobile"
        style={{ display: 'block', fontWeight: 600, fontSize: 16, marginBottom: 6 }}
      >
        {t('checkin.mobile.contact')}
        <span aria-hidden="true" style={{ color: '#cf1322' }}>
          {' *'}
        </span>
      </label>
      {known ? (
        <Flex align="center" gap={12} wrap>
          <Input
            id="visitor-mobile"
            size="large"
            readOnly
            value={known.masked}
            aria-describedby="visitor-mobile-on-file"
            style={{ flex: '1 1 160px' }}
          />
          <Button
            size="large"
            onClick={() => {
              setSetAside(known);
              patch({ knownMobile: null, mobile: '' });
            }}
          >
            {t('checkin.mobile.change')}
          </Button>
          <Typography.Text id="visitor-mobile-on-file" type="secondary" style={{ width: '100%' }}>
            {t('checkin.mobile.onFile')}
          </Typography.Text>
        </Flex>
      ) : (
        <>
          <Input
            id="visitor-mobile"
            size="large"
            inputMode="numeric"
            autoComplete="off"
            maxLength={10}
            value={state.mobile}
            status={invalid ? 'error' : undefined}
            onChange={(e) => patch({ mobile: e.target.value.replace(/\D/g, '') })}
          />
          {invalid && (
            <Typography.Text type="danger" role="alert">
              {t('checkin.mobile.contact.error')}
            </Typography.Text>
          )}
          {setAside && (
            <Button
              type="link"
              style={{ paddingInline: 0, display: 'block' }}
              onClick={() => {
                patch({ knownMobile: setAside, mobile: '' });
                setSetAside(null);
              }}
            >
              {t('checkin.mobile.keep')}
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/** Step 4: visitor's name + the dynamic form of the chosen type. Errors show after a failed Next. */
export function DetailsStep({
  state,
  patch,
  type,
  cfg,
  context,
  showErrors,
}: StepProps & { showErrors: boolean }) {
  const t = useLabels();
  const { wide } = useCheckinLayout();
  if (!type) return null;
  const result = validateCustomData(type.form.definition, state.customData, context);
  const nameBad = showErrors && state.fullName.trim().length < 2;
  const contactField = showsContactField(state, cfg);
  const mobileBad = showErrors && contactField && !hasContactMobile(state, cfg);
  return (
    <Flex vertical style={{ maxWidth: wide ? undefined : 640, margin: '0 auto', width: '100%' }}>
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        {t('checkin.details.title')} <TypeTag type={type} />
      </Typography.Title>
      {/* Name and contact number are short: side by side from 768 px (name alone stays full width). */}
      <div style={wide && contactField ? TWO_COLUMNS : undefined}>
        <div style={{ marginBottom: 20 }}>
          <label
            htmlFor="visitor-name"
            style={{ display: 'block', fontWeight: 600, fontSize: 16, marginBottom: 6 }}
          >
            {t('checkin.name')}
            <span aria-hidden="true" style={{ color: '#cf1322' }}>
              {' *'}
            </span>
          </label>
          <Input
            id="visitor-name"
            size="large"
            autoComplete="off"
            value={state.fullName}
            status={nameBad ? 'error' : undefined}
            placeholder={t('checkin.name.placeholder')}
            onChange={(e) => patch({ fullName: e.target.value })}
          />
          {nameBad && (
            <Typography.Text type="danger" role="alert">
              {t('checkin.name.error')}
            </Typography.Text>
          )}
        </div>
        {contactField && <ContactMobileField state={state} patch={patch} invalid={mobileBad} />}
      </div>
      <DynamicForm
        columns={wide ? 2 : 1}
        definition={type.form.definition}
        value={state.customData}
        context={context}
        onChange={(customData) => patch({ customData })}
        errors={showErrors && !result.ok ? result.errors : undefined}
      />
    </Flex>
  );
}

/* ----------------------------------------------------------------------------------- host -- */

/** Built-in purposes, used when the tenant's snapshot has no PURPOSE list (offline, older API). */
const BUILTIN_PURPOSES: readonly { code: string; key: LabelKey }[] = [
  { code: 'MEETING', key: 'purpose.meeting' },
  { code: 'DELIVERY', key: 'purpose.delivery' },
  { code: 'INTERVIEW', key: 'purpose.interview' },
  { code: 'MAINTENANCE', key: 'purpose.maintenance' },
  { code: 'OTHER', key: 'purpose.other' },
];

/** A purpose choice: the text shown and sent, and the lookup item it came from (if any). */
export interface PurposeChoice {
  id: string | null;
  code: string;
  text: string;
}

/**
 * The purposes to offer, in the selected language. They come from the PURPOSE lookup list of the
 * config snapshot (admin-managed, ADR-032); the text is, in order: the tenant's label override
 * `lookup.PURPOSE.<CODE>` for this language, the built-in translation when the admin has not
 * renamed the item, else the item's own label. Without a list the built-in five are offered.
 */
export function usePurposeChoices(): PurposeChoice[] {
  const items = useLookup('PURPOSE');
  const t = useLabels();
  const { language, overrides } = useLanguage();
  const asRecord = overrides as Readonly<Record<string, string | undefined>>;
  if (!items) {
    return BUILTIN_PURPOSES.map((p) => ({ id: null, code: p.code, text: t(p.key) }));
  }
  return items.map((item: SnapshotLookupItem) => {
    const builtin = BUILTIN_PURPOSES.find((p) => p.code === item.code);
    // The built-in Hindi text applies only while the admin has not renamed the English item.
    const renamed = builtin ? item.label !== resolveLabel('en', builtin.key) : true;
    const translated = builtin && language !== 'en' && !renamed ? t(builtin.key) : null;
    return {
      id: item.id,
      code: item.code,
      text: asRecord[`lookup.PURPOSE.${item.code}`] ?? translated ?? item.label,
    };
  });
}

/** Quick purpose chips (the PURPOSE lookup list) + free text, on the host step and the review step. */
export function PurposePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (purpose: string, purposeItemId: string | null) => void;
}) {
  const t = useLabels();
  const choices = usePurposeChoices();
  return (
    <Flex vertical gap={8}>
      <Flex gap={8} wrap>
        {choices.map((choice) => (
          <Tag.CheckableTag
            key={choice.code}
            checked={value === choice.text}
            onChange={() => onChange(choice.text, choice.id)}
            style={{ fontSize: 16, padding: '8px 16px', borderRadius: 20 }}
          >
            {choice.text}
          </Tag.CheckableTag>
        ))}
      </Flex>
      <Input
        size="large"
        value={value}
        maxLength={200}
        placeholder={t('checkin.purpose.placeholder')}
        aria-label={t('checkin.purpose')}
        // Free text is a purpose of its own: it no longer belongs to a lookup item.
        onChange={(e) => onChange(e.target.value, null)}
      />
    </Flex>
  );
}

/** Step 5: host typeahead (recent hosts first when empty) and the purpose of the visit. */
export function HostStep({ state, patch, lockHost }: StepProps) {
  const t = useLabels();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setDebounced(search.trim()), 250);
    return () => clearTimeout(id);
  }, [search]);
  const employees = useEmployees(debounced, !lockHost);
  const { wide } = useCheckinLayout();

  return (
    <div
      style={{
        // From 768 px: host search + list on the left, purpose on the right (no scrolling past the
        // host list to reach the purpose). A phone keeps the original single column.
        display: 'grid',
        gridTemplateColumns: wide && !lockHost ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)',
        columnGap: 32,
        rowGap: 16,
        alignItems: 'start',
        maxWidth: wide && !lockHost ? undefined : 640,
        margin: '0 auto',
        width: '100%',
      }}
    >
      {lockHost && state.host ? (
        <Alert
          type="success"
          showIcon
          title={t('inv.arrive.hostFixed', { name: state.host.name })}
        />
      ) : (
        <Flex vertical gap={16}>
          <Typography.Title level={3} style={{ margin: 0 }}>
            {t('checkin.host.title')}
          </Typography.Title>
          <Input
            size="large"
            allowClear
            prefix={<SearchOutlined />}
            placeholder={t('checkin.host.search')}
            aria-label={t('checkin.host.search')}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Flex vertical gap={8} aria-live="polite">
            {employees.isLoading && <Skeleton active paragraph={{ rows: 3 }} />}
            {employees.data?.length === 0 && <Alert type="info" title={t('checkin.host.none')} />}
            {employees.data?.map((e) => {
              const selected = state.host?.id === e.id;
              return (
                <button
                  key={e.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => patch({ host: e satisfies HostChoice })}
                  style={{
                    minHeight: 64,
                    textAlign: 'left',
                    padding: '8px 16px',
                    borderRadius: 12,
                    cursor: 'pointer',
                    border: selected ? '3px solid #1d4ed8' : '2px solid #d9d9d9',
                    background: selected ? 'rgba(29,78,216,0.08)' : 'transparent',
                    color: 'inherit',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <VisitorAvatar fileId={null} name={e.name} size={44} />
                  <span style={{ flex: 1 }}>
                    <strong style={{ fontSize: 18 }}>{e.name}</strong>
                    <br />
                    <span style={{ opacity: 0.7 }}>{e.department ?? e.code}</span>
                  </span>
                  {selected && <CheckCircleFilled style={{ color: '#1d4ed8', fontSize: 24 }} />}
                </button>
              );
            })}
          </Flex>
          {state.host && !employees.data?.some((e) => e.id === state.host?.id) && (
            <Alert
              type="success"
              showIcon
              title={t('checkin.host.selected', { name: state.host.name })}
            />
          )}
        </Flex>
      )}
      <Flex vertical gap={16}>
        <Typography.Title level={wide ? 3 : 4} style={{ margin: 0 }}>
          {t('checkin.purpose')}
        </Typography.Title>
        <PurposePicker
          value={state.purpose}
          onChange={(purpose, purposeItemId) => patch({ purpose, purposeItemId })}
        />
      </Flex>
    </div>
  );
}

/* --------------------------------------------------------------------------------- review -- */

/** The identifier as shown on the review screen (ID numbers masked to the last 4). */
function reviewIdentifier(cfg: VisitorIdentifierConfig, state: CheckInState): string {
  const n = normalizeVisitorIdentifier(cfg, state.identifier);
  return n.ok ? maskVisitorIdentifier(cfg.type, n.value) : state.identifier;
}

/**
 * The consent card: the form version's consent text, with the guard's tick box when
 * `visit.consentCheckbox` is on. Off (the default), it is a privacy notice: continuing counts as
 * accepting it, and the visit still records which notice was shown and when.
 */
function ConsentCard({
  state,
  patch,
  type,
}: Pick<StepProps, 'state' | 'patch'> & { type: VisitorType }) {
  const t = useLabels();
  const { consentCheckbox } = useConfig();
  return (
    <Card
      styles={{ body: { padding: 16 } }}
      title={t(consentCheckbox ? 'checkin.consent.title' : 'checkin.notice.title')}
    >
      <Typography.Paragraph
        style={{
          whiteSpace: 'pre-wrap',
          fontSize: 16,
          marginBottom: consentCheckbox ? undefined : 0,
        }}
      >
        {type.form.definition.consentText}
      </Typography.Paragraph>
      {consentCheckbox && (
        <Checkbox
          className="eg-big-check"
          checked={state.consent}
          onChange={(e) => patch({ consent: e.target.checked })}
          style={{ fontSize: 20, alignItems: 'center' }}
        >
          <span style={{ fontSize: 20, fontWeight: 600 }}>{t('checkin.consent.agree')}</span>
        </Checkbox>
      )}
    </Card>
  );
}

/** A flow step CONSENT placed away from the review: the consent on a screen of its own. */
export function ConsentStep({ state, patch, type }: StepProps) {
  const t = useLabels();
  const { wide } = useCheckinLayout();
  if (!type) return null;
  return (
    <Flex vertical gap={16} style={{ maxWidth: wide ? 820 : 680, margin: '0 auto', width: '100%' }}>
      <Typography.Title level={3} style={{ margin: 0 }}>
        {t('checkin.consent.title')}
      </Typography.Title>
      <ConsentCard state={state} patch={patch} type={type} />
    </Flex>
  );
}

/**
 * The last screen: summary, purpose, and (by default) the consent card. When the details no
 * longer pass (a show-if rule on the purpose revealed a required field) it says so and offers the
 * way back, instead of letting the server refuse the check-in.
 */
export function ReviewStep({
  state,
  patch,
  type,
  cfg,
  context,
  consentOnReview = true,
  onFixDetails,
}: StepProps & { consentOnReview?: boolean; onFixDetails?: () => void }) {
  const t = useLabels();
  const { wide } = useCheckinLayout();
  if (!type) return null;
  const detailsOk = validateCustomData(type.form.definition, state.customData, context).ok;
  const answers = type.form.definition.fields.filter((f) => {
    const v = state.customData[f.key];
    return v !== undefined && v !== '' && v !== null;
  });
  return (
    <Flex
      vertical
      gap={16}
      style={{ maxWidth: wide ? undefined : 680, margin: '0 auto', width: '100%' }}
    >
      <Typography.Title level={3} style={{ margin: 0 }}>
        {t('checkin.review.title')}
      </Typography.Title>
      {/* From 768 px: photo + details on the left, purpose + consent on the right. */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: wide ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)',
          gap: 24,
          alignItems: 'start',
        }}
      >
        <Card styles={{ body: { padding: 16 } }}>
          <Flex gap={16} align="flex-start">
            <VisitorAvatar
              fileId={state.photoFileId}
              name={state.fullName}
              size={wide ? 140 : 88}
              shape="square"
            />
            <Descriptions
              column={1}
              size="small"
              style={{ flex: 1 }}
              styles={{ label: { width: 110 } }}
            >
              <Descriptions.Item label={t('checkin.name')}>
                <strong style={{ fontSize: 18 }}>{state.fullName}</strong>
              </Descriptions.Item>
              {cfg.type !== 'MOBILE' && (
                <Descriptions.Item label={cfg.label}>
                  {reviewIdentifier(cfg, state)}
                </Descriptions.Item>
              )}
              <Descriptions.Item label={t('checkin.mobile')}>
                {contactMobileText(state)}
              </Descriptions.Item>
              <Descriptions.Item label={t('checkin.type')}>
                <TypeTag type={type} />
              </Descriptions.Item>
              <Descriptions.Item label={t('checkin.host')}>{state.host?.name}</Descriptions.Item>
              {answers.map((f) => (
                <Descriptions.Item key={f.key} label={f.label}>
                  {typeof state.customData[f.key] === 'boolean'
                    ? state.customData[f.key]
                      ? t('common.yes')
                      : t('common.no')
                    : String(state.customData[f.key])}
                </Descriptions.Item>
              ))}
            </Descriptions>
          </Flex>
        </Card>
        <Flex vertical gap={16}>
          <div>
            <Typography.Text strong>{t('checkin.purpose')}</Typography.Text>
            <PurposePicker
              value={state.purpose}
              onChange={(purpose, purposeItemId) => patch({ purpose, purposeItemId })}
            />
          </div>
          {!detailsOk && (
            <Alert
              type="warning"
              showIcon
              title={t('checkin.review.detailsNeeded')}
              action={
                onFixDetails && (
                  <Button size="large" onClick={onFixDetails}>
                    {t('checkin.review.fixDetails')}
                  </Button>
                )
              }
            />
          )}
          {consentOnReview && <ConsentCard state={state} patch={patch} type={type} />}
        </Flex>
      </div>
    </Flex>
  );
}
