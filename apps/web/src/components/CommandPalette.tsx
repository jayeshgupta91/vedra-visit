/**
 * @file components/CommandPalette.tsx
 * @module web/components
 *
 * Ctrl+K (or Cmd+K) quick-jump palette of the admin console (SYSTEM_DESIGN §9.1 "keyboard path
 * for admins"). One search box finds three kinds of things, grouped:
 *   - Screens: every navigation destination of every role area (admin, gate, host, auditor) that
 *     the user may open;
 *   - Visits: the visit search (`GET /visits?q=`), shown from 2 letters, for users with
 *     `visit.view`; choosing one opens the visit detail drawer in place;
 *   - People: staff logins (`user.manage`) and employees (`user.manage` + `org.manage`); choosing
 *     one opens Users with the search already filled in.
 * Keyboard first: type, Up/Down move, Enter opens, Esc closes. This module is a lazy chunk
 * (AdminLayout loads it on the first Ctrl+K or click), so none of it is in the first download.
 * Governing permission: each entry's own permission (entries and searches are skipped without it);
 * another area's screens appear only when the area's route would open (`canOpenArea`), and an
 * entry with `requiresConfig` only while that setting is on.
 * The API enforces the same permissions on every call.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Input, Modal, Typography, type InputRef } from 'antd';
import { SearchOutlined, TeamOutlined, UserOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router';
import { useAdminUsers } from '@/api/adminUsers';
import { useVisitList } from '@/api/visits';
import { hasPermission, useAuth } from '@/auth/authContext';
import { canOpenArea, type RoleArea } from '@/auth/roles';
import { useConfig } from '@/config/appConfig';
import { VisitDetailDrawer } from '@/features/visit/VisitDetailDrawer';
import { useLabel, useLabels } from '@/i18n/labels';
import type { LabelKey } from '@/i18n/en';
import { GUARD_NAV, HOST_NAV, type NavItem } from '@/layouts/navConfig';
import { AUDITOR_NAV } from '@/layouts/navConfigAdmin';
import { useDebouncedValue } from '@/lib/useDebouncedValue';

/** Props of {@link CommandPalette}. */
export interface CommandPaletteProps {
  /** Whether the palette is open. */
  open: boolean;
  /** Called to close it (Esc, click outside, after choosing). */
  onClose: () => void;
  /** The admin navigation (listed first, without an area tag). */
  items: readonly NavItem[];
}

type Group = 'screens' | 'visits' | 'people';

/** One selectable row of the palette. */
interface Entry {
  id: string;
  group: Group;
  label: string;
  /** Small grey text after the label (area, status, kind). */
  hint?: string;
  icon: ReactNode;
  run: () => void;
}

/** Minimum letters before visits and people are searched on the server. */
const MIN_SEARCH_CHARS = 2;
/** Rows shown per searched kind. */
const PER_KIND = 5;

/** The palette's other areas: the area (opened only when `canOpenArea`), label key and nav list. */
const OTHER_AREAS: readonly {
  area: RoleArea;
  labelKey: LabelKey;
  items: readonly NavItem[];
}[] = [
  { area: 'guard', labelKey: 'palette.area.guard', items: GUARD_NAV },
  { area: 'host', labelKey: 'palette.area.host', items: HOST_NAV },
  { area: 'auditor', labelKey: 'palette.area.auditor', items: AUDITOR_NAV },
];

/** The command palette modal (screens, visits and people). */
export function CommandPalette({ open, onClose, items }: CommandPaletteProps) {
  const t = useLabels();
  const navigate = useNavigate();
  const { user } = useAuth();
  const config = useConfig();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [visitId, setVisitId] = useState<string | null>(null);
  const inputRef = useRef<InputRef>(null);

  const q = query.trim();
  const debounced = useDebouncedValue(q, 250);
  const searching = q.length >= MIN_SEARCH_CHARS;
  const ready = debounced.length >= MIN_SEARCH_CHARS && debounced === q;
  const canVisits = hasPermission(user, 'visit.view');
  const canUsers = hasPermission(user, 'user.manage');

  const visits = useVisitList({ q: debounced }, open && ready && canVisits);
  const users = useAdminUsers({ search: debounced }, open && ready && canUsers);
  const loading = ready && (visits.isFetching || users.isFetching) && searching;

  // No useMemo: the React Compiler memoises this derivation.
  const entries: Entry[] = (() => {
    const needle = q.toLowerCase();
    const go = (path: string) => () => {
      onClose();
      setQuery('');
      void navigate(path);
    };
    const seen = new Set<string>();
    const screens: Entry[] = [];
    const add = (item: NavItem, area?: { labelKey: LabelKey }) => {
      if (seen.has(item.path) || !hasPermission(user, item.permission ?? [])) return;
      // Same as the host bottom nav: e.g. Invites is not offered while invites are switched off.
      if (item.requiresConfig && !config[item.requiresConfig]) return;
      const label = t(item.labelKey);
      const areaText = area ? t(area.labelKey) : undefined;
      if (needle && !`${label} ${areaText ?? ''}`.toLowerCase().includes(needle)) return;
      seen.add(item.path);
      screens.push({
        id: `screen-${item.path}`,
        group: 'screens',
        label,
        hint: areaText,
        icon: item.icon,
        run: go(item.path),
      });
    };
    items.forEach((item) => add(item));
    // The same rule as the area's route guard (canOpenArea): e.g. no host screens for a user who
    // does not receive visitors, whose "My visitors" could only be empty.
    for (const a of OTHER_AREAS) {
      if (user && canOpenArea(user, a.area)) a.items.forEach((item) => add(item, a));
    }

    const visitEntries: Entry[] = !ready
      ? []
      : (visits.data ?? []).slice(0, PER_KIND).map((v) => ({
          id: `visit-${v.id}`,
          group: 'visits' as const,
          label: v.visitor.fullName,
          hint: `${v.visitorType.name} · ${t(`status.${v.status}` as LabelKey)}`,
          icon: <TeamOutlined />,
          run: () => {
            onClose();
            setQuery('');
            setVisitId(v.id);
          },
        }));
    const people: Entry[] = !ready
      ? []
      : (users.data ?? []).slice(0, PER_KIND).map((u) => ({
          id: `user-${u.id}`,
          group: 'people' as const,
          label: u.name,
          hint: u.role.name,
          icon: <UserOutlined />,
          run: go(`/admin/users?q=${encodeURIComponent(debounced)}`),
        }));
    return [...screens, ...visitEntries, ...people];
  })();

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  // Keep the highlighted row valid when the list shrinks or grows.
  const current = Math.min(active, Math.max(entries.length - 1, 0));

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive(Math.min(current + 1, entries.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(Math.max(current - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      entries[current]?.run();
    }
  };

  const groupLabel: Record<Group, LabelKey> = {
    screens: 'palette.group.screens',
    visits: 'palette.group.visits',
    people: 'palette.group.people',
  };

  return (
    <>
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
          aria-activedescendant={entries[current] ? `eg-opt-${entries[current].id}` : undefined}
        />
        <ul
          id="eg-palette-list"
          role="listbox"
          style={{ listStyle: 'none', margin: '12px 0 0', padding: 0 }}
        >
          {entries.map((entry, index) => (
            <li key={entry.id} role="presentation" style={{ listStyle: 'none' }}>
              {(index === 0 || entries[index - 1]?.group !== entry.group) && (
                <Typography.Text
                  type="secondary"
                  style={{ display: 'block', margin: '8px 12px 2px', fontSize: 12 }}
                >
                  {t(groupLabel[entry.group])}
                </Typography.Text>
              )}
              <div
                id={`eg-opt-${entry.id}`}
                role="option"
                aria-selected={index === current}
                onMouseEnter={() => setActive(index)}
                onClick={entry.run}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  minHeight: 48,
                  padding: '0 12px',
                  borderRadius: 8,
                  cursor: 'pointer',
                  fontWeight: index === current ? 700 : 400,
                  background: index === current ? 'var(--ant-color-primary-bg)' : 'transparent',
                }}
              >
                <span aria-hidden="true">{entry.icon}</span>
                <span>{entry.label}</span>
                {entry.hint && <Typography.Text type="secondary">{entry.hint}</Typography.Text>}
              </div>
            </li>
          ))}
        </ul>
        {entries.length === 0 && (
          <Typography.Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
            {loading ? t('palette.searching') : t('admin.palette.empty')}
          </Typography.Text>
        )}
        {entries.length > 0 && loading && (
          <Typography.Text type="secondary" style={{ display: 'block', marginTop: 8 }}>
            {t('palette.searching')}
          </Typography.Text>
        )}
        <Typography.Text type="secondary" style={{ display: 'block', marginTop: 12 }}>
          {q.length > 0 && !searching ? t('palette.typeMore') : t('admin.palette.hint')}
        </Typography.Text>
      </Modal>
      <VisitDetailDrawer visitId={visitId} onClose={() => setVisitId(null)} />
    </>
  );
}
