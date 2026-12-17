/**
 * @file pages/guard/checkin/NumberPad.tsx
 * @module web/pages/guard/checkin
 *
 * Large on-screen numeric keypad (72 px keys) for the visitor's mobile number, shown as a big
 * spaced display (`98765 43210`). A hardware keyboard also works (digits, Backspace) while the
 * mobile step is open. Controlled: `value` / `onChange`; `maxLength` defaults to 10.
 */
import { useEffect } from 'react';
import { Button, Flex, theme, Typography } from 'antd';
import { DeleteOutlined } from '@ant-design/icons';
import { useLabel } from '@/i18n/labels';

/** Props of {@link NumberPad}. */
export interface NumberPadProps {
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  disabled?: boolean;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'clear', '0', 'back'] as const;

/** Mobile-number keypad with display. */
export function NumberPad({ value, onChange, maxLength = 10, disabled }: NumberPadProps) {
  const { token } = theme.useToken();
  const placeholder = useLabel('checkin.mobile.placeholder');
  const clearLabel = useLabel('login.pin.clear');
  const backLabel = useLabel('login.pin.delete');

  // Hardware keyboard (desktop / tablet with keyboard).
  useEffect(() => {
    if (disabled) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (/^\d$/.test(e.key) && value.length < maxLength) onChange(value + e.key);
      else if (e.key === 'Backspace') onChange(value.slice(0, -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [value, onChange, maxLength, disabled]);

  const press = (key: (typeof KEYS)[number]) => {
    if (key === 'clear') onChange('');
    else if (key === 'back') onChange(value.slice(0, -1));
    else if (value.length < maxLength) onChange(value + key);
  };

  const shown = value.length > 5 ? `${value.slice(0, 5)} ${value.slice(5)}` : value;

  return (
    <Flex vertical align="center" gap={16}>
      <div
        role="status"
        aria-live="polite"
        style={{
          minWidth: 320,
          textAlign: 'center',
          padding: '12px 24px',
          borderRadius: 12,
          border: `2px solid ${token.colorPrimary}`,
          background: token.colorBgContainer,
        }}
      >
        <Typography.Text
          style={{ fontSize: 40, fontVariantNumeric: 'tabular-nums', letterSpacing: 4 }}
          type={value ? undefined : 'secondary'}
        >
          {shown || placeholder}
        </Typography.Text>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 88px)', gap: 12 }}>
        {KEYS.map((key) => (
          <Button
            key={key}
            size="large"
            disabled={disabled}
            aria-label={key === 'clear' ? clearLabel : key === 'back' ? backLabel : key}
            onClick={() => press(key)}
            style={{ height: 72, fontSize: 28, fontWeight: 600 }}
            type={key === 'clear' || key === 'back' ? 'default' : 'default'}
          >
            {key === 'back' ? <DeleteOutlined /> : key === 'clear' ? 'C' : key}
          </Button>
        ))}
      </div>
    </Flex>
  );
}
