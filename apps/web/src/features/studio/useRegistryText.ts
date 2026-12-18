/**
 * @file features/studio/useRegistryText.ts
 * @module web/features/studio
 *
 * The display name of a registry key on the generated settings page. Resolution: the tenant's
 * label override for `config.<key>.label` (Labels tab) -> the Hindi name when Hindi is selected
 * (`hiRegistry.ts`) -> the English name that the registry itself carries. The long help text
 * (`description`) is English only; it is documentation for admins, kept in one place.
 */
import { useCallback } from 'react';
import type { ConfigDefinition } from '@entrygate/shared';
import type { LabelKey } from '@/i18n/en';
import { resolveLabel, useLanguage } from '@/i18n/labels';

/** Returns `name(def)`: the label of a registry entry in the selected language. */
export function useRegistryText(): (def: ConfigDefinition) => string {
  const { language, overrides } = useLanguage();
  return useCallback(
    (def) => {
      const key = def.labelKey as LabelKey;
      const text = resolveLabel(language, key, undefined, overrides);
      // `resolveLabel` answers with the key itself when no dictionary has it.
      return text === def.labelKey ? def.label : text;
    },
    [language, overrides],
  );
}
