/**
 * @file features/admin/org/OrgDrawer.tsx
 * @module web/features/admin/org
 *
 * Shared shell of the organisation set-up drawers (site, gate, role): a side drawer that is at
 * most 520 px wide and full width on a phone, rebuilt on every open (`destroyOnHidden`, so typed
 * values never linger), plus `FormActions`, the Cancel / Save row that sticks to the bottom of the
 * drawer so the primary action is always reachable on a small screen.
 */
import type { ReactNode } from 'react';
import { Button, Drawer, Flex, theme } from 'antd';
import { useLabels } from '@/i18n/labels';

/** Props of {@link OrgDrawer}. */
export interface OrgDrawerProps {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  /** Wider panel for the permission checklist. */
  wide?: boolean;
  children: ReactNode;
}

/** A drawer: full width on a phone, at most 520 px (640 px when `wide`) elsewhere. */
export function OrgDrawer({ open, title, onClose, wide, children }: OrgDrawerProps) {
  return (
    <Drawer
      open={open}
      title={title}
      onClose={onClose}
      destroyOnHidden
      size={wide ? 'min(640px, 100vw)' : 'min(520px, 100vw)'}
    >
      {children}
    </Drawer>
  );
}

/** Props of {@link FormActions}. */
export interface FormActionsProps {
  onCancel: () => void;
  /** Text of the primary button. */
  saveText: string;
  busy?: boolean;
  /** Hides the primary button (read-only view). */
  readOnly?: boolean;
  /** Disables the primary button (nothing changed yet). */
  saveDisabled?: boolean;
}

/** Cancel + primary (submit) buttons, pinned to the bottom of the scrolling drawer body. */
export function FormActions({
  onCancel,
  saveText,
  busy,
  readOnly,
  saveDisabled,
}: FormActionsProps) {
  const t = useLabels();
  const { token } = theme.useToken();
  return (
    <Flex
      gap={8}
      justify="flex-end"
      style={{
        position: 'sticky',
        bottom: -token.paddingLG,
        margin: `0 -${token.paddingLG}px -${token.paddingLG}px`,
        padding: `${token.paddingSM}px ${token.paddingLG}px`,
        background: token.colorBgElevated,
        borderTop: `1px solid ${token.colorSplit}`,
      }}
    >
      <Button size="large" onClick={onCancel}>
        {readOnly ? t('common.close') : t('common.cancel')}
      </Button>
      {!readOnly && (
        <Button
          type="primary"
          size="large"
          htmlType="submit"
          loading={busy}
          disabled={saveDisabled}
        >
          {saveText}
        </Button>
      )}
    </Flex>
  );
}
