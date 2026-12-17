/**
 * @file components/GateSelector.tsx
 * @module web/components
 *
 * A small gate picker for the guard header: which gate is this tablet standing at. The choice is
 * remembered on the device and sent as `x-gate-id` on check-in and check-out (api/gate.ts). Hidden
 * when the API lists fewer than two gates (nothing to choose). It is a native `<select>` on
 * purpose: it gives the tablet's own big picker and keeps the Ant Design Select (about 50 KB gz)
 * out of the guard route budget. Governing permission: the guard area.
 */
import { theme } from 'antd';
import { EnvironmentOutlined } from '@ant-design/icons';
import { useGates, useSelectedGate } from '@/api/gate';
import { useLabel } from '@/i18n/labels';

/** Gate selector for the guard header. */
export function GateSelector() {
  const gates = useGates();
  const { gateId, setGateId } = useSelectedGate();
  const { token } = theme.useToken();
  const label = useLabel('guard.gate');
  if (gates.length < 2) return null;
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <EnvironmentOutlined aria-hidden="true" />
      <select
        aria-label={label}
        value={gateId ?? ''}
        onChange={(e) => setGateId(e.target.value)}
        style={{
          minHeight: 44,
          padding: '0 12px',
          fontSize: 16,
          borderRadius: token.borderRadius,
          border: `${token.lineWidth}px solid ${token.colorBorder}`,
          background: token.colorBgContainer,
          color: token.colorText,
        }}
      >
        {gates.map((g) => (
          <option key={g.id} value={g.id}>
            {g.name}
          </option>
        ))}
      </select>
    </label>
  );
}
