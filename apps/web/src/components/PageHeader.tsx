/**
 * @file components/PageHeader.tsx
 * @module web/components
 *
 * The building blocks that give every admin screen the same look: `PageHeader` (title,
 * one-line description, primary action on the right), `FilterBar` (filters on the left, actions
 * on the right, in one bordered bar) and `StickyActions` (the Cancel / Save row of a long drawer
 * form, pinned to the bottom of the drawer while its body scrolls) and `SectionTitle` (the small
 * heading above a group of cards on the host and guard screens). They only use Ant Design tokens, so they follow the
 * light, dark and high-contrast themes. On a phone the actions drop below the title and stretch
 * (the `eg-toolbar*` rules in styles.css).
 * They are built from plain elements (not antd Typography) so the guard route can use them
 * without growing its first download (CONVENTIONS §7); the type styles match Typography.Title /
 * Paragraph. The host and guard screens use the same header (`size="large"` on the gate tablet).
 * Governing permission: none of their own; the screen that renders them decides.
 */
import type { CSSProperties, ReactNode } from 'react';
import { Flex, theme } from 'antd';

/** Props of {@link PageHeader}. */
export interface PageHeaderProps {
  /** Page title (one `h2`; the sider already names the area). */
  title: string;
  /** One line that says what the page is for. */
  description?: string;
  /** Primary (and secondary) actions, shown on the right; the primary one last. */
  actions?: ReactNode;
  /** `large` (28 px title) is for the guard's tablet screens; default 24 px. */
  size?: 'default' | 'large';
  /** Content above the title, e.g. a back link. */
  eyebrow?: ReactNode;
  /** Space below the header in px (default 20); use a small value inside a flex column that has its own gap. */
  marginBottom?: number;
}

/** Title, description and actions of a page (admin, host and guard). */
export function PageHeader({
  title,
  description,
  actions,
  size = 'default',
  eyebrow,
  marginBottom = 20,
}: PageHeaderProps) {
  const { token } = theme.useToken();
  return (
    <Flex
      justify="space-between"
      align="flex-start"
      gap={12}
      wrap
      className="eg-page-header"
      style={{ marginBottom }}
    >
      <div style={{ minWidth: 0, flex: '1 1 320px' }}>
        {eyebrow}
        <h2
          style={{
            margin: 0,
            fontSize: size === 'large' ? 28 : 24,
            fontWeight: 600,
            lineHeight: 1.3,
            color: token.colorTextHeading,
            overflowWrap: 'anywhere',
          }}
        >
          {title}
        </h2>
        {description && (
          <p
            style={{
              margin: '4px 0 0',
              maxWidth: 920,
              color: token.colorTextSecondary,
              overflowWrap: 'anywhere',
            }}
          >
            {description}
          </p>
        )}
      </div>
      {actions && (
        <Flex gap={8} align="center" wrap className="eg-toolbar-actions">
          {actions}
        </Flex>
      )}
    </Flex>
  );
}

/** Props of {@link FilterBar}. */
export interface FilterBarProps {
  /** The filter controls (they wrap; each keeps its own width). */
  children: ReactNode;
  /** Buttons at the right end (refresh, import ...). */
  actions?: ReactNode;
  style?: CSSProperties;
}

/** A bordered bar holding the filters of a list, with optional actions at the right. */
export function FilterBar({ children, actions, style }: FilterBarProps) {
  const { token } = theme.useToken();
  return (
    <Flex
      gap={12}
      wrap
      align="center"
      justify="space-between"
      className="eg-toolbar"
      style={{
        padding: 12,
        marginBottom: 16,
        background: token.colorBgContainer,
        border: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
        borderRadius: token.borderRadiusLG,
        ...style,
      }}
    >
      <Flex gap={12} wrap align="center" className="eg-filters">
        {children}
      </Flex>
      {actions && (
        <Flex gap={8} wrap align="center" className="eg-toolbar-actions">
          {actions}
        </Flex>
      )}
    </Flex>
  );
}

/** Props of {@link StickyActions}. */
export interface StickyActionsProps {
  children: ReactNode;
  /** Button alignment (default: right). */
  justify?: 'flex-start' | 'flex-end' | 'space-between';
}

/**
 * The action row at the end of a drawer form, kept in view at the bottom of the drawer body.
 * It stretches over the body's padding (`.eg-sticky-actions` in styles.css) so it reads as a footer.
 */
export function StickyActions({ children, justify = 'flex-end' }: StickyActionsProps) {
  const { token } = theme.useToken();
  return (
    <Flex
      gap={8}
      justify={justify}
      className="eg-sticky-actions"
      style={{
        background: token.colorBgElevated,
        borderTop: `${token.lineWidth}px solid ${token.colorBorderSecondary}`,
      }}
    >
      {children}
    </Flex>
  );
}

/** Props of {@link SectionTitle}. */
export interface SectionTitleProps {
  /** Group name, e.g. "Waiting for you". */
  children: ReactNode;
  /** Optional count shown in a small pill after the name. */
  count?: number;
}

/** The heading above a group of cards (an `h3`, 17 px, with an optional count pill). */
export function SectionTitle({ children, count }: SectionTitleProps) {
  const { token } = theme.useToken();
  return (
    <h3
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        margin: '8px 0 -4px',
        fontSize: 17,
        fontWeight: 600,
        lineHeight: 1.4,
        color: token.colorTextHeading,
      }}
    >
      {children}
      {count !== undefined && count > 0 && (
        <span
          style={{
            padding: '0 8px',
            minWidth: 24,
            textAlign: 'center',
            fontSize: 13,
            lineHeight: '22px',
            borderRadius: 11,
            background: token.colorPrimaryBg,
            color: token.colorPrimary,
          }}
        >
          {count}
        </span>
      )}
    </h3>
  );
}
