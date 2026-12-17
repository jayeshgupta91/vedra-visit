/**
 * @file components/BigTile.tsx
 * @module web/components
 *
 * A large tappable tile (icon, title, one-line description) for the guard home screen. At least
 * 160 px tall, the whole tile is the link. Meaning comes from icon + text, not colour alone.
 */
import type { ReactNode } from 'react';
import { theme } from 'antd';
import { Link } from 'react-router';

/** Props of {@link BigTile}. */
export interface BigTileProps {
  /** Destination path. */
  to: string;
  /** Large icon. */
  icon: ReactNode;
  /** Tile title. */
  title: string;
  /** One-line description. */
  description?: string;
}

/** A big navigation tile. */
export function BigTile({ to, icon, title, description }: BigTileProps) {
  const { token } = theme.useToken();
  return (
    <Link
      to={to}
      style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: 8,
        minHeight: 180,
        padding: 24,
        borderRadius: token.borderRadiusLG * 1.5,
        border: `${token.lineWidth * 2}px solid ${token.colorPrimary}`,
        background: token.colorBgContainer,
        color: token.colorText,
        textDecoration: 'none',
      }}
    >
      <span style={{ fontSize: 56, lineHeight: 1, color: token.colorPrimary }} aria-hidden="true">
        {icon}
      </span>
      {/* Plain spans (not antd Typography) keep the guard's first-load bundle small. */}
      <strong style={{ fontSize: 28, lineHeight: 1.2 }}>{title}</strong>
      {description && <span style={{ opacity: 0.65 }}>{description}</span>}
    </Link>
  );
}
