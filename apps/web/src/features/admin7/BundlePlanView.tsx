/**
 * @file features/admin7/BundlePlanView.tsx
 * @module web/features/admin7
 *
 * Shows what applying a preset or an imported file WOULD do (the dry-run result of
 * `POST /admin/presets/:code/apply` or `POST /admin/config/import`, contracts/bundles.ts): counts
 * of new / changed / unchanged items, the server's warnings, and per section each item with a
 * text tag (New / Changed / No change; never colour alone) and, for a change, the names of the
 * fields that differ (never values). Unchanged items are hidden until asked for. Pure display:
 * the caller owns the apply button. Props: `result`, optional `applied` (past tense wording).
 */
import { useState } from 'react';
import { Alert, Checkbox, Flex, Statistic, Tag, Typography } from 'antd';
import type { BundleImportResult } from '@entrygate/shared';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { groupPlan, isNoop } from './bundleModel';

/** Props of {@link BundlePlanView}. */
export interface BundlePlanViewProps {
  result: BundleImportResult;
  /** True after a real apply: headings say "was changed" instead of "would change". */
  applied?: boolean;
}

/** Tag colour per action (the text carries the meaning; colour is only a hint). */
const ACTION_COLOR = { CREATE: 'green', UPDATE: 'blue', UNCHANGED: 'default' } as const;

/** The plan of a dry run or the outcome of an apply. */
export function BundlePlanView({ result, applied = false }: BundlePlanViewProps) {
  const t = useLabels();
  const [showUnchanged, setShowUnchanged] = useState(false);
  const groups = groupPlan(result, showUnchanged);

  return (
    <Flex vertical gap={16}>
      <Flex gap={32} wrap>
        <Statistic
          title={t(applied ? 'a7.plan.created' : 'a7.plan.create')}
          value={result.counts.create}
        />
        <Statistic
          title={t(applied ? 'a7.plan.updated' : 'a7.plan.update')}
          value={result.counts.update}
        />
        <Statistic title={t('a7.plan.unchanged')} value={result.counts.unchanged} />
      </Flex>
      {isNoop(result) && <Alert type="info" showIcon title={t('a7.plan.noop')} />}
      {result.warnings.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t('a7.plan.warnings', { n: result.warnings.length })}
          description={
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {result.warnings.map((w, i) => (
                // Warnings are server text with no id; the list never reorders.
                <li key={`${i}-${w}`}>{w}</li>
              ))}
            </ul>
          }
        />
      )}
      {result.counts.unchanged > 0 && (
        <Checkbox checked={showUnchanged} onChange={(e) => setShowUnchanged(e.target.checked)}>
          {t('a7.plan.showUnchanged', { n: result.counts.unchanged })}
        </Checkbox>
      )}
      {groups.map((g) => (
        <div key={g.section}>
          <Typography.Title level={5} style={{ marginTop: 0 }}>
            {t(`a7.section.${g.section}` as LabelKey)}
          </Typography.Title>
          <Flex vertical gap={6}>
            {g.items.map((i) => (
              <Flex key={`${i.section}:${i.key}`} gap={8} wrap align="baseline">
                <Tag color={ACTION_COLOR[i.action]}>{t(`a7.plan.tag.${i.action}` as LabelKey)}</Tag>
                <strong style={{ overflowWrap: 'anywhere' }}>{i.key}</strong>
                {i.action === 'UPDATE' && i.fields.length > 0 && (
                  <Typography.Text type="secondary">
                    {t('a7.plan.fields', { fields: i.fields.join(', ') })}
                  </Typography.Text>
                )}
              </Flex>
            ))}
          </Flex>
        </div>
      ))}
    </Flex>
  );
}
