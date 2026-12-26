/**
 * @file features/admin7/SavedReportsBar.tsx
 * @module web/features/admin7
 *
 * Saved reports on the Reports page (SYSTEM_DESIGN §11.4, ADR-034): pick a saved view to apply its
 * dates and filters, "Save this view" to keep the current ones under a name (never the search
 * text, which is personal data), and for a report the user may
 * edit: update it with the current filters (asks first), rename it / change who sees it, or delete
 * it (asks first). Sharing: "Share with other report viewers" (`isShared`); "Everyone in the
 * organisation" (`tenantWide`) is offered only with `config.manage`. Name clashes, a report that
 * vanished and not-the-owner answers are shown in plain language.
 * Props: the page's current `view`, `valid` (dates OK), `searching` and `onApply`.
 * Governing permission: report.view (the page); tenant-wide needs config.manage.
 * Data: `/reports/saved`.
 */
import { useState } from 'react';
import {
  Alert,
  Button,
  Flex,
  Input,
  Modal,
  Popconfirm,
  Select,
  Switch,
  Tag,
  Typography,
  message,
} from 'antd';
import { DeleteOutlined, EditOutlined, SaveOutlined } from '@ant-design/icons';
import type { SavedReport } from '@entrygate/shared';
import { useDeleteSavedReport, useSavedReports, useSaveReport } from '@/api/admin7';
import { errorLabelKey } from '@/api/errors';
import { Can } from '@/auth/Can';
import { useLabels } from '@/i18n/labels';
import { definitionFromView, viewFromDefinition, type ReportView } from './savedReportModel';
import { useFormInProgress } from '@/pwa/busy';

/** Props of {@link SavedReportsBar}. */
export interface SavedReportsBarProps {
  /** The page's current range, dates and filters. */
  view: ReportView;
  /** A search is typed: the dialogs say that it is not saved. */
  searching?: boolean;
  /** False while the dates are invalid: saving is disabled. */
  valid: boolean;
  /** Applies a saved report's dates and filters to the page. */
  onApply: (view: ReportView) => void;
}

/** Name / sharing dialog state: create from the current view, or edit an existing report. */
type Dialog = { mode: 'create' } | { mode: 'edit'; report: SavedReport } | null;

/** The saved reports controls. */
export function SavedReportsBar({ view, valid, searching, onApply }: SavedReportsBarProps) {
  const t = useLabels();
  const query = useSavedReports();
  const save = useSaveReport();
  const remove = useDeleteSavedReport();
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [name, setName] = useState('');
  const [isShared, setIsShared] = useState(false);
  const [tenantWide, setTenantWide] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [messageApi, holder] = message.useMessage();
  const reports = query.data ?? [];
  const selected = reports.find((r) => r.id === selectedId);
  useFormInProgress(dialog !== null && name !== (dialog.mode === 'edit' ? dialog.report.name : ''));

  const openDialog = (next: Dialog) => {
    setError(null);
    if (next?.mode === 'edit') {
      setName(next.report.name);
      setIsShared(next.report.isShared);
      setTenantWide(next.report.tenantWide);
    } else {
      setName('');
      setIsShared(false);
      setTenantWide(false);
    }
    setDialog(next);
  };

  const submitDialog = () => {
    if (!dialog || name.trim() === '') return;
    setError(null);
    const body = {
      name: name.trim(),
      isShared,
      tenantWide,
      definition: dialog.mode === 'edit' ? dialog.report.definition : definitionFromView(view),
    };
    save.mutate(
      { ...(dialog.mode === 'edit' ? { id: dialog.report.id } : {}), body },
      {
        onSuccess: (saved) => {
          void messageApi.success(t('a7.reports.saved', { name: saved.name }));
          setSelectedId(saved.id);
          setDialog(null);
        },
        onError: setError,
      },
    );
  };

  /** Re-saves the selected report with today's filters (its name and sharing stay). */
  const updateWithCurrent = (report: SavedReport) => {
    setError(null);
    save.mutate(
      {
        id: report.id,
        body: {
          name: report.name,
          isShared: report.isShared,
          tenantWide: report.tenantWide,
          definition: definitionFromView(view),
        },
      },
      {
        onSuccess: () => void messageApi.success(t('a7.reports.updated', { name: report.name })),
        onError: setError,
      },
    );
  };

  const doDelete = (report: SavedReport) => {
    setError(null);
    remove.mutate(report.id, {
      onSuccess: () => {
        void messageApi.success(t('a7.reports.deleted', { name: report.name }));
        setSelectedId(undefined);
      },
      onError: setError,
    });
  };

  return (
    <div style={{ marginBottom: 16 }}>
      {holder}
      <Flex gap={8} wrap align="center">
        <Select
          allowClear
          size="large"
          style={{ flex: '1 1 260px', maxWidth: 380 }}
          aria-label={t('a7.reports.pick')}
          placeholder={t('a7.reports.pick')}
          loading={query.isLoading}
          value={selectedId}
          onChange={(id?: string) => {
            setSelectedId(id);
            const report = reports.find((r) => r.id === id);
            if (report) onApply(viewFromDefinition(report.definition));
          }}
          notFoundContent={query.isError ? t(errorLabelKey(query.error)) : t('a7.reports.none')}
          options={reports.map((r) => ({
            value: r.id,
            label: r.tenantWide
              ? `${r.name} (${t('a7.reports.tenantWide')})`
              : r.isShared
                ? `${r.name} (${t('a7.reports.shared')})`
                : r.name,
          }))}
        />
        <Button
          size="large"
          icon={<SaveOutlined />}
          disabled={!valid}
          onClick={() => openDialog({ mode: 'create' })}
        >
          {t('a7.reports.saveView')}
        </Button>
        {selected?.canEdit && (
          <>
            <Popconfirm
              title={t('a7.reports.confirmUpdate', { name: selected.name })}
              description={searching ? t('reports.searchNotSaved') : undefined}
              okText={t('a7.confirm')}
              cancelText={t('common.cancel')}
              onConfirm={() => updateWithCurrent(selected)}
            >
              <Button size="large" disabled={!valid} loading={save.isPending && !dialog}>
                {t('a7.reports.update')}
              </Button>
            </Popconfirm>
            <Button
              size="large"
              icon={<EditOutlined />}
              onClick={() => openDialog({ mode: 'edit', report: selected })}
            >
              {t('a7.reports.rename')}
            </Button>
            <Popconfirm
              title={t('a7.reports.confirmDelete', { name: selected.name })}
              okText={t('a7.reports.delete')}
              okButtonProps={{ danger: true }}
              cancelText={t('common.cancel')}
              onConfirm={() => doDelete(selected)}
            >
              <Button
                size="large"
                danger
                icon={<DeleteOutlined />}
                aria-label={t('a7.reports.delete')}
                loading={remove.isPending}
              />
            </Popconfirm>
          </>
        )}
        {selected && !selected.canEdit && (
          <Tag>{t('a7.reports.readOnly', { owner: selected.ownerName ?? '' })}</Tag>
        )}
      </Flex>
      {error !== null && !dialog && (
        <Alert
          style={{ marginTop: 8 }}
          type="error"
          showIcon
          closable
          title={t(errorLabelKey(error))}
          onClose={() => setError(null)}
        />
      )}

      <Modal
        open={dialog !== null}
        title={dialog?.mode === 'edit' ? t('a7.reports.renameTitle') : t('a7.reports.saveTitle')}
        okText={t('studio.save')}
        cancelText={t('common.cancel')}
        okButtonProps={{ disabled: name.trim() === '' }}
        confirmLoading={save.isPending}
        onOk={submitDialog}
        onCancel={() => setDialog(null)}
        destroyOnHidden
      >
        <Flex vertical gap={16}>
          {error !== null && <Alert type="error" showIcon title={t(errorLabelKey(error))} />}
          {searching && dialog?.mode === 'create' && (
            <Alert type="info" showIcon title={t('reports.searchNotSaved')} />
          )}
          <label>
            <Typography.Text strong>{t('a7.reports.name')}</Typography.Text>
            <Input
              size="large"
              maxLength={100}
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onPressEnter={submitDialog}
            />
          </label>
          <Flex gap={8} align="center">
            <Switch checked={isShared} aria-label={t('a7.reports.share')} onChange={setIsShared} />
            <span>{t('a7.reports.share')}</span>
          </Flex>
          <Can permission="config.manage">
            <Flex vertical gap={4}>
              <Flex gap={8} align="center">
                <Switch
                  checked={tenantWide}
                  aria-label={t('a7.reports.everyone')}
                  onChange={setTenantWide}
                />
                <span>{t('a7.reports.everyone')}</span>
              </Flex>
              <Typography.Text type="secondary">{t('a7.reports.everyoneHelp')}</Typography.Text>
            </Flex>
          </Can>
        </Flex>
      </Modal>
    </div>
  );
}
