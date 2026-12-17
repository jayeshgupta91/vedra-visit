/**
 * @file components/PlaceholderPage.tsx
 * @module web/components
 *
 * A screen that is designed but built in a later step. Says what it will do and which build
 * step delivers it, so a clicked-through demo is never a dead end.
 */
import type { ReactNode } from 'react';
import { Result } from 'antd';
import { useLabel } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';

/** Props of {@link PlaceholderPage}. */
export interface PlaceholderPageProps {
  /** Label key of the page title. */
  titleKey: LabelKey;
  /** The build step (1-7) that implements the page. */
  step: number;
  /** Optional icon. */
  icon?: ReactNode;
  /** Optional extra content below the text. */
  children?: ReactNode;
}

/** Placeholder for a page that a later step implements. */
export function PlaceholderPage({ titleKey, step, icon, children }: PlaceholderPageProps) {
  return (
    <Result
      icon={icon}
      title={useLabel(titleKey)}
      subTitle={useLabel('common.comingInStep', { step })}
      extra={children}
    />
  );
}
