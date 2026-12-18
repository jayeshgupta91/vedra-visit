/**
 * @file features/admin7/PresetsTab.tsx
 * @module web/features/admin7
 *
 * Config Studio "Presets & import / export" tab (ROADMAP Step 7, SYSTEM_DESIGN §5.10, ADR-034):
 *   - Presets (office, factory, hospital): "Preview changes" runs a DRY RUN and shows exactly what
 *     would be created or changed; only then can the admin apply. Applying is one transaction on
 *     the server (all or nothing) and is audited as CONFIG.PRESET_APPLIED.
 *   - Export: downloads the organisation's configuration as one JSON file (no visitors, no
 *     secrets; audited CONFIG.BUNDLE_EXPORTED).
 *   - Import: choose such a file, preview the plan, then apply. Import only creates and updates; it
 *     NEVER deletes anything (said on screen). BUNDLE_INVALID lists the file's issues and
 *     BUNDLE_REFERENCE_MISSING says what is missing; the offline / server errors use the plain
 *     messages. Governing permission: config.manage (route + API).
 */
import { useRef, useState } from 'react';
import { Alert, Button, Card, Col, Flex, Modal, Row, Skeleton, Tag, Typography } from 'antd';
import { DownloadOutlined, UploadOutlined } from '@ant-design/icons';
import type { BundleImportResult } from '@entrygate/shared';
import { downloadConfigBundle, useApplyPreset, useImportBundle, usePresets } from '@/api/admin7';
import { errorLabelKey } from '@/api/errors';
import { EmptyState } from '@/components/EmptyState';
import { ErrorState } from '@/components/ErrorState';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { todayIso } from '@/lib/format';
import { BundlePlanView } from './BundlePlanView';
import { bundleProblem, exportFileName, isNoop, parseBundleText } from './bundleModel';

/** What the open plan modal is about. */
type Source =
  | { kind: 'preset'; code: string; name: string }
  | { kind: 'file'; fileName: string; bundle: unknown };

/** Readable bundle error (or the generic plain-language message). */
function ProblemAlert({ error }: { error: unknown }) {
  const t = useLabels();
  const problem = bundleProblem(error);
  if (!problem) return <Alert type="error" showIcon title={t(errorLabelKey(error))} />;
  return (
    <Alert
      type="error"
      showIcon
      title={t(
        problem.code === 'BUNDLE_INVALID' ? 'a7.bundle.invalid' : 'a7.bundle.referenceMissing',
      )}
      description={
        <Flex vertical gap={4}>
          <Typography.Text type="secondary">
            {t(
              problem.code === 'BUNDLE_INVALID'
                ? 'a7.bundle.invalidHelp'
                : 'a7.bundle.referenceHelp',
            )}
          </Typography.Text>
          {problem.lines.length > 0 && (
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {problem.lines.map((l, i) => (
                <li key={`${i}-${l}`} style={{ overflowWrap: 'anywhere' }}>
                  {l}
                </li>
              ))}
            </ul>
          )}
          {problem.more > 0 && <span>{t('a7.bundle.more', { n: problem.more })}</span>}
          {problem.lines.length === 0 && <span>{problem.message}</span>}
        </Flex>
      }
    />
  );
}

/** The presets and import / export tab. */
export default function PresetsTab() {
  const t = useLabels();
  const presets = usePresets();
  const applyPreset = useApplyPreset();
  const importBundle = useImportBundle();
  const fileInput = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [plan, setPlan] = useState<BundleImportResult | null>(null);
  const [planError, setPlanError] = useState<unknown>(null);
  const [outcome, setOutcome] = useState<BundleImportResult | null>(null);
  const [fileError, setFileError] = useState<LabelKey | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<unknown>(null);
  const busy = applyPreset.isPending || importBundle.isPending;

  /** Runs the dry run for a source and opens the plan. */
  const preview = (next: Source) => {
    setOutcome(null);
    setPlanError(null);
    setPlan(null);
    setSource(next);
    const handlers = {
      onSuccess: (r: BundleImportResult) => setPlan(r),
      onError: (e: unknown) => setPlanError(e),
    };
    if (next.kind === 'preset') applyPreset.mutate({ code: next.code, dryRun: true }, handlers);
    else importBundle.mutate({ bundle: next.bundle, dryRun: true }, handlers);
  };

  /** Applies for real after the admin reviewed the plan. */
  const apply = () => {
    if (!source) return;
    setPlanError(null);
    const handlers = {
      onSuccess: (r: BundleImportResult) => {
        setOutcome(r);
        setSource(null);
        setPlan(null);
      },
      onError: (e: unknown) => setPlanError(e),
    };
    if (source.kind === 'preset')
      applyPreset.mutate({ code: source.code, dryRun: false }, handlers);
    else importBundle.mutate({ bundle: source.bundle, dryRun: false }, handlers);
  };

  const close = () => {
    setSource(null);
    setPlan(null);
    setPlanError(null);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setFileError(null);
    setOutcome(null);
    const parsed = parseBundleText(await file.text(), file.size);
    if (!parsed.ok) {
      setFileError(
        parsed.reason === 'TOO_LARGE'
          ? 'a7.bundle.file.tooLarge'
          : parsed.reason === 'NOT_JSON'
            ? 'a7.bundle.file.notJson'
            : 'a7.bundle.file.notObject',
      );
      return;
    }
    preview({ kind: 'file', fileName: file.name, bundle: parsed.bundle });
  };

  const doExport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await downloadConfigBundle(exportFileName(todayIso()));
    } catch (e) {
      setExportError(e);
    } finally {
      setExporting(false);
    }
  };

  const title =
    source?.kind === 'preset'
      ? t('a7.bundle.planTitlePreset', { name: source.name })
      : t('a7.bundle.planTitleFile', { name: source?.fileName ?? '' });

  return (
    <div>
      <Typography.Paragraph type="secondary">{t('a7.bundle.intro')}</Typography.Paragraph>

      {outcome && (
        <Alert
          style={{ marginBottom: 16 }}
          type="success"
          showIcon
          closable
          onClose={() => setOutcome(null)}
          title={t('a7.bundle.applied', {
            created: outcome.counts.create,
            updated: outcome.counts.update,
          })}
          description={
            outcome.warnings.length > 0
              ? t('a7.plan.warnings', { n: outcome.warnings.length })
              : undefined
          }
        />
      )}

      <Typography.Title level={4}>{t('a7.bundle.presetsTitle')}</Typography.Title>
      <Typography.Paragraph type="secondary">{t('a7.bundle.presetsHelp')}</Typography.Paragraph>
      {presets.isLoading && <Skeleton active paragraph={{ rows: 4 }} />}
      {presets.isError && (
        <ErrorState
          error={presets.error}
          retrying={presets.isFetching}
          onRetry={() => void presets.refetch()}
        />
      )}
      {presets.data && presets.data.length === 0 && (
        <EmptyState title={t('a7.bundle.presetsEmpty')} />
      )}
      <Row gutter={[16, 16]}>
        {(presets.data ?? []).map((p) => (
          <Col key={p.code} xs={24} md={12} xl={8}>
            <Card size="small" title={p.name} style={{ height: '100%' }}>
              <Flex vertical gap={8}>
                <Typography.Text>{p.description}</Typography.Text>
                {p.visitorTypes.length > 0 && (
                  <Flex gap={4} wrap>
                    {p.visitorTypes.map((v) => (
                      <Tag key={v}>{v}</Tag>
                    ))}
                  </Flex>
                )}
                <Button
                  type="primary"
                  size="large"
                  style={{ alignSelf: 'flex-start' }}
                  loading={busy && source?.kind === 'preset' && source.code === p.code}
                  onClick={() => preview({ kind: 'preset', code: p.code, name: p.name })}
                >
                  {t('a7.bundle.preview')}
                </Button>
              </Flex>
            </Card>
          </Col>
        ))}
      </Row>

      <Typography.Title level={4} style={{ marginTop: 32 }}>
        {t('a7.bundle.exportTitle')}
      </Typography.Title>
      <Typography.Paragraph type="secondary">{t('a7.bundle.exportHelp')}</Typography.Paragraph>
      {exportError !== null && (
        <Alert
          style={{ marginBottom: 12 }}
          type="error"
          showIcon
          title={t(errorLabelKey(exportError))}
        />
      )}
      <Button
        size="large"
        icon={<DownloadOutlined />}
        loading={exporting}
        onClick={() => void doExport()}
      >
        {t('a7.bundle.exportBtn')}
      </Button>

      <Typography.Title level={4} style={{ marginTop: 32 }}>
        {t('a7.bundle.importTitle')}
      </Typography.Title>
      <Alert
        style={{ marginBottom: 12 }}
        type="info"
        showIcon
        title={t('a7.bundle.neverDeletes')}
      />
      <Typography.Paragraph type="secondary">{t('a7.bundle.importHelp')}</Typography.Paragraph>
      {fileError && (
        <Alert style={{ marginBottom: 12 }} type="error" showIcon title={t(fileError)} />
      )}
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        hidden
        data-testid="bundle-file"
        onChange={(e) => {
          void onFile(e.target.files?.[0]);
          // Allows choosing the same file again after fixing it.
          e.target.value = '';
        }}
      />
      <Button size="large" icon={<UploadOutlined />} onClick={() => fileInput.current?.click()}>
        {t('a7.bundle.importBtn')}
      </Button>

      <Modal
        open={source !== null}
        onCancel={close}
        width={720}
        title={title}
        destroyOnHidden
        footer={
          <Flex gap={8} justify="flex-end" wrap>
            <Button size="large" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button
              size="large"
              type="primary"
              disabled={plan === null || isNoop(plan)}
              loading={busy && plan !== null}
              onClick={apply}
            >
              {t('a7.bundle.apply')}
            </Button>
          </Flex>
        }
      >
        <Typography.Paragraph type="secondary">{t('a7.bundle.planIntro')}</Typography.Paragraph>
        {planError !== null && <ProblemAlert error={planError} />}
        {plan === null && planError === null && <Skeleton active paragraph={{ rows: 5 }} />}
        {plan && <BundlePlanView result={plan} />}
      </Modal>
    </div>
  );
}
