/**
 * @file components/GateSelector.tsx
 * @module web/components
 *
 * A small gate picker for the guard header: which gate is this tablet standing at. The choice is
 * remembered on the device and sent as `x-gate-id` on check-in and check-out (api/gate.ts). Hidden
 * when the API lists fewer than two gates (nothing to choose). It is a native `<select>` on
 * purpose: it gives the tablet's own big picker and keeps the Ant Design Select (about 50 KB gz)
 * out of the guard route budget. `GateClosedNotice` is the bar under the header that says the
 * remembered gate was closed. Governing permission: the guard area.
 */
import { theme } from 'antd';
import { EnvironmentOutlined } from '@ant-design/icons';
import { dismissGateNotice, useGateNotice, useGates, useSelectedGate } from '@/api/gate';
import { useLabel, useLabels } from '@/i18n/labels';

/**
 * "The gate you were at is closed" bar, shown full width under the guard header (not inside it:
 * in the header it squeezed the brand and the other controls). Tap to dismiss.
 */
export function GateClosedNotice() {
  const { token } = theme.useToken();
  const t = useLabels();
  const notice = useGateNotice();
  if (!notice) return null;
  return (
    <button
      type="button"
      role="status"
      onClick={dismissGateNotice}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        width: '100%',
        minHeight: 44,
        padding: '8px 20px',
        fontSize: 15,
        textAlign: 'left',
        border: 'none',
        borderBottom: `${token.lineWidth}px solid ${token.colorWarning}`,
        background: token.colorWarningBg,
        color: token.colorText,
        cursor: 'pointer',
      }}
    >
      <span>{t('guard.gate.closed', { name: notice.name })}</span>
      <span aria-hidden="true" style={{ fontSize: 18, opacity: 0.7 }}>
        ×
      </span>
    </button>
  );
}

/** Gate selector for the guard header. */
export function GateSelector() {
  const gates = useGates();
  const { gateId, setGateId } = useSelectedGate();
  const { token } = theme.useToken();
  const label = useLabel('guard.gate');
  if (gates.length < 2) return null;
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <EnvironmentOutlined aria-hidden="true" className="eg-gate-icon" />
      <select
        aria-label={label}
        value={gateId ?? ''}
        onChange={(e) => setGateId(e.target.value)}
        style={{
          minHeight: 44,
          // Never wider than a third of a phone screen; the long gate name is cut by the picker.
          maxWidth: 'min(200px, 34vw)',
          padding: '0 8px',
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
