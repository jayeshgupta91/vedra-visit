/**
 * @file prisma/seed-visits.ts
 * @module api/prisma
 *
 * Demo-track seed data for the visit journey (docs/DEMO_PLAN.md §1, wave D1), called by seed.ts
 * after the tenant, site, gates, users and hosts exist.
 *
 * Creates:
 *   - 4 visitor types with a published form each: GUEST, VENDOR (approval), CONTRACTOR
 *     (approval), INTERVIEW;
 *   - ~45 visitors and ~66 visits: 60 past visits over the last 14 days (mostly CHECKED_OUT,
 *     2 REJECTED), 3 checked out earlier today, and 3 CHECKED_IN now (one overstaying);
 *   - the repeat visitor Rahul Sharma, mobile 9876543210 (Vendor, ABC Traders, 5 past visits);
 *   - a stored avatar photo for Rahul and the three people inside now (seed-photos.ts);
 *   - host approvals for the approval types, and badge counters consistent with the badge numbers.
 *
 * IDEMPOTENT and REFRESHING: visit ids are deterministic (UUID v5 of tenant + index). A re-run
 * deletes the previously seeded visits (approvals cascade) and re-creates them relative to "now",
 * so re-seeding on the demo morning gives fresh "today" data and a live overstay. Visits created
 * by the app at runtime are kept. Visitor types are reset to the seeded settings; if a type's
 * published form differs from the seeded one (e.g. after rehearsing scene 1), the seed publishes
 * the seeded definition as a NEW version (form versions are immutable, trigger
 * form_versions_immutable). Visitors are upserted by mobile (identifier type MOBILE) and their
 * aggregates recomputed.
 *
 * Deterministic ids are UUID v5, not the v7 used at runtime: this is seed-only, so a re-run can
 * find its own rows without a marker column.
 *
 * NO AUDIT ROWS for these visits, deliberately (same reason as in seed.ts): the audit chain's
 * seq/prev_hash/hash are assigned only by AuditService at runtime. Seeded history is demo data,
 * not events that happened in this system, so it must not appear in the tamper-evident trail.
 */
import { createHash, createHmac } from 'node:crypto';
import { v5 as uuidv5, v7 as uuidv7 } from 'uuid';
import type { Prisma, PrismaClient } from '../src/generated/prisma/client.js';
import { seedVisitorPhotos } from './seed-photos.js';

/** Fixed namespace for the seed's UUID v5 ids (any constant UUID works; never change it). */
const SEED_NAMESPACE = '6f1c2b0e-5d3a-4c8e-9b7a-2e4f6a8c0d12';
/** Upper bound of deterministic visit ids that a re-run deletes (well above the visits created). */
const MAX_SEED_VISITS = 300;
/** Asia/Kolkata has no DST: a fixed +05:30 offset is exact for the demo site. */
const IST_OFFSET_MS = 330 * 60_000;
const MINUTE = 60_000;

/** Ids of the rows seed.ts created that the visit seed needs. */
export interface VisitSeedContext {
  tenantId: string;
  siteId: string;
  siteCode: string;
  /** Gate ids by code (G1, G2). */
  gateIds: Map<string, string>;
  /** Employee ids by code (E001–E005). */
  employeeIds: Map<string, string>;
  /** Host user ids by employee code (who decides approvals). */
  hostUserIds: Map<string, string>;
  /** The guard who checks visitors in and out. */
  guardUserId: string;
}

/* ---------------------------------------------------------------------------- visitor types -- */

interface SeedField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'phone' | 'email' | 'select' | 'date' | 'boolean';
  required: boolean;
  options?: string[];
  placeholder?: string;
  helpText?: string;
  maxLength?: number;
  sensitive?: 'id_number';
}

interface SeedType {
  code: 'GUEST' | 'VENDOR' | 'CONTRACTOR' | 'INTERVIEW';
  name: string;
  color: string;
  requiresApproval: boolean;
  photoRequired: boolean;
  maxDurationMinutes: number;
  sortOrder: number;
  fields: SeedField[];
  consentText: string;
}

/** DPDP Act 2023 consent text; `extra` adds a type-specific sentence. */
const consent = (extra = ''): string =>
  'I consent to Demo Corp recording my name, mobile number, photo and the details above for ' +
  'site security and visitor management, as required under the Digital Personal Data ' +
  'Protection Act, 2023. ' +
  extra +
  'My visit data is kept for 90 days and then deleted. I may contact the security desk to ' +
  'access or correct it.';

const VISITOR_TYPES: readonly SeedType[] = [
  {
    code: 'GUEST',
    name: 'Guest',
    color: '#1677FF',
    requiresApproval: false,
    photoRequired: true,
    maxDurationMinutes: 240,
    sortOrder: 10,
    fields: [{ key: 'company', label: 'Company', type: 'text', required: false, maxLength: 100 }],
    consentText: consent(),
  },
  {
    code: 'VENDOR',
    name: 'Vendor',
    color: '#FA8C16',
    requiresApproval: true,
    photoRequired: true,
    maxDurationMinutes: 240,
    sortOrder: 20,
    fields: [
      { key: 'company', label: 'Company', type: 'text', required: true, maxLength: 100 },
      {
        key: 'idType',
        label: 'ID type',
        type: 'select',
        required: true,
        options: ['Aadhaar', 'PAN', 'Driving Licence', 'Passport'],
      },
      {
        key: 'idNumber',
        label: 'ID number',
        type: 'text',
        // Optional so a repeat visitor (never pre-filled: only the masked value is stored) isn't
        // forced to retype it on every visit (demo scene 5).
        required: false,
        maxLength: 20,
        sensitive: 'id_number',
        helpText: 'Only the last 4 characters are stored.',
      },
      {
        key: 'vehicleNo',
        label: 'Vehicle no.',
        type: 'text',
        required: false,
        maxLength: 15,
        placeholder: 'MH12AB1234',
      },
    ],
    consentText: consent(
      'Only the last 4 characters of my ID number are stored, never the full number. ',
    ),
  },
  {
    code: 'CONTRACTOR',
    name: 'Contractor',
    color: '#722ED1',
    requiresApproval: true,
    photoRequired: true,
    maxDurationMinutes: 480,
    sortOrder: 30,
    fields: [
      { key: 'company', label: 'Company', type: 'text', required: true, maxLength: 100 },
      { key: 'workOrderNo', label: 'Work order no.', type: 'text', required: true, maxLength: 30 },
      {
        key: 'safetyBriefingDone',
        label: 'Safety briefing done',
        type: 'boolean',
        required: true,
        helpText: 'Confirm the contractor attended the site safety briefing.',
      },
    ],
    consentText: consent(),
  },
  {
    code: 'INTERVIEW',
    name: 'Interview candidate',
    color: '#13A89E',
    requiresApproval: false,
    photoRequired: true,
    maxDurationMinutes: 180,
    sortOrder: 40,
    fields: [
      {
        key: 'positionAppliedFor',
        label: 'Position applied for',
        type: 'text',
        required: true,
        maxLength: 80,
      },
      {
        key: 'interviewRound',
        label: 'Interview round',
        type: 'select',
        required: true,
        options: ['Telephonic', 'Technical', 'HR', 'Final'],
      },
    ],
    consentText: consent(),
  },
];

/* ------------------------------------------------------------------------------ demo people -- */

/** Visitor pool. Mobiles are generated (98 + 8 digits), never 9876543210 (reserved for Rahul). */
const VISITOR_NAMES = [
  'Amit Patel',
  'Sneha Kulkarni',
  'Rajesh Iyer',
  'Pooja Desai',
  'Suresh Gupta',
  'Anjali Menon',
  'Deepak Chauhan',
  'Meera Pillai',
  'Karan Malhotra',
  'Divya Krishnan',
  'Manoj Tiwari',
  'Lakshmi Subramanian',
  'Rohit Bansal',
  'Shalini Agarwal',
  'Vivek Joshi',
  'Nandini Rao',
  'Harish Choudhary',
  'Swati Deshmukh',
  'Gaurav Saxena',
  'Ritu Bhatt',
  'Ajay Yadav',
  'Kavya Hegde',
  'Nitin Jain',
  'Preeti Sinha',
  'Sandeep Kaur',
  'Arvind Naidu',
  'Farah Khan',
  'Tarun Mishra',
  'Bhavna Shah',
  'Prakash Goud',
  'Ananya Das',
  'Mahesh Pawar',
  'Ishita Roy',
  'Venkatesh Murthy',
  'Zoya Siddiqui',
  'Abhishek Dubey',
  'Rekha Thakur',
  'Siddharth Bose',
  'Jyoti Mahajan',
  'Naveen Reddy',
] as const;

const COMPANIES = [
  'Infotech Solutions',
  'Sai Enterprises',
  'Bharat Logistics',
  'Shree Ganesh Traders',
  'Pinnacle Systems',
  'Om Sai Facility Services',
  'Tata Projects',
  'Krishna Electricals',
  'Metro Office Supplies',
  'Sunrise Interiors',
  'Apex Consultants',
  'Global Tech Services',
] as const;

const PURPOSES: Record<SeedType['code'], readonly string[]> = {
  GUEST: ['Business meeting', 'Client visit', 'Personal visit', 'Project discussion'],
  VENDOR: ['Invoice discussion', 'Material delivery', 'Product demo', 'Payment follow-up'],
  CONTRACTOR: ['AC maintenance', 'Electrical work', 'Plumbing repair', 'Network cabling'],
  INTERVIEW: ['Interview'],
};

const POSITIONS = ['Software Engineer', 'Accounts Executive', 'Sales Manager', 'HR Associate'];
const ID_TYPES = ['Aadhaar', 'PAN', 'Driving Licence', 'Passport'] as const;
const HOST_CODES = ['E001', 'E002', 'E003', 'E004', 'E005'] as const;

/** The seeded repeat visitor for scene 5 (docs/DEMO_PLAN.md §1). */
const REPEAT_VISITOR = { mobile: '9876543210', fullName: 'Rahul Sharma', company: 'ABC Traders' };

/** The three people inside now (scene 6); the INTERVIEW one is overstaying. */
const INSIDE_NOW = [
  { mobile: '9123456701', fullName: 'Sanjay Verma', type: 'GUEST', minutesAgo: 50 },
  { mobile: '9123456702', fullName: 'Kavita Joshi', type: 'CONTRACTOR', minutesAgo: 95 },
  { mobile: '9123456703', fullName: 'Imran Shaikh', type: 'INTERVIEW', minutesAgo: 210 },
] as const;

/** Past visits per day, index 0 = yesterday … 13 = 14 days ago (sums to 60). */
const VISITS_PER_DAY = [4, 5, 3, 6, 5, 2, 4, 5, 4, 6, 3, 5, 4, 4] as const;
/** Days ago on which Rahul Sharma visited (one visit each). */
const RAHUL_DAYS = new Set([2, 4, 7, 10, 13]);

/* ---------------------------------------------------------------------------------- helpers -- */

/** Small deterministic PRNG (mulberry32), so every run generates the same demo data. */
function prng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Picks one element; the arrays passed here are never empty. */
function pick<T>(rand: () => number, items: readonly T[]): T {
  return items[Math.floor(rand() * items.length)] as T;
}

/** Integer in [min, max]. */
function between(rand: () => number, min: number, max: number): number {
  return min + Math.floor(rand() * (max - min + 1));
}

/** JSON with sorted object keys: jsonb does not keep key order, so compare canonical text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** UTC instant of an IST wall-clock time `daysAgo` days before today (IST). */
function istTime(now: Date, daysAgo: number, hour: number, minute: number): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const utcMs = Date.UTC(
    ist.getUTCFullYear(),
    ist.getUTCMonth(),
    ist.getUTCDate() - daysAgo,
    hour,
    minute,
  );
  return new Date(utcMs - IST_OFFSET_MS);
}

/** IST calendar date of an instant: `{ ymd: 'YYMMDD', date: Date at UTC midnight }`. */
function istDate(at: Date): { ymd: string; date: Date } {
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = ist.getUTCMonth();
  const d = ist.getUTCDate();
  const ymd = `${String(y % 100).padStart(2, '0')}${String(m + 1).padStart(2, '0')}${String(d).padStart(2, '0')}`;
  return { ymd, date: new Date(Date.UTC(y, m, d)) };
}

/** Masks an ID number to its last 4 characters, e.g. `XXXXXXXX1234`. */
function maskId(id: string): string {
  return 'X'.repeat(Math.max(0, id.length - 4)) + id.slice(-4);
}

/**
 * HMAC of the normalised ID number (uppercase, no spaces/dashes) with ID_HASH_KEY, the scheme
 * the API uses for watchlist matching. NULL when the key isn't configured.
 */
function hashId(id: string): string | null {
  const key = process.env.ID_HASH_KEY;
  if (!key) return null;
  return createHmac('sha256', key).update(id.toUpperCase().replace(/[\s-]/g, '')).digest('hex');
}

/** A fake but well-formed ID number for an ID type. */
function fakeId(rand: () => number, type: (typeof ID_TYPES)[number]): string {
  const digits = (n: number) => Array.from({ length: n }, () => between(rand, 0, 9)).join('');
  const letters = (n: number) =>
    Array.from({ length: n }, () => String.fromCharCode(65 + between(rand, 0, 25))).join('');
  switch (type) {
    case 'Aadhaar':
      return `${between(rand, 2, 9)}${digits(11)}`;
    case 'PAN':
      return `${letters(5)}${digits(4)}${letters(1)}`;
    case 'Driving Licence':
      return `MH${digits(2)}${digits(11)}`;
    default:
      return `${letters(1)}${digits(7)}`;
  }
}

/* ------------------------------------------------------------------------------------- seed -- */

/** Planned visit before ids/badges are assigned. */
interface PlannedVisit {
  type: SeedType;
  mobile: string;
  fullName: string;
  hostCode: (typeof HOST_CODES)[number];
  purpose: string;
  customData: Record<string, unknown>;
  idNumber: string | null;
  status: 'CHECKED_IN' | 'CHECKED_OUT' | 'REJECTED';
  createdAt: Date;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  gateCode: 'G1' | 'G2';
}

/** Upserts the visitor types and makes sure each publishes the seeded form definition. */
async function seedVisitorTypes(
  prisma: PrismaClient,
  tenantId: string,
): Promise<Map<string, { id: string; formVersionId: string; consentTextHash: string }>> {
  const result = new Map<string, { id: string; formVersionId: string; consentTextHash: string }>();
  for (const t of VISITOR_TYPES) {
    const settings = {
      name: t.name,
      color: t.color,
      requiresApproval: t.requiresApproval,
      photoRequired: t.photoRequired,
      maxDurationMinutes: t.maxDurationMinutes,
      isActive: true,
      sortOrder: t.sortOrder,
    };
    const type = await prisma.visitorType.upsert({
      where: { tenantId_code: { tenantId, code: t.code } },
      update: settings,
      create: { id: uuidv7(), tenantId, code: t.code, ...settings },
      include: { publishedFormVersion: true },
    });

    const definition = { fields: t.fields, consentText: t.consentText };
    const consentTextHash = sha256(t.consentText);
    let version = type.publishedFormVersion;
    if (!version || canonical(version.definition) !== canonical(definition)) {
      // New immutable version (v1 on a fresh DB; v(n+1) if the admin changed it in rehearsal).
      const last = await prisma.formVersion.aggregate({
        where: { visitorTypeId: type.id },
        _max: { version: true },
      });
      version = await prisma.formVersion.create({
        data: {
          id: uuidv7(),
          tenantId,
          visitorTypeId: type.id,
          version: (last._max.version ?? 0) + 1,
          definition: definition as unknown as Prisma.InputJsonValue,
          consentTextHash,
        },
      });
      await prisma.visitorType.update({
        where: { id: type.id },
        data: { publishedFormVersionId: version.id },
      });
    }
    result.set(t.code, { id: type.id, formVersionId: version.id, consentTextHash });
  }
  return result;
}

/** Builds the custom answers for a visit of a type. */
function answersFor(
  rand: () => number,
  type: SeedType,
  company: string,
): { customData: Record<string, unknown>; idNumber: string | null } {
  switch (type.code) {
    case 'GUEST':
      return { customData: rand() < 0.7 ? { company } : {}, idNumber: null };
    case 'VENDOR': {
      const idType = pick(rand, ID_TYPES);
      const idNumber = fakeId(rand, idType);
      const customData: Record<string, unknown> = { company, idType, idNumber: maskId(idNumber) };
      if (rand() < 0.5) {
        customData.vehicleNo = `MH${between(rand, 1, 48).toString().padStart(2, '0')}AB${between(rand, 1000, 9999)}`;
      }
      return { customData, idNumber };
    }
    case 'CONTRACTOR':
      return {
        customData: {
          company,
          workOrderNo: `WO-2026-${between(rand, 100, 999)}`,
          safetyBriefingDone: true,
        },
        idNumber: null,
      };
    default:
      return {
        customData: {
          positionAppliedFor: pick(rand, POSITIONS),
          interviewRound: pick(rand, ['Technical', 'HR', 'Final']),
        },
        idNumber: null,
      };
  }
}

/** Plans all demo visits relative to `now` (deterministic apart from the dates). */
function planVisits(now: Date): PlannedVisit[] {
  const rand = prng(20261218);
  const typeByCode = new Map(VISITOR_TYPES.map((t) => [t.code, t]));
  const type = (code: SeedType['code']): SeedType => typeByCode.get(code) as SeedType;
  type Person = { fullName: string; mobile: string; company: string };
  const pool: Person[] = VISITOR_NAMES.map((fullName, i) => ({
    fullName,
    mobile: `98${String(10_000_000 + i * 1_234_567).slice(0, 8)}`,
    company: COMPANIES[i % COMPANIES.length] as string,
  }));
  const plans: PlannedVisit[] = [];

  /** One past visit; `opts` pins type/person for Rahul, the rejected ones and inside-now. */
  const pastVisit = (
    createdAt: Date,
    opts: { code?: SeedType['code']; person?: Person; reject?: boolean },
  ): PlannedVisit => {
    const r = rand();
    const code =
      opts.code ??
      (r < 0.35 ? 'GUEST' : r < 0.65 ? 'VENDOR' : r < 0.8 ? 'CONTRACTOR' : 'INTERVIEW');
    const t = type(code);
    const person = opts.person ?? pick(rand, pool);
    const hostCode = code === 'INTERVIEW' ? 'E004' : pick(rand, HOST_CODES);
    const { customData, idNumber } = answersFor(rand, t, person.company);
    // Approval types: the host answers within a few minutes, then the guard admits.
    const checkInAt = new Date(
      createdAt.getTime() + (t.requiresApproval ? between(rand, 2, 6) : 0) * MINUTE,
    );
    const duration = between(rand, 20, 180);
    return {
      type: t,
      mobile: person.mobile,
      fullName: person.fullName,
      hostCode,
      purpose: pick(rand, PURPOSES[code]),
      customData,
      idNumber,
      status: opts.reject ? 'REJECTED' : 'CHECKED_OUT',
      createdAt,
      checkInAt: opts.reject ? null : checkInAt,
      checkOutAt: opts.reject ? null : new Date(checkInAt.getTime() + duration * MINUTE),
      gateCode: rand() < 0.75 ? 'G1' : 'G2',
    };
  };

  const rahul: Person = {
    fullName: REPEAT_VISITOR.fullName,
    mobile: REPEAT_VISITOR.mobile,
    company: REPEAT_VISITOR.company,
  };
  VISITS_PER_DAY.forEach((count, index) => {
    const daysAgo = index + 1;
    for (let n = 0; n < count; n++) {
      // Spread over office hours 09:00–17:55 IST so the hourly chart has a realistic shape.
      const at = istTime(now, daysAgo, between(rand, 9, 17), between(rand, 0, 11) * 5);
      if (n === 0 && RAHUL_DAYS.has(daysAgo)) {
        plans.push(pastVisit(at, { code: 'VENDOR', person: rahul }));
      } else if (n === 1 && (daysAgo === 3 || daysAgo === 9)) {
        plans.push(pastVisit(at, { code: daysAgo === 3 ? 'VENDOR' : 'CONTRACTOR', reject: true }));
      } else {
        plans.push(pastVisit(at, {}));
      }
    }
  });

  // Earlier today, already left (so "checked out today" is not zero on the dashboard).
  for (const minutesAgo of [300, 240, 200]) {
    const visit = pastVisit(new Date(now.getTime() - minutesAgo * MINUTE), { code: 'GUEST' });
    visit.checkOutAt = new Date(
      (visit.checkInAt as Date).getTime() + between(rand, 30, 90) * MINUTE,
    );
    plans.push(visit);
  }

  // Inside now.
  for (const p of INSIDE_NOW) {
    const visit = pastVisit(new Date(now.getTime() - p.minutesAgo * MINUTE), {
      code: p.type,
      person: { fullName: p.fullName, mobile: p.mobile, company: 'Sunrise Interiors' },
    });
    visit.status = 'CHECKED_IN';
    visit.checkOutAt = null;
    visit.gateCode = 'G1';
    plans.push(visit);
  }
  return plans;
}

/**
 * Seeds visitor types, forms, visitors, visits, approvals and badge counters.
 * @returns counts for the seed summary line.
 */
export async function seedVisits(
  prisma: PrismaClient,
  ctx: VisitSeedContext,
): Promise<{ types: number; visitors: number; visits: number; insideNow: number; photos: number }> {
  const { tenantId, siteId, siteCode } = ctx;
  const now = new Date();
  const types = await seedVisitorTypes(prisma, tenantId);

  // Remove the previous run's seeded visits (approvals cascade). Runtime visits are untouched.
  const seedVisitIds = Array.from({ length: MAX_SEED_VISITS }, (_, i) =>
    uuidv5(`${tenantId}:visit:${i}`, SEED_NAMESPACE),
  );
  await prisma.visit.deleteMany({ where: { tenantId, id: { in: seedVisitIds } } });

  const plans = planVisits(now).sort(
    (a, b) => (a.checkInAt ?? a.createdAt).getTime() - (b.checkInAt ?? b.createdAt).getTime(),
  );

  // Visitors: upsert by mobile, identified as MOBILE (the default identifier, ADR-024; name kept
  // up to date); aggregates are recomputed below.
  const visitorIds = new Map<string, string>();
  for (const p of plans) {
    if (visitorIds.has(p.mobile)) continue;
    const visitor = await prisma.visitor.upsert({
      where: {
        tenantId_identifierType_identifierValue: {
          tenantId,
          identifierType: 'MOBILE',
          identifierValue: p.mobile,
        },
      },
      update: { fullName: p.fullName, mobile: p.mobile, identifierDisplay: p.mobile },
      create: {
        id: uuidv7(),
        tenantId,
        mobile: p.mobile,
        fullName: p.fullName,
        identifierType: 'MOBILE',
        identifierValue: p.mobile,
        identifierDisplay: p.mobile,
      },
    });
    visitorIds.set(p.mobile, visitor.id);
  }

  // Badge numbers continue after any runtime badges of the same day, so nothing collides.
  const nextSeq = new Map<string, number>();
  const seqFor = async (ymd: string): Promise<number> => {
    if (!nextSeq.has(ymd)) {
      const prefix = `${siteCode}-${ymd}-`;
      const existing = await prisma.visit.findMany({
        where: { tenantId, siteId, badgeNo: { startsWith: prefix } },
        select: { badgeNo: true },
      });
      const max = existing.reduce(
        (m, v) => Math.max(m, Number(v.badgeNo?.slice(prefix.length) ?? 0)),
        0,
      );
      nextSeq.set(ymd, max);
    }
    const seq = (nextSeq.get(ymd) as number) + 1;
    nextSeq.set(ymd, seq);
    return seq;
  };

  const visits: Prisma.VisitCreateManyInput[] = [];
  const approvals: Prisma.ApprovalCreateManyInput[] = [];
  const counterDates = new Map<string, Date>();
  for (const [i, p] of plans.entries()) {
    const id = seedVisitIds[i] as string;
    const t = types.get(p.type.code) as {
      id: string;
      formVersionId: string;
      consentTextHash: string;
    };
    let badgeNo: string | null = null;
    if (p.checkInAt) {
      const { ymd, date } = istDate(p.checkInAt);
      badgeNo = `${siteCode}-${ymd}-${String(await seqFor(ymd)).padStart(4, '0')}`;
      counterDates.set(ymd, date);
    }
    const hostEmployeeId = ctx.employeeIds.get(p.hostCode) as string;
    visits.push({
      id,
      tenantId,
      siteId,
      visitorId: visitorIds.get(p.mobile) as string,
      visitorTypeId: t.id,
      formVersionId: t.formVersionId,
      hostEmployeeId,
      purpose: p.purpose,
      status: p.status,
      badgeNo,
      // Demo only: derived from the id so re-runs are stable. Runtime tokens are random.
      qrToken: badgeNo ? sha256(`${id}:qr`).slice(0, 32) : null,
      customData: p.customData as Prisma.InputJsonValue,
      idNumberMasked: p.idNumber ? maskId(p.idNumber) : null,
      idNumberHash: p.idNumber ? hashId(p.idNumber) : null,
      consentTextHash: t.consentTextHash,
      consentAt: p.createdAt,
      expectedOutAt: p.checkInAt
        ? new Date(p.checkInAt.getTime() + p.type.maxDurationMinutes * MINUTE)
        : null,
      checkInAt: p.checkInAt,
      checkInGateId: p.checkInAt ? (ctx.gateIds.get(p.gateCode) ?? null) : null,
      checkInBy: p.checkInAt ? ctx.guardUserId : null,
      checkOutAt: p.checkOutAt,
      checkOutGateId: p.checkOutAt ? (ctx.gateIds.get(p.gateCode) ?? null) : null,
      checkOutBy: p.checkOutAt ? ctx.guardUserId : null,
      approvalRequestedAt: p.type.requiresApproval ? p.createdAt : null,
      createdAt: p.createdAt,
    });
    if (p.type.requiresApproval) {
      const rejected = p.status === 'REJECTED';
      approvals.push({
        id: uuidv5(`${id}:approval`, SEED_NAMESPACE),
        tenantId,
        visitId: id,
        approverEmployeeId: hostEmployeeId,
        status: rejected ? 'REJECTED' : 'APPROVED',
        decidedAt: new Date(p.createdAt.getTime() + 90_000),
        decidedByUserId: ctx.hostUserIds.get(p.hostCode) ?? null,
        remarks: rejected ? 'Not expected today, please reschedule.' : null,
        createdAt: p.createdAt,
      });
    }
  }
  await prisma.visit.createMany({ data: visits });
  await prisma.approval.createMany({ data: approvals });

  // Stored photos for the repeat visitor (scene 5) and the people inside now (scene 6).
  const photoPeople = [REPEAT_VISITOR, ...INSIDE_NOW].map((person) => ({
    visitorId: visitorIds.get(person.mobile) as string,
    mobile: person.mobile,
    fullName: person.fullName,
    visitIds: visits.filter((v) => v.visitorId === visitorIds.get(person.mobile)).map((v) => v.id),
  }));
  const photos = await seedVisitorPhotos(prisma, tenantId, photoPeople);

  // Badge counters: at least the highest seeded number of each day (never lowered).
  for (const [ymd, date] of counterDates) {
    const lastSeq = nextSeq.get(ymd) as number;
    const existing = await prisma.counter.findUnique({ where: { siteId_date: { siteId, date } } });
    if (!existing) {
      await prisma.counter.create({ data: { tenantId, siteId, date, lastSeq } });
    } else if (existing.lastSeq < lastSeq) {
      await prisma.counter.update({ where: { siteId_date: { siteId, date } }, data: { lastSeq } });
    }
  }

  // Visitor aggregates from ALL their visits (seeded + runtime): count, last visit, auto-fill.
  const sensitiveKeys = new Set(
    VISITOR_TYPES.flatMap((t) => t.fields.filter((f) => f.sensitive).map((f) => f.key)),
  );
  for (const visitorId of new Set(visitorIds.values())) {
    const history = await prisma.visit.findMany({
      where: { tenantId, visitorId, checkInAt: { not: null } },
      orderBy: { checkInAt: 'asc' },
      include: { visitorType: { select: { code: true } } },
    });
    const last = history.at(-1);
    const profile: Record<string, Record<string, unknown>> = {};
    for (const v of history) {
      // Later visits overwrite earlier ones, so each type keeps its latest answers.
      profile[v.visitorType.code] = Object.fromEntries(
        Object.entries(v.customData as Record<string, unknown>).filter(
          ([k]) => !sensitiveKeys.has(k),
        ),
      );
    }
    await prisma.visitor.update({
      where: { id: visitorId },
      data: {
        visitCount: history.length,
        lastVisitAt: last?.checkInAt ?? null,
        lastVisitorTypeId: last?.visitorTypeId ?? null,
        lastHostEmployeeId: last?.hostEmployeeId ?? null,
        profile: profile as Prisma.InputJsonValue,
      },
    });
  }

  return {
    types: types.size,
    visitors: visitorIds.size,
    visits: visits.length,
    insideNow: plans.filter((p) => p.status === 'CHECKED_IN').length,
    photos,
  };
}
