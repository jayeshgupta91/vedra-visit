/**
 * @file components/UpdatePrompt.tsx
 * @module web/components
 *
 * "Update available: Reload" bar (SYSTEM_DESIGN §9.2). Shown when a new service worker is
 * waiting. The Reload button stays disabled while a form is in progress (pwa/busy.ts), with a
 * hint saying why. Usually nobody needs to tap it: on every screen the update is applied by
 * itself when the app goes to the background or after ~2 idle minutes, never mid-form
 * (pwa/idleUpdate.ts, config `pwa.guardAutoUpdateIdleMinutes`).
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
