/**
 * @file seed-invites.ts
 * @module api/prisma
 *
 * Demo pre-registrations (Phase 2 Step 8, ADR-038), called by seed.ts after the visit seed (it
 * needs the visitor types and employees). Made-up people, like the other demo names:
 *   - today, on time now: Asha Rao (E001, Management) expects 2 guests (window now−30 min … +3 h)
 *     at the Main Gate, so the guard's "Expected today" list has people who can arrive at once;
 *   - today, later: Vikram Singh (E002) expects 1 interview candidate (+4 h … +6 h; "early");
 *   - tomorrow 10:00–12:00 (site time): Asha Rao expects 3 visitors: the "director says three
 *     people come tomorrow" story of the client.
 *
 * Re-runnable: ids are derived from the tenant (uuid v5), and the previous run's invites and
 * their visits are deleted first, if they never reached the gate. Runtime invites are untouched.
 * No audit rows (seed data, like the rest of the seed).
 */
import { v5 as uuidv5, v7 as uuidv7 } from 'uuid';
import type { PrismaClient } from '../src/generated/prisma/client.js';

/** Same namespace idea as seed-visits.ts, separate value so the ids never collide. */
const INVITE_NAMESPACE = '0b8d6c2a-7e41-4f3b-a5c9-3d2e1f0a9b87';
/** Asia/Kolkata has no DST: a fixed +05:30 offset is exact for the demo site. */
const IST_OFFSET_MS = 330 * 60_000;
const MINUTE = 60_000;

/** What the invite seed needs from seed.ts. */
export interface InviteSeedContext {
  tenantId: string;
  siteId: string;
  gateIds: Map<string, string>;
  employeeIds: Map<string, string>;
  /** Host login user ids by employee code (the invite's creator). */
  hostUserIds: Map<string, string>;
}

interface PlannedInvite {
  hostCode: string;
  type: string;
  gateCode: string | null;
  from: Date;
  to: Date;
  purpose: string;
  note: string | null;
  people: Array<{ name: string; mobile: string; company?: string; email?: string }>;
}

/** 10:00 site time on the day after `now`. */
function tomorrowAt(now: Date, hour: number): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const day = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1, hour);
  return new Date(day - IST_OFFSET_MS);
}

function plan(now: Date): PlannedInvite[] {
  return [
    {
      hostCode: 'E001',
      type: 'GUEST',
      gateCode: 'G1',
      from: new Date(now.getTime() - 30 * MINUTE),
      to: new Date(now.getTime() + 180 * MINUTE),
      purpose: 'Quarterly business review',
      note: 'Meeting room 3, 2nd floor. Visitor parking slots 4 and 5.',
      people: [
        { name: 'Meera Iyer', mobile: '9811000101', company: 'Northwind Logistics', email: 'meera@example.com' },
        { name: 'Rohit Bansal', mobile: '9811000102', company: 'Northwind Logistics' },
      ],
    },
    {
      hostCode: 'E002',
      type: 'INTERVIEW',
      gateCode: null,
      from: new Date(now.getTime() + 240 * MINUTE),
      to: new Date(now.getTime() + 360 * MINUTE),
      purpose: 'Interview: backend engineer',
      note: null,
      people: [{ name: 'Divya Menon', mobile: '9811000103' }],
    },
    {
      hostCode: 'E001',
      type: 'GUEST',
      gateCode: 'G1',
      from: tomorrowAt(now, 10),
      to: tomorrowAt(now, 12),
      purpose: 'Partnership discussion',
      note: 'Director’s guests: please call the Management office on arrival.',
      people: [
        { name: 'Farhan Qureshi', mobile: '9811000104', company: 'Bluepeak Ventures' },
        { name: 'Sneha Kulkarni', mobile: '9811000105', company: 'Bluepeak Ventures' },
        { name: 'Harish Rao', mobile: '9811000106', company: 'Bluepeak Ventures' },
      ],
    },
  ];
}

/**
 * Seeds the demo invites with one INVITED visit per person.
 *
 * @returns Number of invites and invited people.
 */
export async function seedInvites(
  prisma: PrismaClient,
  ctx: InviteSeedContext,
): Promise<{ invites: number; people: number }> {
  const { tenantId, siteId } = ctx;
  const now = new Date();
  const plans = plan(now);
  const inviteIds = plans.map((_, i) => uuidv5(`${tenantId}:invite:${i}`, INVITE_NAMESPACE));
  // A previous run's people who never arrived go with their invite; an arrived visit is real
  // gate history, so its invite stays (and only its open people are removed).
  await prisma.visit.deleteMany({
    where: { tenantId, inviteId: { in: inviteIds }, status: { in: ['INVITED', 'CANCELLED', 'NO_SHOW'] } },
  });
  const kept = await prisma.visit.findMany({
    where: { tenantId, inviteId: { in: inviteIds } },
    select: { inviteId: true },
  });
  const keep = new Set(kept.map((v) => v.inviteId));
  await prisma.invite.deleteMany({ where: { tenantId, id: { in: inviteIds.filter((id) => !keep.has(id)) } } });

  let people = 0;
  let invites = 0;
  for (const [i, p] of plans.entries()) {
    const id = inviteIds[i] as string;
    if (keep.has(id)) continue;
    const type = await prisma.visitorType.findFirst({
      where: { tenantId, code: p.type },
      select: { id: true, publishedFormVersionId: true },
    });
    const hostId = ctx.employeeIds.get(p.hostCode);
    if (!type?.publishedFormVersionId || !hostId) throw new Error(`Invite seed: ${p.type}/${p.hostCode} missing`);
    await prisma.invite.create({
      data: {
        id,
        tenantId,
        siteId,
        gateId: p.gateCode ? (ctx.gateIds.get(p.gateCode) ?? null) : null,
        visitorTypeId: type.id,
        hostEmployeeId: hostId,
        createdBy: ctx.hostUserIds.get(p.hostCode) ?? null,
        expectedFrom: p.from,
        expectedTo: p.to,
        purpose: p.purpose,
        note: p.note,
        status: 'ACTIVE',
        visitorCount: p.people.length,
      },
    });
    invites += 1;
    for (const person of p.people) {
      // Same rule as the API: link to the visitor with this MOBILE identifier, else create one
      // with no visits counted (the arrival counts the visit).
      const visitor = await prisma.visitor.upsert({
        where: {
          tenantId_identifierType_identifierValue: {
            tenantId,
            identifierType: 'MOBILE',
            identifierValue: person.mobile,
          },
        },
        update: {},
        create: {
          id: uuidv7(),
          tenantId,
          mobile: person.mobile,
          fullName: person.name,
          identifierType: 'MOBILE',
          identifierValue: person.mobile,
          identifierDisplay: person.mobile,
        },
      });
      await prisma.visit.create({
        data: {
          id: uuidv7(),
          tenantId,
          siteId,
          visitorId: visitor.id,
          visitorTypeId: type.id,
          formVersionId: type.publishedFormVersionId,
          hostEmployeeId: hostId,
          purpose: p.purpose,
          status: 'INVITED',
          inviteId: id,
          inviteeName: person.name,
          inviteeMobile: person.mobile,
          inviteeCompany: person.company ?? null,
          inviteeEmail: person.email ?? null,
        },
      });
      people += 1;
    }
  }
  return { invites, people };
}
