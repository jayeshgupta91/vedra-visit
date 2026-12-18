/**
 * @file features/studio/ScopePicker.tsx
 * @module web/features/studio
 *
 * "Where does this apply?" picker of the settings page: the scope type (whole organisation, one
 * site, one gate, one visitor type, one role) and, except for the organisation, which one. Value
 * precedence on the server is Gate, Site, Visitor type, Role, Organisation, default (ADR-032).
 * Sites and gates need `org.manage` and roles need `user.manage` to be listed, so a role with only
 * `config.manage` is offered the organisation and visitor types (the rest is hidden, not broken).
 *
 * Props: `value` (scope being edited) and `onChange`.
 */
import { useEffect, useMemo } from 'react';
import { Flex, Segmented, Select } from 'antd';
import type { ConfigScopeType } from '@entrygate/shared';
import type { SettingsScope } from '@/api/configStudio';
import { useRoleList, useSiteTree } from '@/api/orgAdmin';
import { useAdminVisitorTypes } from '@/api/visits';
import { useCan } from '@/auth/authContext';
import { useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';

/** Props of {@link ScopePicker}. */
export interface ScopePickerProps {
  value: SettingsScope;
  onChange: (scope: SettingsScope) => void;
}

/** Scope selector with the entity dropdown for the chosen scope type. */
export function ScopePicker({ value, onChange }: ScopePickerProps) {
  const t = useLabels();
  const canOrg = useCan('org.manage');
  const canRoles = useCan('user.manage');
  const sites = useSiteTree(canOrg);
  const roles = useRoleList(canRoles);
  const types = useAdminVisitorTypes();

  const available = useMemo<ConfigScopeType[]>(
    () => [
      'TENANT',
      ...(canOrg ? (['SITE', 'GATE'] as const) : []),
      'VISITOR_TYPE',
      ...(canRoles ? (['ROLE'] as const) : []),
    ],
    [canOrg, canRoles],
  );

  const options = useMemo(() => {
    switch (value.scopeType) {
      case 'SITE':
        return (sites.data ?? []).map((s) => ({ value: s.id, label: s.name }));
      case 'GATE':
        return (sites.data ?? []).flatMap((s) =>
          s.gates.map((g) => ({ value: g.id, label: `${s.name} / ${g.name}` })),
        );
      case 'VISITOR_TYPE':
        return (types.data ?? []).map((x) => ({ value: x.id, label: x.name }));
      case 'ROLE':
        return (roles.data ?? []).map((r) => ({ value: r.id, label: r.name }));
      default:
        return [];
    }
  }, [value.scopeType, sites.data, types.data, roles.data]);

  // Pick the first entity as soon as the list is there, so the page never shows an empty scope.
  useEffect(() => {
    if (value.scopeType !== 'TENANT' && !value.scopeId && options[0]) {
      onChange({ scopeType: value.scopeType, scopeId: options[0].value });
    }
  }, [value, options, onChange]);

  return (
    <Flex gap={12} wrap align="center">
      <Segmented
        size="large"
        value={value.scopeType}
        aria-label={t('studio.scope.label')}
        options={available.map((s) => ({
          value: s,
          label: t(`studio.scope.${s}` as LabelKey),
        }))}
        onChange={(s) => onChange({ scopeType: s })}
      />
      {value.scopeType !== 'TENANT' && (
        <Select
          size="large"
          style={{ minWidth: 240 }}
          showSearch={{ optionFilterProp: 'label' }}
          aria-label={t(`studio.scope.${value.scopeType}` as LabelKey)}
          loading={sites.isLoading || roles.isLoading || types.isLoading}
          value={value.scopeId}
          options={options}
          onChange={(id) => onChange({ scopeType: value.scopeType, scopeId: id })}
        />
      )}
    </Flex>
  );
}
