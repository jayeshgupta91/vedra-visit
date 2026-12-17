/**
 * @file features/admin/import/EmployeeImportModal.tsx
 * @module web/features/admin/import
 *
 * The employee CSV import wizard, opened by "Import CSV" on the Employees tab of Users & hosts.
 * A full-screen drawer on a phone, a wide one on a desktop, with three steps:
 *   1. Choose file: download the template (the contract's columns and two example rows), pick a
 *      .csv file and the mode (Create only / Create or update). The file is read in the browser
 *      with the shared `parseCsv`; empty files, missing required columns and more than
 *      `EMPLOYEE_IMPORT_MAX_ROWS` rows are refused here. "Check file" sends the rows to the API as
 *      a dry run.
 *   2. Check: counts and the per-row preview (errors only on request). "Import N employees" is
 *      enabled only when there are no errors; it repeats the call with `dryRun: false`.
 *   3. Done: a summary of what was created and updated.
 * Privacy: the file itself is never uploaded or stored, only its rows are sent; PINs in the file are
 * used once, never shown again, and the wizard's state (rows included) is dropped when it closes.
 * Governing permission: org.manage; contract `POST /admin/employees/import`.
 */
import { useRef, useState } from 'react';
import { Alert, Button, Drawer, Flex, Radio, Result, Steps, Typography } from 'antd';
import { DownloadOutlined, FileTextOutlined, UploadOutlined } from '@ant-design/icons';
import {
  EMPLOYEE_IMPORT_COLUMNS,
  EMPLOYEE_IMPORT_MAX_ROWS,
  type EmployeeImportResult,
} from '@entrygate/shared';
import { ApiRequestError } from '@/api/client';
import { errorLabelKey } from '@/api/errors';
import { useImportEmployees } from '@/api/orgAdmin';
import { useLabels } from '@/i18n/labels';
import { saveBlob } from '@/lib/download';
import { ImportPreview } from './ImportPreview';
import {
  buildTemplateCsv,
  importableCount,
  parseImportFile,
  toPreviewRows,
  type ImportFileProblem,
  type ImportMode,
  type PreviewRow,
} from './importModel';

/** Byte order mark: makes Excel open the template as UTF-8 (names with accents stay intact). */
const UTF8_BOM = String.fromCharCode(0xfeff);

/** Props of {@link EmployeeImportModal}. */
export interface EmployeeImportModalProps {
  open: boolean;
  onClose: () => void;
}

/** What the wizard knows about the chosen file. */
interface ChosenFile {
  name: string;
  rows: Record<string, string>[];
}

/** The reason text of a refused file. */
function problemText(t: ReturnType<typeof useLabels>, p: ImportFileProblem): string {
  switch (p.reason) {
    case 'EMPTY':
      return t('import.file.empty');
    case 'TOO_BIG':
      return t('import.file.tooBig');
    case 'MISSING_COLUMNS':
      return t('import.file.missing', { columns: p.missing.join(', ') });
    case 'TOO_MANY_PINS':
      return t('import.file.tooManyPins', { n: p.count, max: p.max });
    default:
      return t('import.file.tooMany', { n: p.count, max: EMPLOYEE_IMPORT_MAX_ROWS });
  }
}

/** The import wizard (drawer). Its body is rebuilt on every open, so nothing is kept. */
export function EmployeeImportModal({ open, onClose }: EmployeeImportModalProps) {
  const t = useLabels();
  return (
    <Drawer
      open={open}
      onClose={onClose}
      destroyOnHidden
      size="min(1000px, 100vw)"
      title={t('import.title')}
    >
      <ImportWizard onClose={onClose} />
    </Drawer>
  );
}

function ImportWizard({ onClose }: { onClose: () => void }) {
  const t = useLabels();
  const run = useImportEmployees();
  const input = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [mode, setMode] = useState<ImportMode>('create');
  const [file, setFile] = useState<ChosenFile | null>(null);
  const [problem, setProblem] = useState<string | undefined>();
  const [banner, setBanner] = useState<string | undefined>();
  const [result, setResult] = useState<EmployeeImportResult | null>(null);
  const [preview, setPreview] = useState<PreviewRow[]>([]);

  const downloadTemplate = () =>
    // A BOM makes Excel open the file as UTF-8 (names with accents stay intact).
    saveBlob(
      new Blob([UTF8_BOM, buildTemplateCsv()], { type: 'text/csv;charset=utf-8' }),
      'employee-import-template.csv',
    );

  const choose = async (chosen: File | undefined) => {
    setProblem(undefined);
    setBanner(undefined);
    if (!chosen) return;
    const parsed = parseImportFile(await chosen.text(), chosen.size);
    if (!parsed.ok) {
      setFile(null);
      setProblem(problemText(t, parsed));
      return;
    }
    setFile({ name: chosen.name, rows: parsed.rows });
  };

  /** The banner for a failed call; the PIN cap error carries its numbers in `details`. */
  const describe = (e: unknown): string => {
    if (e instanceof ApiRequestError && e.code === 'IMPORT_TOO_MANY_PINS') {
      const d = (e.details ?? {}) as { max?: number; found?: number };
      if (typeof d.max === 'number' && typeof d.found === 'number') {
        return t('import.file.tooManyPins', { n: d.found, max: d.max });
      }
    }
    return t(errorLabelKey(e));
  };

  const showResult = (res: EmployeeImportResult, rows: Record<string, string>[]) => {
    setResult(res);
    setPreview(toPreviewRows(res, rows));
  };

  const check = () => {
    if (!file) return;
    setBanner(undefined);
    run.mutate(
      { mode, dryRun: true, rows: file.rows },
      {
        onSuccess: (res) => {
          showResult(res, file.rows);
          setStep(1);
        },
        onError: (e) => setBanner(describe(e)),
      },
    );
  };

  const apply = () => {
    if (!file) return;
    setBanner(undefined);
    run.mutate(
      { mode, dryRun: false, rows: file.rows },
      {
        onSuccess: (res) => {
          showResult(res, file.rows);
          // The PINs in the rows are not needed any more.
          if (res.applied) setFile(null);
          setStep(res.applied ? 2 : 1);
        },
        onError: (e) => setBanner(describe(e)),
      },
    );
  };

  const count = importableCount(result);

  return (
    <Flex vertical gap={16}>
      <Steps
        size="small"
        current={step}
        items={[
          { title: t('import.step.file') },
          { title: t('import.step.check') },
          { title: t('import.step.done') },
        ]}
      />

      {banner && <Alert type="error" showIcon title={banner} />}

      {step === 0 && (
        <Flex vertical gap={16}>
          <Alert type="info" showIcon title={t('import.privacy')} />

          <section>
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              {t('import.template.title')}
            </Typography.Title>
            <Typography.Paragraph type="secondary">
              {t('import.template.text', { columns: EMPLOYEE_IMPORT_COLUMNS.join(', ') })}
            </Typography.Paragraph>
            <Button icon={<DownloadOutlined aria-hidden />} size="large" onClick={downloadTemplate}>
              {t('import.template.download')}
            </Button>
          </section>

          <section>
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              {t('import.mode.title')}
            </Typography.Title>
            <Radio.Group
              value={mode}
              onChange={(e) => setMode(e.target.value as ImportMode)}
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <Radio value="create">
                <strong>{t('import.mode.create')}</strong>
                <div>
                  <Typography.Text type="secondary">{t('import.mode.create.text')}</Typography.Text>
                </div>
              </Radio>
              <Radio value="upsert">
                <strong>{t('import.mode.upsert')}</strong>
                <div>
                  <Typography.Text type="secondary">{t('import.mode.upsert.text')}</Typography.Text>
                </div>
              </Radio>
            </Radio.Group>
          </section>

          <section>
            <Typography.Title level={5} style={{ marginTop: 0 }}>
              {t('import.file.title')}
            </Typography.Title>
            <input
              ref={input}
              type="file"
              accept=".csv,text/csv"
              hidden
              aria-label={t('import.file.choose')}
              data-testid="import-file"
              onChange={(e) => {
                void choose(e.target.files?.[0]);
                // Choosing the same file again must fire a change event.
                e.target.value = '';
              }}
            />
            <Flex gap={12} align="center" wrap>
              <Button
                icon={<UploadOutlined aria-hidden />}
                size="large"
                onClick={() => input.current?.click()}
              >
                {t(file ? 'import.file.change' : 'import.file.choose')}
              </Button>
              {file && (
                <Typography.Text>
                  <FileTextOutlined /> {file.name} ·{' '}
                  {t('import.file.rows', { n: file.rows.length })}
                </Typography.Text>
              )}
            </Flex>
            {problem && <Alert type="error" showIcon title={problem} style={{ marginTop: 12 }} />}
          </section>

          <Flex gap={8} justify="flex-end">
            <Button size="large" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="primary"
              size="large"
              disabled={!file}
              loading={run.isPending}
              onClick={check}
            >
              {t('import.check')}
            </Button>
          </Flex>
        </Flex>
      )}

      {step === 1 && result && (
        <Flex vertical gap={16}>
          {run.isPending && !run.variables?.dryRun && (
            <Alert type="warning" showIcon title={t('import.applying')} />
          )}
          <ImportPreview counts={result.counts} rows={preview} />
          <Flex gap={8} justify="flex-end" wrap>
            <Button size="large" onClick={() => setStep(0)} disabled={run.isPending}>
              {t('import.back')}
            </Button>
            <Button
              type="primary"
              size="large"
              disabled={count === 0}
              loading={run.isPending}
              onClick={apply}
            >
              {t(
                count === 0
                  ? 'import.apply.none'
                  : count === 1
                    ? 'import.apply.one'
                    : 'import.apply',
                {
                  n: count,
                },
              )}
            </Button>
          </Flex>
          {result.counts.error > 0 && (
            <Typography.Text type="secondary" style={{ textAlign: 'right' }}>
              {t('import.apply.blocked')}
            </Typography.Text>
          )}
        </Flex>
      )}

      {step === 2 && result && (
        <Result
          status="success"
          title={t('import.done.title')}
          subTitle={t('import.done.text', {
            created: result.counts.create,
            updated: result.counts.update,
            pins: result.counts.pinLogins,
          })}
          extra={
            <Button type="primary" size="large" onClick={onClose}>
              {t('import.done.close')}
            </Button>
          }
        />
      )}
    </Flex>
  );
}
