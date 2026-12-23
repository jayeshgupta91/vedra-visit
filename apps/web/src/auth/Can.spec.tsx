/**
 * @file auth/Can.spec.tsx
 * @module web/auth
 *
 * The permission gate: `<Can>` shows/hides by `user.permissions`, `<RequirePermission>` redirects
 * anonymous users to /login and shows "no access" when the permission is missing, and the role
 * landing logic picks the right area. `<RequireArea>` sends a direct link to an unusable area home.
 */
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { AuthUser, Permission } from '@entrygate/shared';
import { Can, RequireArea, RequirePermission } from './Can';
import { AuthContext, hasPermission, type AuthContextValue } from './authContext';
import { areaFor, landingPathFor } from './roles';

function makeUser(roleCode: string, permissions: Permission[], employeeId?: string): AuthUser {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Test User',
    role: { code: roleCode, name: roleCode },
    permissions,
    tenant: { id: '00000000-0000-4000-8000-0000000000a1', name: 'Demo', slug: 'demo' },
    sites: [],
    ...(employeeId ? { employeeId } : {}),
  };
}

function withAuth(user: AuthUser | null, children: ReactNode, status?: AuthContextValue['status']) {
  const value: AuthContextValue = {
    status: status ?? (user ? 'authenticated' : 'anonymous'),
    user,
    login: () => Promise.reject(new Error('unused')),
    logout: () => Promise.resolve(),
  };
  return <AuthContext value={value}>{children}</AuthContext>;
}

describe('<Can>', () => {
  it('renders children when the user has the permission', () => {
    render(
      withAuth(makeUser('GUARD', ['visit.checkin']), <Can permission="visit.checkin">secret</Can>),
    );
    expect(screen.getByText('secret')).toBeInTheDocument();
  });

  it('renders the fallback when the permission is missing', () => {
    render(
      withAuth(
        makeUser('GUARD', ['visit.view']),
        <Can permission="config.manage" fallback="nope">
          secret
        </Can>,
      ),
    );
    expect(screen.queryByText('secret')).not.toBeInTheDocument();
    expect(screen.getByText('nope')).toBeInTheDocument();
  });

  it('accepts a list where any permission is enough', () => {
    render(
      withAuth(
        makeUser('X', ['audit.view']),
        <Can permission={['config.manage', 'audit.view']}>either</Can>,
      ),
    );
    expect(screen.getByText('either')).toBeInTheDocument();
  });

  it('hides everything from a logged-out user, even with no permission required', () => {
    render(withAuth(null, <Can permission={[]}>hidden</Can>));
    expect(hasPermission(null, [])).toBe(false);
    expect(screen.queryByText('hidden')).not.toBeInTheDocument();
  });
});

describe('<RequirePermission>', () => {
  function renderAt(user: AuthUser | null, status?: AuthContextValue['status']) {
    return render(
      withAuth(
        user,
        <MemoryRouter initialEntries={['/secret']}>
          <Routes>
            <Route path="/login" element={<div>login page</div>} />
            <Route
              path="/secret"
              element={
                <RequirePermission permission="config.manage">
                  <div>config screen</div>
                </RequirePermission>
              }
            />
          </Routes>
        </MemoryRouter>,
        status,
      ),
    );
  }

  it('lets a permitted user through', () => {
    renderAt(makeUser('ADMIN', ['config.manage']));
    expect(screen.getByText('config screen')).toBeInTheDocument();
  });

  it('sends an anonymous user to /login', () => {
    renderAt(null);
    expect(screen.getByText('login page')).toBeInTheDocument();
  });

  it('shows the no-access page when the permission is missing', async () => {
    renderAt(makeUser('GUARD', ['visit.view']));
    // The page is a lazy chunk, so it appears after a short load.
    expect(await screen.findByText('You do not have access')).toBeInTheDocument();
    expect(screen.queryByText('config screen')).not.toBeInTheDocument();
  });

  it('shows a skeleton while the session is restoring', () => {
    renderAt(null, 'loading');
    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('login page')).not.toBeInTheDocument();
  });
});

describe('role landing', () => {
  it.each([
    ['ADMIN', ['config.manage', 'user.manage', 'approval.decide'], '/admin'],
    ['SECURITY_ADMIN', ['visit.checkin', 'watchlist.manage'], '/admin'],
    ['GUARD', ['visit.checkin', 'visit.view'], '/guard'],
    // HOST is the host screen even when the role also holds other permissions.
    ['HOST', ['approval.decide', 'invite.create'], '/host'],
    ['HOST', ['approval.decide', 'visit.view', 'report.view'], '/host'],
    ['AUDITOR', ['audit.view'], '/auditor'],
  ] as const)('%s lands on %s', (code, permissions, path) => {
    expect(landingPathFor(makeUser(code, [...permissions]))).toBe(path);
  });

  it('places a custom role by its permissions: admin, then guard, then host, then auditor', () => {
    expect(areaFor(makeUser('NIGHT_DESK', ['visit.checkin']))).toBe('guard');
    expect(areaFor(makeUser('SUPERVISOR', ['visit.checkin', 'watchlist.manage']))).toBe('admin');
    expect(areaFor(makeUser('NOTHING', []))).toBeNull();
    expect(landingPathFor(makeUser('NOTHING', []))).toBe('/no-access');
  });

  it('opens the host area only for a user who receives visitors', () => {
    const emp = '00000000-0000-4000-8000-0000000000e1';
    expect(areaFor(makeUser('PA', ['approval.decide']))).toBeNull();
    expect(areaFor(makeUser('PA', ['approval.decide'], emp))).toBe('host');
    // A guard who also receives visitors lands on the gate, with the host screens a tap away.
    expect(areaFor(makeUser('GUARD', ['visit.checkin', 'approval.decide'], emp))).toBe('guard');
  });
});

describe('<RequireArea>', () => {
  function renderHostLink(user: AuthUser) {
    return render(
      withAuth(
        user,
        <MemoryRouter initialEntries={['/host/invites/new']}>
          <Routes>
            <Route path="/admin" element={<div>admin home</div>} />
            <Route
              path="/host/invites/new"
              element={
                <RequireArea area="host">
                  <div>invite form</div>
                </RequireArea>
              }
            />
          </Routes>
        </MemoryRouter>,
      ),
    );
  }
  const ADMIN = ['config.manage', 'approval.decide', 'invite.create'] satisfies Permission[];

  it('sends an admin who does not receive visitors from a host link to their home screen', () => {
    renderHostLink(makeUser('ADMIN', ADMIN));
    expect(screen.getByText('admin home')).toBeInTheDocument();
    expect(screen.queryByText('invite form')).not.toBeInTheDocument();
  });

  it('opens the host link for an admin who receives visitors', () => {
    renderHostLink(makeUser('ADMIN', ADMIN, '00000000-0000-4000-8000-0000000000e1'));
    expect(screen.getByText('invite form')).toBeInTheDocument();
  });
});
