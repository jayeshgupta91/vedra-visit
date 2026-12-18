/**
 * @file components/UpdatePrompt.tsx
 * @module web/components
 *
 * "Update available: Reload" bar (SYSTEM_DESIGN §9.2). Shown when a new service worker is
 * waiting. It never reloads by itself, and the Reload button stays disabled while a form is in
 * progress (pwa/busy.ts), with a hint saying why. The exception is the guard tablet: on guard
 * screens the update is applied by itself after ~2 idle minutes with no check-in in progress
 * (pwa/idleUpdate.ts, config `guardAutoUpdateIdleMinutes`).
 */
import { Alert, Button, Flex } from 'antd';
import { useLabel } from '@/i18n/labels';
import { useAnyFormInProgress } from '@/pwa/busy';
import { useIdleAutoUpdate } from '@/pwa/idleUpdate';
import { applyUpdate, useUpdateAvailable } from '@/pwa/serviceWorker';

/** The update bar, or nothing when the app is up to date. */
export function UpdatePrompt() {
  useIdleAutoUpdate();
  const available = useUpdateAvailable();
  const busy = useAnyFormInProgress();
  const text = useLabel('pwa.update.text');
  const busyText = useLabel('pwa.update.busy');
  const reload = useLabel('pwa.update.reload');
  if (!available) return null;
  return (
    <Alert
      banner
      showIcon
      type="info"
      role="status"
      style={{ position: 'sticky', top: 0, zIndex: 1000 }}
      title={
        <Flex align="center" justify="space-between" gap={12} wrap>
          <span>{busy ? `${text} ${busyText}` : text}</span>
          <Button type="primary" size="large" disabled={busy} onClick={applyUpdate}>
            {reload}
          </Button>
        </Flex>
      }
    />
  );
}
