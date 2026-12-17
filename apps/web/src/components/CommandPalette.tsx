/**
 * @file components/CommandPalette.tsx
 * @module web/components
 *
 * Ctrl+K (or Cmd+K) quick-jump palette for admins (SYSTEM_DESIGN §9.1 "keyboard path for
 * admins"). Type to filter the screens the user may open, arrows move, Enter opens. Skeleton for
 * step 1: it lists the admin navigation; later steps add individual settings, visits and users
 * to the index. Governing permission: each entry's own permission (hidden when missing).
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Input, Modal, Typography, type InputRef } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router';
import { hasPermission, useAuth } from '@/auth/authContext';
import { useLabel, useLabels } from '@/i18n/labels';
import type { NavItem } from '@/layouts/navConfig';

/** Props of {@link CommandPalette}. */
export interface CommandPaletteProps {
  /** Whether the palette is open. */
  open: boolean;
  /** Called to close it (Esc, click outside, after choosing). */
  onClose: () => void;
  /** The entries to search (already the admin navigation). */
  items: readonly NavItem[];
}

/** The command palette modal. */
export function CommandPalette({ open, onClose, items }: CommandPaletteProps) {
  const t = useLabels();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<InputRef>(null);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items
      .filter((item) => hasPermission(user, item.permission ?? []))
      .filter((item) => t(item.labelKey).toLowerCase().includes(q));
  }, [items, query, t, user]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const go = (item: NavItem | undefined) => {
    if (!item) return;
    onClose();
    setQuery('');
    void navigate(item.path);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      go(results[active]);
    }
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      closable={false}
      title={useLabel('admin.palette.title')}
      afterOpenChange={(visible) => visible && inputRef.current?.focus()}
      destroyOnHidden
    >
      <Input
        ref={inputRef}
        size="large"
        prefix={<SearchOutlined />}
        value={query}
        placeholder={t('admin.palette.placeholder')}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded="true"
        aria-controls="eg-palette-list"
      />
      <ul
        id="eg-palette-list"
        role="listbox"
        style={{ listStyle: 'none', margin: '12px 0 0', padding: 0 }}
      >
        {results.map((item, index) => (
          <li
            key={item.key}
            role="option"
            aria-selected={index === active}
            onMouseEnter={() => setActive(index)}
            onClick={() => go(item)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              minHeight: 48,
              padding: '0 12px',
              borderRadius: 8,
              cursor: 'pointer',
              fontWeight: index === active ? 700 : 400,
              background: index === active ? 'var(--ant-color-primary-bg)' : 'transparent',
            }}
          >
            <span aria-hidden="true">{item.icon}</span>
            {t(item.labelKey)}
          </li>
        ))}
        {results.length === 0 && (
          <Typography.Text type="secondary">{t('admin.palette.empty')}</Typography.Text>
        )}
      </ul>
      <Typography.Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
        {t('admin.palette.hint')}
      </Typography.Text>
    </Modal>
  );
}
