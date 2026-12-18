/**
 * @file components/BigTile.tsx
 * @module web/components
 *
 * A large tappable tile (icon in a tinted square, title, one-line description, an arrow) for the
 * guard home screen. At least 150 px tall, the whole tile is the link; hover and press states come
 * from the `eg-tile` rules in styles.css. Meaning comes from icon + text, not colour alone.
 * Plain elements and tokens only (the guard's first download is size-limited).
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
      className="eg-tile"
      style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: 16,
        minHeight: 168,
        padding: 20,
        borderRadius: token.borderRadiusLG,
        border: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
        background: token.colorBgContainer,
        color: token.colorText,
        textDecoration: 'none',
      }}
    >
      <span
        aria-hidden="true"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 64,
          height: 64,
          borderRadius: token.borderRadiusLG,
          background: token.colorPrimaryBg,
          color: token.colorPrimary,
          fontSize: 32,
          lineHeight: 1,
        }}
      >
        {icon}
      </span>
      <span style={{ display: 'flex', alignItems: 'flex-end', gap: 12 }}>
        <span style={{ flex: 1, minWidth: 0 }}>
          {/* Plain spans (not antd Typography) keep the guard's first-load bundle small. */}
          <strong style={{ display: 'block', fontSize: 24, lineHeight: 1.25 }}>{title}</strong>
          {description && (
            <span style={{ display: 'block', marginTop: 4, color: token.colorTextSecondary }}>
              {description}
            </span>
          )}
        </span>
        <span aria-hidden="true" style={{ fontSize: 24, color: token.colorTextTertiary }}>
          →
        </span>
      </span>
    </Link>
  );
}
