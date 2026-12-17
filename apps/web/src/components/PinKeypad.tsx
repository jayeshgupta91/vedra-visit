/**
 * @file components/PinKeypad.tsx
 * @module web/components
 *
 * Large on-screen numeric keypad for entering an employee PIN on a shared tablet or phone
 * (SYSTEM_DESIGN §9.1: big targets, minimal typing). 72 px keys in a 3x4 grid, the PIN shown as
 * dots (never as digits), delete and a primary "Log in" key that is enabled from the minimum
 * length. A hardware keyboard works too (digits, Backspace, Enter) once the pad is focused.
 *
 * Props: `value`/`onChange` (controlled digit string), `minLength`/`maxLength` (from
 * `useConfig()`: the tenant PIN length), `onSubmit`, `loading`, `disabled`.
 */
import { useId, type KeyboardEvent } from 'react';
import { Button, Flex, theme, Typography } from 'antd';
import { CheckOutlined, DeleteOutlined } from '@ant-design/icons';
import { useLabels } from '@/i18n/labels';

/** Props of {@link PinKeypad}. */
export interface PinKeypadProps {
  /** The digits entered so far. */
  value: string;
  /** Called with the new digit string. */
  onChange: (value: string) => void;
  /** Called when the user taps "Log in" or presses Enter with a long enough PIN. */
  onSubmit: () => void;
  /** Shortest valid PIN; the submit key is disabled below it. */
  minLength: number;
  /** Longest valid PIN; further digits are ignored. */
  maxLength: number;
  /** Show a spinner on the submit key and ignore input. */
  loading?: boolean;
  /** Disable the whole pad. */
  disabled?: boolean;
}

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;
const KEY_SIZE = 72;

/** The PIN keypad. */
export function PinKeypad({
  value,
  onChange,
  onSubmit,
  minLength,
  maxLength,
  loading = false,
  disabled = false,
}: PinKeypadProps) {
  const { token } = theme.useToken();
  const t = useLabels();
  const titleId = useId();
  const locked = disabled || loading;
  const canSubmit = value.length >= minLength && !locked;

  const press = (digit: string) => {
    if (!locked && value.length < maxLength) onChange(value + digit);
  };
  const backspace = () => {
    if (!locked) onChange(value.slice(0, -1));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (/^\d$/.test(event.key)) {
      press(event.key);
    } else if (event.key === 'Backspace') {
      backspace();
    } else if (event.key === 'Enter' && canSubmit) {
      event.preventDefault();
      onSubmit();
    }
  };

  const keyStyle = { width: '100%', height: KEY_SIZE, fontSize: 28, fontWeight: 600 } as const;
  const dotCount = Math.max(minLength, value.length);

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      tabIndex={0}
      onKeyDown={onKeyDown}
      style={{ width: '100%', maxWidth: 360, margin: '0 auto', outlineOffset: 6 }}
    >
      <Typography.Text id={titleId} strong style={{ display: 'block', textAlign: 'center' }}>
        {t('login.pin.enter')}
      </Typography.Text>

      <Flex
        justify="center"
        gap={14}
        role="status"
        aria-label={t('login.pin.digits', { count: value.length })}
        style={{ height: 40, alignItems: 'center', margin: '12px 0 16px' }}
      >
        {Array.from({ length: dotCount }, (_, i) => (
          <span
            key={i}
            aria-hidden="true"
            style={{
              width: 18,
              height: 18,
              borderRadius: '50%',
              border: `2px solid ${token.colorPrimary}`,
              background: i < value.length ? token.colorPrimary : 'transparent',
            }}
          />
        ))}
      </Flex>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
        {DIGITS.map((digit) => (
          <Button
            key={digit}
            style={keyStyle}
            disabled={locked}
            aria-label={t('login.pin.key', { digit })}
            onClick={() => press(digit)}
          >
            {digit}
          </Button>
        ))}
        <Button
          style={keyStyle}
          disabled={locked || value.length === 0}
          icon={<DeleteOutlined />}
          aria-label={t('login.pin.delete')}
          onClick={backspace}
        />
        <Button
          style={keyStyle}
          disabled={locked}
          aria-label={t('login.pin.key', { digit: '0' })}
          onClick={() => press('0')}
        >
          0
        </Button>
        <Button
          type="primary"
          style={keyStyle}
          disabled={!canSubmit}
          loading={loading}
          icon={<CheckOutlined />}
          aria-label={t('login.pin.submit')}
          onClick={onSubmit}
        />
      </div>
    </div>
  );
}
