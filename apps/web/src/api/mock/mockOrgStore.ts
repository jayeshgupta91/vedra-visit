/**
 * @file api/mock/mockOrgStore.ts
 * @module web/api/mock
 *
 * DEV ONLY. The mock's shared state for sites, gates and roles (ADR-027), used by the sites and
 * roles mock (`mockOrgAdmin.ts`), the people-admin mock (staff role select, site pickers) and the
 * visits mock (`GET /gates`). Seeded like `npm run db:seed`: site HQ with two gates and the six
 * system roles with their default permissions. Kept in localStorage (`eg.mock.org`, demo data
 * only) so a second browser window sees the same state.
 */
import {
  DEFAULT_ROLE_PERMISSIONS,
  type RoleCode,
  type RoleOption,
  type SiteOption,
} from '@entrygate/shared';
import { MOCK_SITES } from './mockData';

const KEY = 'eg.mock.org';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A gate of the mock site tree. */
export interface OrgGate {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  createdAt: string;
}

/** A site of the mock tree. */
export interface OrgSite {
  id: string;
  code: string;
  name: string;
  address: string | null;
  timezone: string;
  isActive: boolean;
  createdAt: string;
  gates: OrgGate[];
}

/** A role of the mock (system or custom). */
export interface OrgRole {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  isLocked: boolean;
  permissions: string[];
}

/** The whole mock state. */
export interface OrgState {
  sites: OrgSite[];
  roles: OrgRole[];
}

const longAgo = () => new Date(Date.now() - 30 * 24 * 3_600_000).toISOString();

function seed(): OrgState {
  const hq = MOCK_SITES[0];
  const role = (
    n: number,
    code: RoleCode,
    name: string,
    description: string,
    locked = false,
  ): OrgRole => ({
    id: uuid(n),
    code,
    name,
    description,
    isSystem: true,
    isLocked: locked,
    permissions: [...DEFAULT_ROLE_PERMISSIONS[code]],
  });
  return {
    sites: [
      {
        id: hq.id,
        code: hq.code,
        name: hq.name,
        address: '12 Residency Road, Bengaluru 560025',
        timezone: 'Asia/Kolkata',
        isActive: true,
        createdAt: longAgo(),
        gates: [
          { id: uuid(401), code: 'G1', name: 'Main Gate', isActive: true, createdAt: longAgo() },
          {
            id: uuid(402),
            code: 'G2',
            name: 'Gate 2 (Goods)',
            isActive: true,
            createdAt: longAgo(),
          },
        ],
      },
    ],
    roles: [
      role(
        700,
        'SUPER_ADMIN',
        'Super admin',
        'Platform owner. Everything, including tenants.',
        true,
      ),
      role(
        701,
        'ADMIN',
        'Administrator',
        'Manages everything: configuration, people, sites, reports and audit.',
        true,
      ),
      role(
        702,
        'SECURITY_ADMIN',
        'Security admin',
        'Runs the gates: visits, watchlist, reports and audit. No configuration.',
      ),
      role(703, 'GUARD', 'Guard', 'Checks visitors in and out at the gate.'),
      role(704, 'AUDITOR', 'Auditor', 'Read-only access to the audit trail.'),
      role(705, 'HOST', 'Host', 'Approves visitors who come to see them.'),
    ],
  };
}

/** Loads the state (seeded on first use). */
export function loadOrg(): OrgState {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw) as OrgState;
  } catch {
    // Corrupt or unavailable storage: start from the seed.
  }
  return seed();
}

/** Saves the state. */
export function saveOrg(state: OrgState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the changes last for this page load only.
  }
}

/** Every site as a picker option (inactive ones too: existing records still point at them). */
export function allSiteOptions(): SiteOption[] {
  return loadOrg().sites.map(({ id, name, code }) => ({ id, name, code }));
}

/** Active sites only (what a picker offers for new records). */
export function activeSiteOptions(): SiteOption[] {
  return loadOrg()
    .sites.filter((s) => s.isActive)
    .map(({ id, name, code }) => ({ id, name, code }));
}

/** Every role (for looking up a user's role). */
export function allRoles(): OrgRole[] {
  return loadOrg().roles;
}

/** Roles an admin may assign to a staff login: not SUPER_ADMIN or HOST; custom roles included. */
export function assignableRoles(): RoleOption[] {
  return loadOrg()
    .roles.filter((r) => r.code !== 'SUPER_ADMIN' && r.code !== 'HOST')
    .map((r) => ({ id: r.id, code: r.code, name: r.name, description: r.description }));
}

/** Active gates of active sites (what the guard's gate selector shows). */
export function activeGates(): { id: string; name: string }[] {
  return loadOrg()
    .sites.filter((s) => s.isActive)
    .flatMap((s) => s.gates.filter((g) => g.isActive).map((g) => ({ id: g.id, name: g.name })));
}
