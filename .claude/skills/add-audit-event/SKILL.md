---
name: add-audit-event
description: Make an Entry Gate action auditable correctly: audit record in the same transaction, correct category/action naming, no personal data in changes, required reasons, sensitive-read logging, and a test. Use whenever you add or change a state-changing operation or a sensitive read.
---

# Auditing an action

Background: SYSTEM_DESIGN §11, CONVENTIONS §6. Rule: **no change without an audit record**.

## For a write (state change)

```ts
await this.prisma.$transaction(async (tx) => {
  const before = await tx.visit.findFirstOrThrow({ where: { id, tenantId } });
  const after = await tx.visit.update({ where: { id }, data: { status: 'CHECKED_OUT', ... } });
  // Same transaction: if the audit insert fails, the check-out is rolled back (ADR-005).
  await this.audit.record(tx, {
    category: 'VISIT',
    action: 'VISIT.CHECKED_OUT',          // CATEGORY.PAST_TENSE_VERB
    entity: 'visit',
    entityId: after.id,
    entityLabel: `Visit ${after.badgeNo}`, // human-readable, no personal data
    changes: diff(before, after, { redact: ['fullName', 'mobile'] }),
    reason: dto.reason,                    // required if the action is in audit.reasonRequired
  });
});
```

The actor, role, IP, user agent, device, site, gate and request id come from `RequestContext`. Don't pass them yourself.

## For a sensitive read
`this.audit.recordAccess({ action: 'VISIT.PHOTO_VIEWED', entity: 'visit', entityId })`. This is batched and asynchronous.

## For denied or failed actions
Record with `outcome: 'DENIED'` (permission or scope) or `'FAILED'` (e.g. bad QR token) **outside** the rolled-back transaction.

## Checklist
- [ ] Action name added to the `AuditAction` union in `packages/shared/src/enums.ts`
- [ ] `changes` contain no personal data values or secrets (use `redact`)
- [ ] If the action needs a reason, it is listed in the default `audit.reasonRequired` and the endpoint rejects a missing reason with `REASON_REQUIRED`
- [ ] Test: the operation creates exactly the expected audit row, and rolls back when the audit insert fails
- [ ] If the event should alert admins, add it to the `audit.alertOn` defaults
