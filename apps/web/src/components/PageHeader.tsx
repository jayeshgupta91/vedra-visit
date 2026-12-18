/**
 * @file components/PageHeader.tsx
 * @module web/components
 *
 * The building blocks that give every admin screen the same look: `PageHeader` (title,
 * one-line description, primary action on the right), `FilterBar` (filters on the left, actions
 * on the right, in one bordered bar) and `StickyActions` (the Cancel / Save row of a long drawer
 * form, pinned to the bottom of the drawer while its body scrolls). Both only use Ant Design tokens, so they follow the
 * light, dark and high-contrast themes. On a phone the actions drop below the title and stretch
 * (the `eg-toolbar*` rules in styles.css).
 * Governing permission: none of their own; the screen that renders them decides.
 */
import type { CSSProperties, ReactNode } from 'react';
import { Flex, Typography, theme } from 'antd';

/** Props of {@link PageHeader}. */
export interface PageHeaderProps {
  /** Page title (one `h2`; the sider already names the area). */
  title: string;
  /** One line that says what the page is for. */
  description?: string;
  /** Primary (and secondary) actions, shown on the right; the primary one last. */
  actions?: ReactNode;
}

/** Title, description and actions of an admin page. */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <Flex
      justify="space-between"
      align="flex-start"
      gap={12}
      wrap
      className="eg-page-header"
      style={{ marginBottom: 20 }}
    >
      <div style={{ minWidth: 0, flex: '1 1 320px' }}>
        <Typography.Title level={2} style={{ margin: 0, fontSize: 24, lineHeight: 1.3 }}>
          {title}
        </Typography.Title>
        {description && (
          <Typography.Paragraph type="secondary" style={{ margin: '4px 0 0', maxWidth: 920 }}>
            {description}
          </Typography.Paragraph>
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
