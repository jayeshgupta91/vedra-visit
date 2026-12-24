/**
 * @file components/TimeField.tsx
 * @module web/components
 *
 * Time-of-day input in the tenant's format (`i18n.timeFormat`, ADR-063). Use it instead of
 * `<input type="time">`: the browser draws that one in the format of the phone or computer, whatever
 * the app is set to. The value stays `HH:mm` in both formats, so forms and the API don't change.
 */
import { TimePicker } from 'antd';
import enGB from 'antd/locale/en_GB';
import dayjs from 'dayjs';
import { useConfig } from '@/config/appConfig';
import { useMediaQuery } from '@/lib/useMediaQuery';

/** Props of {@link TimeField}. */
export interface TimeFieldProps {
  /** Id of the input, for its `<label htmlFor>`. */
  id?: string;
  /** `HH:mm`, or '' for no time. */
  value: string;
  /** Called with `HH:mm`. */
  onChange: (value: string) => void;
  status?: 'error';
  disabled?: boolean;
  /** Name for screen readers when there is no visible label. */
  'aria-label'?: string;
}

/** Time picker showing `02:35 pm` or `14:35`. */
export function TimeField({ value, onChange, ...rest }: TimeFieldProps) {
  const { timeFormat } = useConfig();
  // On a touch screen the picker is enough; the keyboard would cover it.
  const touch = useMediaQuery('(pointer: coarse)');
  const twelve = timeFormat === '12h';
  return (
    <TimePicker
      {...rest}
      size="large"
      style={{ width: '100%' }}
      // Only the date part of this value is made up; the picker reads the time.
      value={value ? dayjs(`2000-01-01T${value}`) : null}
      // The first format is shown; the others are accepted when typed.
      format={twelve ? ['hh:mm a', 'h:mm a', 'HH:mm'] : ['HH:mm', 'H:mm']}
      use12Hours={twelve}
      // am/pm as everywhere else in the app, also in Hindi.
      locale={enGB.DatePicker}
      inputReadOnly={touch}
      allowClear={false}
      needConfirm={false}
      showNow={false}
      onChange={(next) => {
        if (next) onChange(next.format('HH:mm'));
      }}
    />
  );
}
