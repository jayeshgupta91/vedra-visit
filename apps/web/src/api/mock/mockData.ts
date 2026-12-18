/**
 * @file api/mock/mockData.ts
 * @module web/api/mock
 *
 * DEV ONLY. The demo tenant, sites and accounts the mock API serves. Mirrors what the real seed
 * will create (demo tenant, site HQ, admin/guard/security admin/auditor, five hosts E001 to E005 with emails and mobiles,
 * and the director D001 who is an admin and also receives visitors; ADR-041) so the UI behaves the same against the real API later.
 * This module is only reachable through `installMockApi`, which is behind a DEV-only branch in
 * main.tsx and therefore absent from production bundles.
 */
import { RoleCode } from '@entrygate/shared';

/** One mock account: a user who can sign in (with an email and/or a mobile number). */
export interface MockAccount {
  id: string;
  name: string;
  roleCode: string;
  roleName: string;
  /** Email login. */
  email?: string;
  /** Mobile number (10 digits): the second way to sign in (ADR-041). */
  phone?: string;
  /** The password every demo account signs in with. */
  password?: string;
  /** Employee (HR) code of the host record, e.g. E001; display only, not a login. */
  employeeCode?: string;
  /** Set when the user receives visitors (a host); the host-directory id. */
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
    phone: '9822000001',
    password: PASSWORD,
  },
  {
    id: uuid(102),
    name: 'Sanjay Security',
    roleCode: RoleCode.SECURITY_ADMIN,
    roleName: 'Security admin',
    email: 'security@demo.local',
    phone: '9822000002',
    password: PASSWORD,
  },
  {
    id: uuid(103),
    name: 'Gopal Guard',
    roleCode: RoleCode.GUARD,
    roleName: 'Guard',
    email: 'guard@demo.local',
    phone: '9820011010',
    password: PASSWORD,
  },
  {
    id: uuid(104),
    name: 'Anita Auditor',
    roleCode: RoleCode.AUDITOR,
    roleName: 'Auditor',
    email: 'auditor@demo.local',
    phone: '9822000004',
    password: PASSWORD,
  },
  {
    // One email that exists in two organisations (ADR-015): the mock answers 409 TENANT_REQUIRED
    // until the organisation code is sent.
    id: uuid(105),
    name: 'Sam Shared',
    roleCode: RoleCode.ADMIN,
    roleName: 'Administrator',
    email: SHARED_EMAIL,
    password: PASSWORD,
  },
  {
    // A director: an admin who also receives visitors (admin + host screens from one login).
    id: uuid(106),
    name: 'Demo Director',
    roleCode: RoleCode.ADMIN,
    roleName: 'Administrator',
    email: 'director@demo.local',
    phone: '9820011006',
    password: PASSWORD,
    employeeCode: 'D001',
    employeeId: uuid(306),
  },
  ...HOSTS.map<MockAccount>((name, i) => ({
    id: uuid(201 + i),
    name,
    roleCode: RoleCode.HOST,
    roleName: 'Host',
    email: `${name.split(' ')[0]?.toLowerCase()}@demo.local`,
    phone: `982001100${i + 1}`,
    password: PASSWORD,
    employeeCode: `E00${i + 1}`,
    employeeId: uuid(301 + i),
  })),
];

/** Text shown on the login page in mock mode. */
export const MOCK_HINT =
  'Demo mode (no server). Log in with an email or a mobile number and password Demo@1234: admin@demo.local, guard@demo.local (9820011010), security@demo.local, auditor@demo.local, director@demo.local, or a host such as asha@demo.local (E001 to E005, mobiles 9820011001 to 9820011005). ' +
  'Error demos: five wrong tries lock a login; locked@demo.local and ratelimit@demo.local show those errors; shared@demo.local asks for the organisation (demo).';
