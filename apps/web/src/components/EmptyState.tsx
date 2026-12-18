/**
 * @file components/EmptyState.tsx
 * @module web/components
 *
 * The one "nothing here yet" view of every list, table and card screen (SYSTEM_DESIGN §9.1: a
 * screen is never a blank box). It says what the list is for and offers at most ONE next action
 * ("Add the first user"), so a new tenant is never left wondering what to do. Built on Ant
 * Design's `Empty` so the illustration follows the dark / high-contrast themes.
 * Governing permission: none of its own; the caller decides whether to pass an `action` (hide it
 * when the user may not create the thing, with `<Can>`).
 */
import { Button, Empty } from 'antd';
import type { ReactNode } from 'react';

/** The single call to action of an {@link EmptyState}. */
export interface EmptyStateAction {
  /** Button text, e.g. "Add user". */
  label: string;
  /** Called when the button is pressed. */
  onClick: () => void;
  /** Optional leading icon. */
  icon?: ReactNode;
}

/** Props of {@link EmptyState}. */
export interface EmptyStateProps {
  /** What is (not) here, in plain language, e.g. "No staff logins yet." */
  title: string;
  /** Optional second line: what the list is for or how to fill it. */
  description?: string;
  /** Optional single next step. */
  action?: EmptyStateAction;
}

/**
 * A purposeful empty state: title, optional hint, optional single action (48 px target).
 *
 * @param props - See {@link EmptyStateProps}.
 */
export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <Empty
      className="eg-empty"
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={
        <span>
          <strong>{title}</strong>
          {description && (
            <>
              <br />
              <span style={{ opacity: 0.75 }}>{description}</span>
            </>
          )}
        </span>
      }
    >
      {action && (
        <Button type="primary" size="large" icon={action.icon} onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </Empty>
  );
}
