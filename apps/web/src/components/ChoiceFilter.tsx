/**
 * @file components/ChoiceFilter.tsx
 * @module web/components
 *
 * A single-choice filter (e.g. status: All / Pending / Inside / Out). Segmented control on wide
 * screens; a native-feeling Select on a phone, where four or five labelled segments do not fit a
 * 360 px width. Same props either way, so screens do not branch. No permission of its own.
 */
import { Segmented, Select } from 'antd';
import { useIsMobile } from '@/lib/useMediaQuery';

/** Props of {@link ChoiceFilter}. */
export interface ChoiceFilterProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  /** Accessible name of the control. */
  label: string;
  size?: 'middle' | 'large';
}

/** Segmented on desktop/tablet, Select on a phone. */
export function ChoiceFilter({
  value,
  onChange,
  options,
  label,
  size = 'large',
}: ChoiceFilterProps) {
  const mobile = useIsMobile();
  if (mobile) {
    return (
      <Select
        size={size}
        aria-label={label}
        value={value}
        onChange={onChange}
        options={[...options]}
        style={{ flex: '1 1 100%' }}
      />
    );
  }
  return (
    <Segmented
      size={size}
      value={value}
      onChange={(v) => onChange(String(v))}
      options={[...options]}
      aria-label={label}
    />
  );
}
