/**
 * @file features/studio/RuleBuilder.tsx
 * @module web/features/studio
 *
 * The show-if rule builder (SYSTEM_DESIGN §5.5, §5.11), used for a form field's "show only if"
 * and a flow step's "ask only if". The admin picks conditions (variable, comparison, value) and
 * whether ALL or ANY must hold; the builder can only produce whitelisted operators. A rule that
 * does not fit that shape opens in a JSON editor that is checked with the shared `validateRule`.
 * "Test this rule" sends sample values to `POST /admin/rules/test` (the same evaluator the
 * server enforces) and shows whether the rule matches.
 *
 * Props: `value` (stored rule or undefined), `onChange` (new rule or undefined for "always"),
 * `context` (FORM | FLOW | POLICY), `variables` (see `useRuleVariables`), `formKeys` (FORM only).
 * Governing permission: config.manage (the screens that host it).
 */
import { useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Collapse,
  Flex,
  Input,
  InputNumber,
  Radio,
  Select,
  Switch,
  Tag,
  Typography,
} from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { RuleContextKind } from '@entrygate/shared';
import { useRuleTest } from '@/api/configStudio';
import { errorLabelKey } from '@/api/errors';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import {
  buildRule,
  collectRuleVariables,
  comparatorsFor,
  newCondition,
  parseRule,
  ruleProblems,
  type RuleCondition,
  type RuleModel,
  type RuleVariable,
} from './ruleModel';

/** Props of {@link RuleBuilder}. */
export interface RuleBuilderProps {
  value: unknown;
  onChange: (rule: unknown) => void;
  context: RuleContextKind;
  variables: readonly RuleVariable[];
  /** Field keys a FORM rule may use after `form.`. */
  formKeys?: readonly string[];
}

/** Sample data in the shape the engine reads (`{ visit: { typeCode: 'X' } }`) from dotted names. */
function nestSample(flat: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(flat)) {
    const [head, ...rest] = name.split('.');
    if (!head || rest.length === 0) continue;
    const bucket = (out[head] ??= {}) as Record<string, unknown>;
    bucket[rest.join('.')] = value;
  }
  return out;
}

/** Builder for one rule with a test panel. */
export function RuleBuilder({ value, onChange, context, variables, formKeys }: RuleBuilderProps) {
  const t = useLabels();
  const parsed = useMemo(() => parseRule(value, variables), [value, variables]);
  const [forceJson, setForceJson] = useState(false);
  const [jsonText, setJsonText] = useState(() =>
    value === undefined || value === null ? '' : JSON.stringify(value, null, 2),
  );
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [sample, setSample] = useState<Record<string, unknown>>({});
  const test = useRuleTest();

  const jsonMode = forceJson || parsed === null;
  const model: RuleModel = parsed ?? { combinator: 'and', conditions: [] };
  const problems = ruleProblems(value, context, formKeys);

  const commit = (next: RuleModel) => onChange(buildRule(next, variables));
  const patchCondition = (uid: string, patch: Partial<RuleCondition>) =>
    commit({
      ...model,
      conditions: model.conditions.map((c) => {
        if (c.uid !== uid) return c;
        const merged = { ...c, ...patch };
        if (patch.variable && patch.variable !== c.variable) {
          // A new variable resets the comparison and value to ones that make sense for it.
          const v = variables.find((x) => x.name === patch.variable);
          return v ? { ...newCondition(v), uid: c.uid } : merged;
        }
        return merged;
      }),
    });

  const changeJson = (text: string) => {
    setJsonText(text);
    if (!text.trim()) {
      setJsonError(null);
      onChange(undefined);
      return;
    }
    try {
      const rule: unknown = JSON.parse(text);
      setJsonError(null);
      onChange(rule);
    } catch {
      setJsonError(t('studio.rule.jsonInvalid'));
    }
  };

  const used = useMemo(() => {
    const names = new Set<string>();
    for (const c of model.conditions) names.add(c.variable);
    if (jsonMode && value) collectRuleVariables(value, names);
    return variables.filter((v) => names.has(v.name));
  }, [model.conditions, jsonMode, value, variables]);

  const runTest = () =>
    test.mutate({
      rule: value ?? null,
      context,
      ...(formKeys ? { formKeys: [...formKeys] } : {}),
      data: nestSample(sample),
    });

  const comparatorLabel = (c: string) => t(`studio.rule.cmp.${c}` as LabelKey);

  return (
    <Flex vertical gap={12}>
      {!jsonMode && (
        <>
          {model.conditions.length === 0 && (
            <Typography.Text type="secondary">{t('studio.rule.always')}</Typography.Text>
          )}
          {model.conditions.length > 1 && (
            <Radio.Group
              value={model.combinator}
              optionType="button"
              onChange={(e) => commit({ ...model, combinator: e.target.value as 'and' | 'or' })}
              options={[
                { value: 'and', label: t('studio.rule.all') },
                { value: 'or', label: t('studio.rule.any') },
              ]}
            />
          )}
          {model.conditions.map((c) => {
            const variable = variables.find((v) => v.name === c.variable);
            const kind = variable?.kind ?? 'text';
            const needsValue = c.comparator !== 'isTrue' && c.comparator !== 'isFalse';
            return (
              <Flex key={c.uid} gap={8} wrap align="center">
                <Select
                  style={{ flex: '2 1 180px' }}
                  value={c.variable}
                  aria-label={t('studio.rule.variable')}
                  onChange={(v) => patchCondition(c.uid, { variable: v })}
                  options={variables.map((v) => ({ value: v.name, label: v.label }))}
                />
                <Select
                  style={{ flex: '1 1 140px' }}
                  value={c.comparator}
                  aria-label={t('studio.rule.comparison')}
                  onChange={(v) => patchCondition(c.uid, { comparator: v })}
                  options={comparatorsFor(kind).map((k) => ({
                    value: k,
                    label: comparatorLabel(k),
                  }))}
                />
                {needsValue &&
                  (variable?.choices && c.comparator !== 'oneOf' ? (
                    <Select
                      style={{ flex: '1 1 140px' }}
                      value={c.value}
                      aria-label={t('studio.rule.value')}
                      onChange={(v) => patchCondition(c.uid, { value: v })}
                      options={variable.choices.map((x) => ({ value: x, label: x }))}
                    />
                  ) : (
                    <Input
                      style={{ flex: '1 1 140px' }}
                      value={c.value}
                      inputMode={kind === 'number' ? 'numeric' : undefined}
                      placeholder={
                        c.comparator === 'oneOf'
                          ? t('studio.rule.oneOfHint')
                          : t('studio.rule.value')
                      }
                      aria-label={t('studio.rule.value')}
                      onChange={(e) => patchCondition(c.uid, { value: e.target.value })}
                    />
                  ))}
                <Button
                  danger
                  aria-label={t('studio.rule.removeCondition')}
                  icon={<DeleteOutlined />}
                  onClick={() =>
                    commit({
                      ...model,
                      conditions: model.conditions.filter((x) => x.uid !== c.uid),
                    })
                  }
                />
              </Flex>
            );
          })}
          <div>
            <Button
              icon={<PlusOutlined />}
              disabled={variables.length === 0}
              onClick={() => {
                const first = variables[0];
                if (first)
                  commit({ ...model, conditions: [...model.conditions, newCondition(first)] });
              }}
            >
              {t('studio.rule.addCondition')}
            </Button>
          </div>
        </>
      )}

      {jsonMode && (
        <>
          {parsed === null && !forceJson && (
            <Alert type="info" showIcon title={t('studio.rule.advanced')} />
          )}
          <Input.TextArea
            rows={6}
            value={jsonText}
            aria-label={t('studio.rule.json')}
            spellCheck={false}
            style={{ fontFamily: 'monospace' }}
            onChange={(e) => changeJson(e.target.value)}
          />
          {jsonError && <Alert type="error" showIcon title={jsonError} />}
        </>
      )}

      {problems.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={t('studio.rule.problems')}
          description={
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              {problems.slice(0, 5).map((p) => (
                <li key={`${p.path}-${p.code}`}>{p.message}</li>
              ))}
            </ul>
          }
        />
      )}

      <Flex align="center" gap={8}>
        <Switch
          checked={jsonMode}
          disabled={parsed === null}
          aria-label={t('studio.rule.editJson')}
          onChange={(on) => {
            setForceJson(on);
            if (on)
              setJsonText(
                value === undefined || value === null ? '' : JSON.stringify(value, null, 2),
              );
          }}
        />
        <span>{t('studio.rule.editJson')}</span>
      </Flex>

      <Collapse
        size="small"
        items={[
          {
            key: 'test',
            label: t('studio.rule.test'),
            children: (
              <Flex vertical gap={8}>
                <Typography.Text type="secondary">{t('studio.rule.testHint')}</Typography.Text>
                {used.length === 0 && (
                  <Typography.Text type="secondary">{t('studio.rule.testNoVars')}</Typography.Text>
                )}
                {used.map((v) => (
                  <Flex key={v.name} gap={8} align="center" wrap>
                    <span style={{ minWidth: 160 }}>{v.label}</span>
                    {v.kind === 'boolean' ? (
                      <Switch
                        checked={sample[v.name] === true}
                        aria-label={v.label}
                        onChange={(on) => setSample((s) => ({ ...s, [v.name]: on }))}
                      />
                    ) : v.kind === 'number' ? (
                      <InputNumber
                        aria-label={v.label}
                        value={
                          typeof sample[v.name] === 'number' ? (sample[v.name] as number) : null
                        }
                        onChange={(n) => setSample((s) => ({ ...s, [v.name]: n ?? undefined }))}
                      />
                    ) : (
                      <Input
                        style={{ maxWidth: 240 }}
                        aria-label={v.label}
                        value={typeof sample[v.name] === 'string' ? (sample[v.name] as string) : ''}
                        onChange={(e) => setSample((s) => ({ ...s, [v.name]: e.target.value }))}
                      />
                    )}
                  </Flex>
                ))}
                <div>
                  <Button loading={test.isPending} onClick={runTest}>
                    {t('studio.rule.runTest')}
                  </Button>
                </div>
                {test.isError && (
                  <Alert type="error" showIcon title={t(errorLabelKey(test.error))} />
                )}
                {test.data &&
                  (test.data.valid ? (
                    <Tag
                      color={test.data.matches ? 'green' : 'default'}
                      style={{ width: 'fit-content' }}
                    >
                      {test.data.matches ? t('studio.rule.matches') : t('studio.rule.noMatch')}
                    </Tag>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      title={t('studio.rule.invalid')}
                      description={
                        <ul style={{ margin: 0, paddingLeft: 18 }}>
                          {test.data.issues.map((i) => (
                            <li key={`${i.path}-${i.code}`}>{i.message}</li>
                          ))}
                        </ul>
                      }
                    />
                  ))}
              </Flex>
            ),
          },
        ]}
      />
    </Flex>
  );
}
