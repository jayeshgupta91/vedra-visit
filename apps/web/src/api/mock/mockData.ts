/**
 * @file api/mock/mockData.ts
 * @module web/api/mock
 *
 * DEV ONLY. The demo tenant, sites and accounts the mock API serves. Mirrors what the real seed
 * will create (ROADMAP Step 1 wave 2: demo tenant, site HQ, admin/guard/security admin/auditor,
 * five employees with host logins) so the UI behaves the same against the real API later.
 * This module is only reachable through `installMockApi`, which is behind a DEV-only branch in
 * main.tsx and therefore absent from production bundles.
 */
import { RoleCode } from '@entrygate/shared';

/** One mock account (a staff user, an employee/host, or both). */
export interface MockAccount {
  id: string;
  name: string;
  roleCode: string;
  roleName: string;
  /** Staff login. */
  email?: string;
  password?: string;
  /** Employee PIN login. */
  employeeCode?: string;
  pin?: string;
  /** Set when the account is also an employee (host). */
  employeeId?: string;
}

/** The demo tenant. */
export const MOCK_TENANT = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Demo Company',
  slug: 'demo',
} as const;

/** The demo site. */
export const MOCK_SITES = [
  { id: '00000000-0000-4000-8000-0000000000b1', name: 'Head Office', code: 'HQ' },
] as const;

/** An email the mock treats as registered in two organisations ("demo" and "acme"). */
export const SHARED_EMAIL = 'shared@demo.local';

const PASSWORD = 'Demo@1234';
const PIN = '1234';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Same names as the seed (docs/SETUP.md, Demo accounts).
const HOSTS = ['Asha Rao', 'Vikram Singh', 'Priya Nair', 'Rahul Mehta', 'Neha Kapoor'] as const;

/** All demo accounts. */
export const MOCK_ACCOUNTS: readonly MockAccount[] = [
  {
    id: uuid(101),
    name: 'Asha Admin',
    roleCode: RoleCode.ADMIN,
    roleName: 'Administrator',
    email: 'admin@demo.local',
    password: PASSWORD,
  },
  {
    id: uuid(102),
    name: 'Sanjay Security',
    roleCode: RoleCode.SECURITY_ADMIN,
    roleName: 'Security admin',
    email: 'security@demo.local',
    password: PASSWORD,
  },
  {
    id: uuid(103),
    name: 'Gopal Guard',
    roleCode: RoleCode.GUARD,
    roleName: 'Guard',
    email: 'guard@demo.local',
    password: PASSWORD,
    employeeCode: 'G001',
    pin: PIN,
  },
  {
    id: uuid(104),
    name: 'Anita Auditor',
    roleCode: RoleCode.AUDITOR,
    roleName: 'Auditor',
    email: 'auditor@demo.local',
    password: PASSWORD,
  },
  {
    // One email that exists in two organisations (ADR-015): the mock answers 409 until the
    // organisation code is sent.
    id: uuid(105),
    name: 'Sam Shared',
    roleCode: RoleCode.ADMIN,
    roleName: 'Administrator',
    email: SHARED_EMAIL,
    password: PASSWORD,
  },
  ...HOSTS.map<MockAccount>((name, i) => ({
    id: uuid(201 + i),
    name,
    roleCode: RoleCode.HOST,
    roleName: 'Host',
    employeeCode: `E00${i + 1}`,
    pin: PIN,
    employeeId: uuid(301 + i),
  })),
];

/** Text shown on the login page in mock mode. */
export const MOCK_HINT =
  'Demo mode (no server). Staff: admin@demo.local, guard@demo.local, security@demo.local or auditor@demo.local, password Demo@1234. ' +
  'Employee PIN: organisation demo, code E001 to E005, PIN 1234. ' +
  'Error demos: five wrong tries lock a login; locked@demo.local and ratelimit@demo.local show those errors; shared@demo.local asks for the organisation code (demo).';
