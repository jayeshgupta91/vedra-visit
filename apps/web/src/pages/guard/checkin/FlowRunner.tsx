/**
 * @file pages/guard/checkin/FlowRunner.tsx
 * @module web/pages/guard/checkin
 *
 * The `FlowRunner` (SYSTEM_DESIGN §5.6, §9): runs the configured check-in flow for the guard. It
 * loads the flow of this device (`GET /checkin-flow`, again once the visitor type is chosen),
 * plans the screens with `planSteps` (step `enabledIf` rules evaluated on the facts known so far)
 * and walks them with large Back / Next buttons and a progress bar. Behind the screens:
 *   - the visit context for `showIf` rules of form fields (type, site, gate, purpose) is passed to
 *     the form and to `buildCustomDataSchema`, so fields hidden here are dropped exactly as the
 *     server drops them (client = server parity);
 *   - the photo requirement is the visitor type's flag with the site/gate config override applied
 *     (what the API enforces), and the guard may skip the photo only when it is not required, or
 *     when the flow marks the step skippable (camera broken; the API then decides);
 *   - the chosen purpose carries its lookup item id (`purposeItemId`);
 *   - an unavailable flow (offline, older API) runs the built-in default flow: a check-in is never
 *     blocked by the flow lookup.
 *
 * Layout (CheckinLayout.tsx): a phone keeps one column; from 768 px the content is centred and
 * capped at 1240 px with two-column forms; from 1200 px the details / host / consent steps get a live
 * visitor summary card beside them (a slim strip on tablet portrait). The action bar stays inside
 * the step column so Back / Next sit under the content, not at the far edge of a wide monitor.
 * Governing permission: visit.checkin (route). Config: the flow, `visit.photoRequired` overrides,
 * the PURPOSE lookup list, `i18n.*`.
 */
import { useMemo, useState } from 'react';
import { Alert, Button, Card, Flex, Progress, theme, Typography } from 'antd';
import { ArrowLeftOutlined, ArrowRightOutlined, CheckOutlined } from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import {
  DEFAULT_CHECKIN_FLOW,
  type ExpectedVisit,
  type FormRuleContext,
  type VisitorIdentifierConfig,
  type VisitorType,
} from '@entrygate/shared';
import { useCheckinFlow } from '@/api/checkinFlow';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { useGates, useSelectedGate } from '@/api/gate';
import { useCreateVisit, useUploadPhoto } from '@/api/visits';
import { useAuth } from '@/auth/authContext';
import { VisitorAvatar } from '@/components/VisitorAvatar';
import { useConfig } from '@/config/appConfig';
import { effectiveVisitFlags } from '@/config/visitFlags';
import { SNAPSHOT_QUERY_KEY } from '@/config/queryKeys';
import { useSnapshot } from '@/config/snapshotStore';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';
import { initialCustomData } from '@/lib/customData';
import { useFormInProgress } from '@/pwa/busy';
import {
  buildCreateVisit,
  canProceed,
  EMPTY_CHECKIN,
  nextStep,
  prefillFromInvite,
  prevStep,
  quickNext,
  type CheckInState,
  type StepId,
} from './checkinFlow';
import { buildFlowRuleData, planSteps, settleStep } from './flowPlan';
import { VisitorSummary } from './CheckinLayout';
import { CHECKIN_MAX_WIDTH, SUMMARY_WIDTH, useCheckinLayout } from './useCheckinLayout';
import { InviteArrivalError } from './InviteArrivalError';
import { isInviteArrivalError } from './inviteErrors';
import { PhotoCapture } from './PhotoCapture';
import {
  ConsentStep,
  DetailsStep,
  HostStep,
  MobileStep,
  ReviewStep,
  TypeStep,
  usePurposeChoices,
  type StepProps,
} from './steps';

const STEP_LABEL: Record<StepId, LabelKey | null> = {
  mobile: null,
  type: 'checkin.step.type',
  photo: 'checkin.step.photo',
  details: 'checkin.step.details',
  host: 'checkin.step.host',
  consent: 'checkin.consent.title',
  review: 'checkin.step.review',
};

/** Photo step: reuse the stored photo of a repeat visitor, or take a new one. */
function PhotoStep({
  state,
  patch,
  photoRequired,
  onDone,
}: StepProps & { photoRequired: boolean; onDone: (photoFileId?: string) => void }) {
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
        {photoRequired ? t('checkin.photo.required') : t('checkin.photo.optional')}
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

/** Props of {@link FlowRunner}. */
export interface FlowRunnerProps {
  /** Active visitor types with their published forms. */
  types: readonly VisitorType[];
  /** The tenant's visitor-identifier setting (what the first screen asks for). */
  cfg: VisitorIdentifierConfig;
  /**
   * A pre-invited person (from the guard's expected list): the flow starts pre-filled from the
   * invite and the arrival is sent with `inviteVisitId` (ADR-038, ADR-039).
   */
  invite?: ExpectedVisit;
}

/** Runs the configured check-in flow. Remount (key) to start a fresh check-in. */
export function FlowRunner({ types, cfg, invite }: FlowRunnerProps) {
  const t = useLabels();
  const { mobile, wide, sidePane } = useCheckinLayout();
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const config = useConfig();
  const snapshot = useSnapshot();
  const { user } = useAuth();
  const gates = useGates();
  const { gateId } = useSelectedGate();
  const create = useCreateVisit();
  const purposes = usePurposeChoices();
  const [stored, setState] = useState<CheckInState>(() =>
    invite ? prefillFromInvite(invite, types, cfg) : EMPTY_CHECKIN,
  );
  const [showErrors, setShowErrors] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const type = types.find((x) => x.id === stored.typeId);
  const flowQuery = useCheckinFlow(stored.typeId);
  const flow = flowQuery.data?.definition ?? DEFAULT_CHECKIN_FLOW;

  // The facts show-if / enabledIf rules read: the same codes the API uses.
  const gate = gates.find((g) => g.id === gateId);
  const siteCode =
    user?.sites.find((s) => s.id === gate?.siteId)?.code ??
    (user?.sites.length === 1 ? user.sites[0]?.code : undefined) ??
    null;
  const gateCode = gate?.code ?? null;
  const context = useMemo<FormRuleContext>(
    () => ({
      visit: { typeCode: type?.code ?? null, siteCode, gateCode, purpose: stored.purpose || null },
    }),
    [type?.code, siteCode, gateCode, stored.purpose],
  );
  const flags = type ? effectiveVisitFlags(type, config) : null;
  const plan = useMemo(
    () =>
      planSteps(
        flow,
        buildFlowRuleData({
          typeCode: type?.code ?? null,
          siteCode,
          gateCode,
          purpose: stored.purpose,
          lookup: stored.lookup,
          configValues: snapshot?.values ?? {},
          effective: flags,
        }),
      ),
    // `flags` is derived from `type` and `config`; both are listed through their own inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [flow, type, siteCode, gateCode, stored.purpose, stored.lookup, snapshot, config],
  );
  const screens = plan.screens;
  // The plan can change under the guard (a type-specific flow arrives, a rule flips): never show a
  // screen that is no longer part of it. Derived at render, not stored by an effect.
  const state = screens.includes(stored.step)
    ? stored
    : { ...stored, step: settleStep(stored.step, screens) };
  const photoRequired = flags?.photoRequired ?? false;
  const rules = {
    consentOnReview: plan.consentOnReview,
    consentCheckbox: config.consentCheckbox,
    context,
    photoRequired,
    screens,
  };

  const patch = (changes: Partial<CheckInState>) => setState((s) => ({ ...s, ...changes }));
  const go = (step: StepId) => {
    setShowErrors(false);
    setState((s) => ({ ...s, step }));
  };

  // A check-in in progress (anything entered, or a submit under way) blocks an app update reload.
  useFormInProgress(stored !== EMPTY_CHECKIN || create.isPending);

  // A pre-invited person (MOBILE identifier) skips the identifier and type screens: Back on the first
  // remaining screen returns to the expected list instead of an empty identifier screen.
  const inviteSkipsIdentifier = !!invite && cfg.type === 'MOBILE' && !!type;
  const atInviteStart =
    inviteSkipsIdentifier && state.step === screens.find((x) => x !== 'mobile' && x !== 'type');

  const stepIndex = Math.max(0, screens.indexOf(state.step));
  const ok = canProceed(state, type, cfg, rules);
  const defaultPurpose = purposes.find((p) => p.code === 'MEETING') ?? purposes[0];

  const next = () => {
    if (!ok) {
      // Details / host show what is missing; other steps keep Next disabled instead.
      setShowErrors(true);
      return;
    }
    // After the repeat-visitor shortcut, skip the screens that are already filled in.
    go(
      state.quick && state.step !== 'mobile'
        ? quickNext(state, type, cfg, rules)
        : nextStep(state.step, screens),
    );
  };

  const pickType = (picked: VisitorType) => {
    const previous = state.lookup?.visitor?.lastCustomData[picked.code];
    setState((s) => ({
      ...s,
      typeId: picked.id,
      customData: initialCustomData(picked.form.definition, previous),
      step: nextStep('type', screens),
    }));
  };

  const submit = () => {
    if (!type) return;
    setNotice(null);
    const body = buildCreateVisit(state, type, cfg, context);
    create.mutate(invite ? { ...body, inviteVisitId: invite.visitId } : body, {
      onSuccess: (visit) => {
        void navigate(`/guard/visit/${visit.id}`, { replace: true });
      },
      onError: (error) => {
        if (!(error instanceof ApiRequestError)) return;
        if (error.code === 'FORM_OUTDATED') {
          // The admin published a newer form while this guard was typing: reload and re-check.
          void qc.invalidateQueries({ queryKey: ['visitor-types'] });
          setNotice(t('checkin.formOutdated'));
          go('details');
        } else if (error.code === 'IDENTIFIER_INVALID' || error.code === 'IDENTIFIER_REQUIRED') {
          // The server re-normalises the identifier; show its message on the first screen.
          go('mobile');
        } else if (error.code === 'MOBILE_REQUIRED') {
          // The server had no number on file after all (e.g. removed by retention): ask for one.
          patch({ knownMobile: null, mobile: '' });
          go('details');
          setShowErrors(true);
        } else if (error.code === 'PHOTO_REQUIRED') {
          // The flow let the guard skip a photo the site requires: back to the photo screen.
          go('photo');
        } else if (error.code === 'PURPOSE_NOT_FOUND') {
          // The admin switched that purpose off meanwhile: refresh the list and choose again.
          patch({ purposeItemId: null });
          void qc.invalidateQueries({ queryKey: SNAPSHOT_QUERY_KEY });
          go('host');
        } else if (error.code === 'VALIDATION_FAILED') {
          // A bad custom answer comes back as customData.<key>: show the form with its errors.
          const paths = Array.isArray(error.details)
            ? (error.details as { path?: string }[]).map((d) => d.path ?? '')
            : [];
          if (paths.some((p) => p.startsWith('customData'))) {
            go('details');
            setShowErrors(true);
          }
        }
      },
    });
  };

  const common: StepProps = { state, patch, type, types, cfg, context, lockHost: !!invite };
  const showNext = state.step !== 'mobile' && state.step !== 'review' && state.step !== 'type';
  const photoSkippable =
    state.step === 'photo' &&
    !state.photoFileId &&
    !!type &&
    (!photoRequired || plan.photoSkippable);
  const stepTitle =
    state.step === 'mobile' ? cfg.label : t(STEP_LABEL[state.step] ?? 'checkin.step.review');

  // The summary only helps once there is something to summarise and no other pane needs the room:
  // not on the identifier / type screens (nothing known yet), the photo screen (the camera needs
  // the width) or the review (it is the summary).
  const summaryStep = ['details', 'host', 'consent'].includes(state.step);
  const showPane = wide && sidePane && summaryStep;
  const showStrip = wide && !sidePane && summaryStep;

  return (
    <div style={{ maxWidth: wide ? CHECKIN_MAX_WIDTH : 900, margin: '0 auto' }}>
      {/* Step counter and progress bar in one bar, like the filter bars of the admin screens. */}
      <Flex
        align="center"
        gap={16}
        wrap={mobile}
        style={{
          marginBottom: 16,
          padding: mobile ? '10px 14px' : '12px 20px',
          background: token.colorBgContainer,
          border: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
          borderRadius: token.borderRadiusLG,
        }}
      >
        <Typography.Text strong style={{ fontSize: 18, whiteSpace: mobile ? 'normal' : 'nowrap' }}>
          {t('checkin.stepOf', { n: stepIndex + 1, total: screens.length })} · {stepTitle}
        </Typography.Text>
        <Progress
          percent={Math.round(((stepIndex + 1) / screens.length) * 100)}
          showInfo={false}
          style={{ flex: mobile ? '1 1 100%' : 1, margin: 0 }}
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

      {invite && (
        <Alert
          type="info"
          showIcon
          title={t('inv.arrive.prefilled')}
          description={invite.note ?? undefined}
          style={{ marginBottom: 16 }}
        />
      )}
      {showStrip && <VisitorSummary variant="strip" state={state} type={type} />}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: showPane ? `minmax(0, 1fr) ${SUMMARY_WIDTH}px` : 'minmax(0, 1fr)',
          columnGap: 24,
          alignItems: 'start',
        }}
      >
        <div style={{ minWidth: 0 }}>
          {/* The step sits on one surface, so the form does not float on the page background. */}
          <Card
            styles={{ body: { padding: mobile ? 16 : 24 } }}
            style={{ borderRadius: token.borderRadiusLG }}
          >
            {state.step === 'mobile' && (
              <MobileStep
                {...common}
                inviteMode={!!invite}
                onContinue={() => go(nextStep('mobile', screens))}
                onQuick={(prefilled) => {
                  const prefilledType = types.find((x) => x.id === prefilled.typeId);
                  setState({
                    ...prefilled,
                    purpose: prefilled.purpose || defaultPurpose?.text || '',
                    purposeItemId: prefilled.purposeItemId ?? defaultPurpose?.id ?? null,
                    quick: true,
                    step: quickNext(prefilled, prefilledType, cfg, {
                      ...rules,
                      photoRequired: prefilledType
                        ? effectiveVisitFlags(prefilledType, config).photoRequired
                        : false,
                    }),
                  });
                }}
              />
            )}
            {state.step === 'type' && <TypeStep {...common} onPick={pickType} />}
            {state.step === 'photo' && (
              <PhotoStep
                {...common}
                photoRequired={photoRequired}
                onDone={(photoFileId) =>
                  go(
                    state.quick
                      ? quickNext(
                          { ...state, photoFileId: photoFileId ?? state.photoFileId },
                          type,
                          cfg,
                          rules,
                        )
                      : nextStep('photo', screens),
                  )
                }
              />
            )}
            {state.step === 'details' && <DetailsStep {...common} showErrors={showErrors} />}
            {state.step === 'host' && <HostStep {...common} />}
            {state.step === 'consent' && <ConsentStep {...common} />}
            {state.step === 'review' && (
              <ReviewStep
                {...common}
                consentOnReview={plan.consentOnReview}
                onFixDetails={() => go('details')}
              />
            )}
          </Card>

          {create.isError && isInviteArrivalError(create.error) && (
            <InviteArrivalError error={create.error} />
          )}
          {create.isError &&
            !isInviteArrivalError(create.error) &&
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
              background: token.colorBgLayout,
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
              onClick={() =>
                atInviteStart
                  ? void navigate('/guard/expected')
                  : go(state.step === 'mobile' ? 'mobile' : prevStep(state.step, screens))
              }
              disabled={state.step === 'mobile' && !atInviteStart}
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
                disabled={state.step === 'consent' && !ok}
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
                onClick={() => go(nextStep('photo', screens))}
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
        {showPane && (
          <aside style={{ position: 'sticky', top: 16 }}>
            <VisitorSummary variant="card" state={state} type={type} />
          </aside>
        )}
      </div>
    </div>
  );
}
