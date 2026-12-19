/**
 * @file components/VisitorMobile.tsx
 * @module web/components
 *
 * A visitor's mobile number on host, supervisor and admin screens (ADR-049). The API adds the full
 * number (`visitor.mobile`) only for users with `visitor.mobile_view` (every default role except
 * GUARD); everyone else gets just `mobileMasked` (`98xxxxxx21`). So screens show
 * `mobile ?? mobileMasked` (`lib/visitorMobile.ts`), and a full number is a `tel:` link the user
 * can tap to call.
 *
 * Not used on the printed badge (BadgeCard) or the offline evacuation list: those always use the
 * masked number, because a badge is handed to the visitor and the offline copy stays on a device.
 */
import type { CSSProperties } from 'react';
import { Typography } from 'antd';
import type { VisitorMobileFields } from '@/lib/visitorMobile';

/** Props of {@link VisitorMobile}. */
export interface VisitorMobileProps {
  visitor: VisitorMobileFields;
  style?: CSSProperties;
}

/**
 * Shows the visitor's mobile: a tappable `tel:` link when the full number is known, otherwise the
 * masked number as secondary text. Governing permission: `visitor.mobile_view` (decided by the API).
 */
export function VisitorMobile({ visitor, style }: VisitorMobileProps) {
  if (!visitor.mobile) {
    return (
      <Typography.Text type="secondary" style={style}>
        {visitor.mobileMasked}
      </Typography.Text>
    );
  }
  return (
    <Typography.Link
      href={`tel:${visitor.mobile}`}
      style={style}
      // The number often sits inside a clickable row or card: calling must not also open it.
      onClick={(e) => e.stopPropagation()}
    >
      {visitor.mobile}
    </Typography.Link>
  );
}
