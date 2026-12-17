/**
 * @file pages/guard/CheckInPage.tsx
 * @module web/pages/guard
 *
 * Guard check-in: a stepper that registers an arriving visitor with the fewest taps
 * (SYSTEM_DESIGN §9.1): mobile → type → photo → details → host + purpose → review and consent →
 * submit. A repeat visitor takes the "Same as last time" shortcut straight to the review screen
 * (about 3 taps after the number). The result opens `/guard/visit/:id`, which shows the badge or
 * the waiting-for-host screen.
 *
 * Config: the visitor types and their published forms (`GET /visitor-types`) drive the type
 * cards, the photo requirement, the DynamicForm and the consent text. The form version is sent
 * back so the API can refuse a stale form (409 FORM_OUTDATED), in which case the page reloads the
 * types and returns to the details step.
 * Governing permission: visit.checkin (route).
 */
import { useState } from 'react';
import { Alert, Button, Flex, Progress, Skeleton, theme, Typography } from 'antd';
import { ArrowLeftOutlined, ArrowRightOutlined, CheckOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { DEFAULT_VISITOR_IDENTIFIER, type VisitorType } from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import {
  useCreateVisit,
  useUploadPhoto,
  useVisitorIdentifierConfig,
  useVisitorTypes,
} from '@/api/visits';
import { useLabel, useLabels } from '@/i18n/labels';
import { initialCustomData } from '@/lib/customData';
import { useIsMobile } from '@/lib/useMediaQuery';
import {
  buildCreateVisit,
  canProceed,
  EMPTY_CHECKIN,
  nextStep,
  quickNext,
  prevStep,
  STEP_ORDER,
  type CheckInState,
} from './checkin/checkinFlow';
import { PhotoCapture } from './checkin/PhotoCapture';
import {
  DetailsStep,
  HostStep,
  MobileStep,
  ReviewStep,
  TypeStep,
  type StepProps,
} from './checkin/steps';
import { VisitorAvatar } from '@/components/VisitorAvatar';

const STEP_LABEL = {
  mobile: 'checkin.step.mobile',
  type: 'checkin.step.type',
  photo: 'checkin.step.photo',
  details: 'checkin.step.details',
  host: 'checkin.step.host',
  review: 'checkin.step.review',
} as const;

/** Photo step: reuse the stored photo of a repeat visitor, or take a new one. */
function PhotoStep({
  state,
  patch,
  type,
  onDone,
}: StepProps & { onDone: (photoFileId?: string) => void }) {
  const t = useLabels();
  const upload = useUploadPhoto();
  const [retaking, setRetaking] = useState(!state.photoFileId);

  if (!retaking && state.photoFileId) {
    return (
      <Flex vertical align="center" gap={16}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {t('photo.existing')}
        </Typography.Title>
        <VisitorAvatar fileId={state.photoFileId} name={state.fullName} size={240} shape="square" />
        <Flex gap={12} wrap justify="center">
          <Button
            size="large"
            style={{ minHeight: 64, minWidth: 140 }}
            onClick={() => setRetaking(true)}
          >
            {t('photo.retake')}
          </Button>
          <Button
            type="primary"
            size="large"
            style={{ minHeight: 64, minWidth: 200 }}
            onClick={() => onDone()}
          >
            {t('photo.keep')}
          </Button>
        </Flex>
      </Flex>
    );
  }
  return (
    <Flex vertical align="center" gap={12}>
      <Typography.Title level={3} style={{ margin: 0 }}>
        {t('checkin.photo.title')}
      </Typography.Title>
      <Typography.Text type="secondary">
        {type?.photoRequired ? t('checkin.photo.required') : t('checkin.photo.optional')}
      </Typography.Text>
      <PhotoCapture
        uploading={upload.isPending}
        error={upload.isError ? t(errorLabelKey(upload.error)) : undefined}
        onAccept={(blob) =>
          upload.mutate(blob, {
            onSuccess: ({ id }) => {
              patch({ photoFileId: id });
              onDone(id);
            },
          })
        }
      />
    </Flex>
  );
}

/** The check-in page. */
export default function CheckInPage() {
  const t = useLabels();
  const mobile = useIsMobile();
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const typesQuery = useVisitorTypes();
  const identifierQuery = useVisitorIdentifierConfig();
  // Until (or unless) the setting loads, fall back to the original mobile-number behaviour.
  const cfg = identifierQuery.data ?? DEFAULT_VISITOR_IDENTIFIER;
  const create = useCreateVisit();
  const [state, setState] = useState<CheckInState>(EMPTY_CHECKIN);
  const [showErrors, setShowErrors] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const types: readonly VisitorType[] = typesQuery.data ?? [];
  const type = types.find((x) => x.id === state.typeId);
  const patch = (changes: Partial<CheckInState>) => setState((s) => ({ ...s, ...changes }));
  const go = (step: CheckInState['step']) => {
    setShowErrors(false);
    setState((s) => ({ ...s, step }));
  };

  const stepIndex = STEP_ORDER.indexOf(state.step);
  const ok = canProceed(state, type, cfg);
  const defaultPurpose = useLabel('purpose.meeting');

  const next = () => {
    if (!ok) {
      // Details / host show what is missing; other steps keep Next disabled instead.
      setShowErrors(true);
      return;
    }
    // After the repeat-visitor shortcut, skip the steps that are already filled in.
    go(state.quick && state.step !== 'mobile' ? quickNext(state, type, cfg) : nextStep(state.step));
  };

  const pickType = (picked: VisitorType) => {
    const previous = state.lookup?.visitor?.lastCustomData[picked.code];
    setState((s) => ({
      ...s,
      typeId: picked.id,
      customData: initialCustomData(picked.form.definition, previous),
      step: nextStep('type'),
    }));
  };

  const submit = () => {
    if (!type) return;
    setNotice(null);
    create.mutate(buildCreateVisit(state, type, cfg), {
      onSuccess: (visit) => {
        void navigate(`/guard/visit/${visit.id}`, { replace: true });
      },
      onError: (error) => {
        if (error instanceof ApiRequestError && error.code === 'FORM_OUTDATED') {
          // The admin published a newer form while this guard was typing: reload and re-check.
          void qc.invalidateQueries({ queryKey: ['visitor-types'] });
          setNotice(t('checkin.formOutdated'));
          go('details');
        } else if (
          error instanceof ApiRequestError &&
          (error.code === 'IDENTIFIER_INVALID' || error.code === 'IDENTIFIER_REQUIRED')
        ) {
          // The server re-normalises the identifier; show its message on the first screen.
          go('mobile');
        } else if (error instanceof ApiRequestError && error.code === 'VALIDATION_FAILED') {
          // A bad custom answer comes back as customData.<key>: show the form with its errors.
          const paths = Array.isArray(error.details)
            ? (error.details as { path?: string }[]).map((d) => d.path ?? '')
            : [];
          if (paths.some((p) => p.startsWith('customData'))) {
            setShowErrors(true);
            setState((s) => ({ ...s, step: 'details' }));
          }
        }
      },
    });
  };

  if (typesQuery.isLoading || identifierQuery.isLoading) {
    return (
      <div style={{ maxWidth: 720, margin: '0 auto' }}>
        <Skeleton active paragraph={{ rows: 6 }} />
      </div>
    );
  }
  if (typesQuery.isError) {
    return (
      <Alert
        type="error"
        showIcon
        title={t(errorLabelKey(typesQuery.error))}
        action={<Button onClick={() => void typesQuery.refetch()}>{t('common.retry')}</Button>}
      />
    );
  }

  const common: StepProps = { state, patch, type, types, cfg };
  const showNext = state.step !== 'mobile' && state.step !== 'review' && state.step !== 'type';
  const photoSkippable =
    state.step === 'photo' && !state.photoFileId && type && !type.photoRequired;

  return (
    <div style={{ maxWidth: 900, margin: '0 auto' }}>
      <Flex align="center" gap={16} style={{ marginBottom: 20 }}>
        <Typography.Text strong style={{ fontSize: 18, whiteSpace: 'nowrap' }}>
          {t('checkin.stepOf', { n: stepIndex + 1, total: STEP_ORDER.length })} ·{' '}
          {state.step === 'mobile' ? cfg.label : t(STEP_LABEL[state.step])}
        </Typography.Text>
        <Progress
          percent={Math.round(((stepIndex + 1) / STEP_ORDER.length) * 100)}
          showInfo={false}
          style={{ flex: 1, margin: 0 }}
          aria-label={t('checkin.step.progress')}
        />
      </Flex>

      {notice && (
        <Alert
          type="warning"
          showIcon
          title={notice}
          style={{ marginBottom: 16 }}
          closable
          onClose={() => setNotice(null)}
        />
      )}

      {state.step === 'mobile' && (
        <MobileStep
          {...common}
          onContinue={() => go('type')}
          onQuick={(prefilled) =>
            setState({
              ...prefilled,
              purpose: prefilled.purpose || defaultPurpose,
              quick: true,
              step: quickNext(
                prefilled,
                types.find((x) => x.id === prefilled.typeId),
                cfg,
              ),
            })
          }
        />
      )}
      {state.step === 'type' && <TypeStep {...common} onPick={pickType} />}
      {state.step === 'photo' && (
        <PhotoStep
          {...common}
          onDone={(photoFileId) =>
            go(
              state.quick
                ? quickNext({ ...state, photoFileId: photoFileId ?? state.photoFileId }, type, cfg)
                : 'details',
            )
          }
        />
      )}
      {state.step === 'details' && <DetailsStep {...common} showErrors={showErrors} />}
      {state.step === 'host' && <HostStep {...common} />}
      {state.step === 'review' && <ReviewStep {...common} />}

      {create.isError &&
        !(create.error instanceof ApiRequestError && create.error.code === 'FORM_OUTDATED') && (
          <Alert
            type="error"
            showIcon
            title={t(errorLabelKey(create.error))}
            style={{ marginTop: 16 }}
          />
        )}

      {/* Sticky action bar. On a phone it has a solid background (the form scrolls under it, never
          through it), the primary button takes the remaining width and the bottom safe-area is kept. */}
      <Flex
        justify="space-between"
        gap={12}
        style={{
          marginTop: mobile ? 16 : 28,
          position: 'sticky',
          bottom: 0,
          padding: mobile ? '10px 0 max(10px, env(safe-area-inset-bottom))' : '12px 0',
          background: mobile ? token.colorBgLayout : 'inherit',
          borderTop: mobile
            ? `${token.lineWidth}px solid ${token.colorBorderSecondary}`
            : undefined,
          zIndex: 5,
        }}
      >
        <Button
          size="large"
          icon={<ArrowLeftOutlined />}
          style={{ minHeight: 64, minWidth: mobile ? 96 : 140 }}
          onClick={() => go(state.step === 'mobile' ? 'mobile' : prevStep(state.step))}
          disabled={state.step === 'mobile'}
        >
          {t('common.back')}
        </Button>
        {state.step === 'mobile' && (
          <Button
            type="primary"
            size="large"
            style={{
              minHeight: 64,
              minWidth: mobile ? 0 : 200,
              flex: mobile ? 1 : undefined,
              fontSize: 20,
            }}
            disabled={!ok}
            onClick={next}
          >
            {t('common.next')} <ArrowRightOutlined />
          </Button>
        )}
        {showNext && state.step !== 'photo' && (
          <Button
            type="primary"
            size="large"
            style={{
              minHeight: 64,
              minWidth: mobile ? 0 : 200,
              flex: mobile ? 1 : undefined,
              fontSize: 20,
            }}
            onClick={next}
          >
            {t('common.next')} <ArrowRightOutlined />
          </Button>
        )}
        {photoSkippable && (
          <Button
            size="large"
            style={{ minHeight: 64, minWidth: mobile ? 0 : 160, flex: mobile ? 1 : undefined }}
            onClick={next}
          >
            {t('photo.skip')}
          </Button>
        )}
        {state.step === 'review' && (
          <Button
            type="primary"
            size="large"
            icon={<CheckOutlined />}
            loading={create.isPending}
            disabled={!ok}
            style={{
              minHeight: 72,
              minWidth: mobile ? 0 : 240,
              flex: mobile ? 1 : undefined,
              fontSize: 24,
            }}
            onClick={submit}
          >
            {t('checkin.submit')}
          </Button>
        )}
      </Flex>
    </div>
  );
}
