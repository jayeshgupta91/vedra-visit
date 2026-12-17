/**
 * @file pages/guard/checkin/steps.tsx
 * @module web/pages/guard/checkin
 *
 * The screens (steps) of the guard check-in stepper: mobile + lookup, visitor type, photo,
 * details (name + the type's DynamicForm), host + purpose, review + consent. Each step is a pure
 * view over `CheckInState` plus callbacks; the orchestration (what happens on Next, upload,
 * submit) is in CheckInPage.tsx and the rules in checkinFlow.ts.
 * Governing permission: visit.checkin. Config: visitor types and their forms (`/visitor-types`).
 */
import { useEffect, useState } from 'react';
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
  type VisitorIdentifierConfig,
  type VisitorLookupResponse,
  type VisitorType,
} from '@entrygate/shared';
import { errorLabelKey } from '@/api/errors';
import { useEmployees, useVisitorLookup } from '@/api/visits';
import { DynamicForm } from '@/components/DynamicForm';
import { TypeTag } from '@/components/VisitTags';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { useLabels } from '@/i18n/labels';
import { validateCustomData } from '@/lib/customData';
import { formatDate } from '@/lib/format';
import {
  canQuickCheckIn,
  identifierInputProps,
  isValidMobile,
  prefillFromLookup,
  type CheckInState,
  type HostChoice,
} from './checkinFlow';

/** Common props of all steps. */
export interface StepProps {
  state: CheckInState;
  patch: (changes: Partial<CheckInState>) => void;
  type: VisitorType | undefined;
  types: readonly VisitorType[];
  /** The tenant's visitor-identifier setting (what the first screen asks for). */
  cfg: VisitorIdentifierConfig;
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
 */
export function MobileStep({
  state,
  patch,
  types,
  cfg,
  onQuick,
  onContinue,
}: StepProps & { onQuick: (next: CheckInState) => void; onContinue: () => void }) {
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
      patch(prefillFromLookup(state, data, types));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `patch`/`state` change every render; the lookup result is the trigger.
  }, [data, complete]);

  const visitor = data?.visitor ?? null;
  const quickReady = !!data && canQuickCheckIn(prefillFromLookup(state, data, types), types);

  return (
    <Flex vertical align="center" gap={20}>
      {/* One real input for every identifier type, using the device keyboard (tel pad for mobile). */}
      <IdentifierInput
        cfg={cfg}
        value={state.identifier}
        onChange={(identifier) => {
          if (cfg.type !== 'MOBILE') {
            patch({ identifier });
            return;
          }
          // For MOBILE the identifier is also the contact number: keep the canonical 10 digits.
          const n = normalizeVisitorIdentifier(cfg, identifier);
          patch({ identifier, mobile: n.ok ? n.value : identifier.replace(/\D/g, '') });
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
        {data && data.watchlist !== 'BLOCK' && visitor && (
          <RepeatVisitorCard
            visitor={visitor}
            quickReady={quickReady}
            onQuick={() => onQuick(prefillFromLookup(state, data, types))}
            onContinue={onContinue}
          />
        )}
        {data && data.watchlist !== 'BLOCK' && !visitor && (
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
                {type.requiresApproval ? t('checkin.type.needsApproval') : t('checkin.type.direct')}
                {type.photoRequired ? ` · ${t('checkin.type.photo')}` : ''}
              </span>
            </button>
          );
        })}
      </div>
    </Flex>
  );
}

/* --------------------------------------------------------------------------------- details -- */

/** Step 4: visitor's name + the dynamic form of the chosen type. Errors show after a failed Next. */
export function DetailsStep({
  state,
  patch,
  type,
  cfg,
  showErrors,
}: StepProps & { showErrors: boolean }) {
  const t = useLabels();
  if (!type) return null;
  const result = validateCustomData(type.form.definition, state.customData);
  const nameBad = showErrors && state.fullName.trim().length < 2;
  const mobileBad = showErrors && cfg.type !== 'MOBILE' && !isValidMobile(state.mobile);
  return (
    <Flex vertical style={{ maxWidth: 640, margin: '0 auto', width: '100%' }}>
      <Typography.Title level={3} style={{ marginTop: 0 }}>
        {t('checkin.details.title')} <TypeTag type={type} />
      </Typography.Title>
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
      {cfg.type !== 'MOBILE' && (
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
          <Input
            id="visitor-mobile"
            size="large"
            inputMode="numeric"
            autoComplete="off"
            maxLength={10}
            value={state.mobile}
            status={mobileBad ? 'error' : undefined}
            onChange={(e) => patch({ mobile: e.target.value.replace(/\D/g, '') })}
          />
          {mobileBad && (
            <Typography.Text type="danger" role="alert">
              {t('checkin.mobile.contact.error')}
            </Typography.Text>
          )}
        </div>
      )}
      <DynamicForm
        definition={type.form.definition}
        value={state.customData}
        onChange={(customData) => patch({ customData })}
        errors={showErrors && !result.ok ? result.errors : undefined}
      />
    </Flex>
  );
}

/* ----------------------------------------------------------------------------------- host -- */

const PURPOSES = [
  ['purpose.meeting', 'Meeting'],
  ['purpose.delivery', 'Delivery'],
  ['purpose.interview', 'Interview'],
  ['purpose.maintenance', 'Maintenance'],
  ['purpose.other', 'Other'],
] as const;

/** Quick purpose chips + free text, used on the host step and the review step. */
export function PurposePicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (purpose: string) => void;
}) {
  const t = useLabels();
  return (
    <Flex vertical gap={8}>
      <Flex gap={8} wrap>
        {PURPOSES.map(([key]) => {
          const text = t(key);
          return (
            <Tag.CheckableTag
              key={key}
              checked={value === text}
              onChange={() => onChange(text)}
              style={{ fontSize: 16, padding: '8px 16px', borderRadius: 20 }}
            >
              {text}
            </Tag.CheckableTag>
          );
        })}
      </Flex>
      <Input
        size="large"
        value={value}
        maxLength={200}
        placeholder={t('checkin.purpose.placeholder')}
        aria-label={t('checkin.purpose')}
        onChange={(e) => onChange(e.target.value)}
      />
    </Flex>
  );
}

/** Step 5: host typeahead (recent hosts first when empty) and the purpose of the visit. */
export function HostStep({ state, patch }: StepProps) {
  const t = useLabels();
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setDebounced(search.trim()), 250);
    return () => clearTimeout(id);
  }, [search]);
  const employees = useEmployees(debounced);

  return (
    <Flex vertical gap={16} style={{ maxWidth: 640, margin: '0 auto', width: '100%' }}>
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
      <Typography.Title level={4} style={{ marginBottom: 0 }}>
        {t('checkin.purpose')}
      </Typography.Title>
      <PurposePicker value={state.purpose} onChange={(purpose) => patch({ purpose })} />
    </Flex>
  );
}

/* --------------------------------------------------------------------------------- review -- */

/** The identifier as shown on the review screen (ID numbers masked to the last 4). */
function reviewIdentifier(cfg: VisitorIdentifierConfig, state: CheckInState): string {
  const n = normalizeVisitorIdentifier(cfg, state.identifier);
  return n.ok ? maskVisitorIdentifier(cfg.type, n.value) : state.identifier;
}

/** Step 6: summary, the form version's consent text and the consent checkbox. */
export function ReviewStep({ state, patch, type, cfg }: StepProps) {
  const t = useLabels();
  if (!type) return null;
  const answers = type.form.definition.fields.filter((f) => {
    const v = state.customData[f.key];
    return v !== undefined && v !== '' && v !== null;
  });
  return (
    <Flex vertical gap={16} style={{ maxWidth: 680, margin: '0 auto', width: '100%' }}>
      <Typography.Title level={3} style={{ margin: 0 }}>
        {t('checkin.review.title')}
      </Typography.Title>
      <Card styles={{ body: { padding: 16 } }}>
        <Flex gap={16} align="flex-start">
          <VisitorAvatar
            fileId={state.photoFileId}
            name={state.fullName}
            size={88}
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
            <Descriptions.Item label={t('checkin.mobile')}>{state.mobile}</Descriptions.Item>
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
      <div>
        <Typography.Text strong>{t('checkin.purpose')}</Typography.Text>
        <PurposePicker value={state.purpose} onChange={(purpose) => patch({ purpose })} />
      </div>
      <Card styles={{ body: { padding: 16 } }} title={t('checkin.consent.title')}>
        <Typography.Paragraph style={{ whiteSpace: 'pre-wrap', fontSize: 16 }}>
          {type.form.definition.consentText}
        </Typography.Paragraph>
        <Checkbox
          className="eg-big-check"
          checked={state.consent}
          onChange={(e) => patch({ consent: e.target.checked })}
          style={{ fontSize: 20, alignItems: 'center' }}
        >
          <span style={{ fontSize: 20, fontWeight: 600 }}>{t('checkin.consent.agree')}</span>
        </Checkbox>
      </Card>
    </Flex>
  );
}
