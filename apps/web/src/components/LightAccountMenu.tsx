/**
 * @file components/LightAccountMenu.tsx
 * @module web/components
 *
 * The account control of the guard header: the same look as the admin / host `AccountMenu` (an
 * avatar with the user's initials, name and role on a wide screen, a dropdown with "Switch
 * screen", "Install app" (while installable; a phone's header has no room for the button),
 * "Display and language" and "Log out") but built from native elements and inline
 * styles. antd's Dropdown, Avatar and Modal together would not fit the guard route's 250 KB
 * first-download budget (CONVENTIONS §7), so:
 *   - the menu is a plain absolutely positioned panel (Escape and an outside tap close it),
 *   - "Display and language" expands the theme and language switchers inside the panel; they load
 *     (lazy chunk, `PreferencesInline`) only when that row is first opened,
 *   - Log out reuses `useSignOut`, including the "unsent check-outs" confirmation.
 * Every row is at least 48 px tall (tablet at a gate). Device preferences contain no personal
 * data. No permission required.
 */
import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { theme } from 'antd';
import { useLocation, useNavigate } from 'react-router';
import { useAuth } from '@/auth/authContext';
import { AREA_PATH, areasFor, type RoleArea } from '@/auth/roles';
import { useLabels } from '@/i18n/labels';
import { initialsOf } from '@/lib/initials';
import { useSignOut } from './AccountButton';
import { useInstallAction } from './useInstallAction';

const LazyPreferences = lazy(() =>
  import('./PreferencesInline').then((m) => ({ default: m.PreferencesPanel })),
);

/** A 12 px chevron, drawn inline (no icon chunk in the guard's first download). */
function Chevron({ up }: { up: boolean }) {
  return (
    <svg
      viewBox="0 0 12 12"
      width="10"
      height="10"
      aria-hidden="true"
      focusable="false"
      style={{ transform: up ? 'rotate(180deg)' : undefined, flex: 'none' }}
    >
      <path d="M2 4l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

/** Props of {@link LightAccountMenu}. */
export interface LightAccountMenuProps {
  /** Avatar only (phones); the name and role are still in the panel. */
  compact?: boolean;
}

/** Avatar + name + role button with the native account panel (see file header). */
export function LightAccountMenu({ compact = false }: LightAccountMenuProps) {
  const t = useLabels();
  const { token } = theme.useToken();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { signOut, busy } = useSignOut();
  const [open, setOpen] = useState(false);
  const [prefs, setPrefs] = useState(false);
  const install = useInstallAction();
  const root = useRef<HTMLDivElement>(null);
  const panelId = useId();

  // Outside tap and Escape close the panel; Escape hands focus back to the trigger.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      root.current?.querySelector<HTMLButtonElement>('button[aria-haspopup]')?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!user) return null;
  const areas = areasFor(user);
  const current = (pathname.split('/')[1] ?? '') as RoleArea;
  const height = 44;

  const row: CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    width: '100%',
    minHeight: 48,
    padding: '0 12px',
    border: 'none',
    borderRadius: token.borderRadius,
    background: 'transparent',
    color: token.colorText,
    font: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
  };
  const caption: CSSProperties = {
    padding: '8px 12px 4px',
    fontSize: 12,
    color: token.colorTextSecondary,
  };
  const divider: ReactNode = (
    <div
      role="separator"
      style={{
        height: token.lineWidth,
        margin: '6px 0',
        background: token.colorBorderSecondary,
      }}
    />
  );

  return (
    <div ref={root} style={{ position: 'relative' }}>
      <button
        type="button"
        aria-label={`${t('account.menu')}: ${user.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((v) => !v)}
        className="eg-menu-trigger"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 10,
          height,
          minWidth: height,
          justifyContent: 'center',
          padding: compact ? 4 : '0 12px 0 6px',
          border: `${token.lineWidth}px solid ${compact ? 'transparent' : token.colorBorderSecondary}`,
          borderRadius: height,
          background: 'transparent',
          color: token.colorText,
          font: 'inherit',
          cursor: 'pointer',
          maxWidth: 260,
        }}
      >
        <span
          aria-hidden="true"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flex: 'none',
            width: 32,
            height: 32,
            borderRadius: '50%',
            background: token.colorPrimary,
            color: token.colorTextLightSolid,
            fontSize: 14,
            fontWeight: 600,
          }}
        >
          {initialsOf(user.name)}
        </span>
        {!compact && (
          <>
            <span
              style={{ display: 'flex', flexDirection: 'column', minWidth: 0, textAlign: 'start' }}
            >
              <span
                style={{
                  fontWeight: 600,
                  lineHeight: 1.2,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {user.name}
              </span>
              <span
                style={{
                  fontSize: 12,
                  lineHeight: 1.2,
                  color: token.colorTextSecondary,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {user.role.name}
              </span>
            </span>
            <span style={{ color: token.colorTextSecondary, display: 'inline-flex' }}>
              <Chevron up={open} />
            </span>
          </>
        )}
      </button>
      {open && (
        <div
          id={panelId}
          role="menu"
          style={{
            position: 'absolute',
            insetInlineEnd: 0,
            top: 'calc(100% + 8px)',
            zIndex: 1050,
            width: 'min(300px, calc(100vw - 16px))',
            padding: 6,
            background: token.colorBgElevated,
            border: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
            borderRadius: token.borderRadiusLG,
            boxShadow: token.boxShadowSecondary,
          }}
        >
          <div style={{ padding: '8px 12px' }}>
            <strong style={{ display: 'block', overflowWrap: 'anywhere' }}>{user.name}</strong>
            <span style={{ fontSize: 12, color: token.colorTextSecondary }}>{user.role.name}</span>
          </div>
          {divider}
          {areas.length > 1 && (
            <>
              <div style={caption}>{t('common.switchArea')}</div>
              {areas.map((a) => (
                <button
                  key={a}
                  type="button"
                  role="menuitem"
                  className="eg-menu-item"
                  style={{ ...row, fontWeight: a === current ? 600 : 400 }}
                  onClick={() => {
                    setOpen(false);
                    if (a !== current) void navigate(AREA_PATH[a]);
                  }}
                >
                  <span aria-hidden="true" style={{ width: 16, color: token.colorPrimary }}>
                    {a === current ? '✓' : ''}
                  </span>
                  {t(`role.${a}`)}
                </button>
              ))}
              {divider}
            </>
          )}
          {install.available && (
            <button
              type="button"
              role="menuitem"
              className="eg-menu-item"
              style={row}
              onClick={() => {
                setOpen(false);
                install.run();
              }}
            >
              {t('pwa.install')}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="eg-menu-item"
            style={row}
            aria-expanded={prefs}
            onClick={() => setPrefs((v) => !v)}
          >
            <span style={{ flex: 1 }}>{t('prefs.open')}</span>
            <Chevron up={prefs} />
          </button>
          {prefs && (
            <div style={{ padding: '4px 12px 12px' }}>
              <Suspense fallback={<span style={{ color: token.colorTextSecondary }}>…</span>}>
                <LazyPreferences />
              </Suspense>
            </div>
          )}
          {divider}
          <button
            type="button"
            role="menuitem"
            className="eg-menu-item"
            style={{ ...row, color: token.colorError }}
            disabled={busy}
            onClick={signOut}
          >
            {t('common.logout')}
          </button>
        </div>
      )}
      {install.guide}
    </div>
  );
}
