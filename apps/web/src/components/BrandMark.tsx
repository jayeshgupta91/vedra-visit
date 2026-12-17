/**
 * @file components/BrandMark.tsx
 * @module web/components
 *
 * The brand shown at the top of every area (guard, host, admin, auditor): the logo from
 * `useBranding().logoUrl` (the Vedra Tech mark by default) followed by the app name. Built from
 * plain elements, not antd Typography, because the guard layout uses it and the guard route has
 * a first-load budget (CONVENTIONS §7). When the branding has no logo, only the name shows.
 */
import type { CSSProperties } from 'react';
import { useBranding } from '@/theme/branding';

/** Props of {@link BrandMark}. */
export interface BrandMarkProps {
  /** Font size of the app name in px; the logo scales with it. Default 18. */
  size?: number;
  /** Hide the name and show the logo only (e.g. a collapsed side menu). */
  logoOnly?: boolean;
  /** Extra style for the outer element. */
  style?: CSSProperties;
}

/** Logo and app name, side by side; the name is cut with "…" when the space is narrow. */
export function BrandMark({ size = 18, logoOnly = false, style }: BrandMarkProps) {
  const { appName, logoUrl } = useBranding();
  // The Vedra mark is 4:3 (472 x 352); a height of 1.3x the font size lines up with the text.
  const height = Math.round(size * 1.3);
  return (
    <span
      style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0, ...style }}
      title={logoOnly ? appName : undefined}
    >
      {logoUrl && (
        <img
          src={logoUrl}
          alt={logoOnly ? appName : ''}
          height={height}
          width={Math.round((height * 472) / 352)}
          style={{ flex: 'none' }}
        />
      )}
      {!logoOnly && (
        <strong
          style={{
            fontSize: size,
            fontWeight: 700,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {appName}
        </strong>
      )}
    </span>
  );
}
