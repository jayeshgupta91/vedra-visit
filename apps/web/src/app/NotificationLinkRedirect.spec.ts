/**
 * @file app/NotificationLinkRedirect.spec.ts
 * @module web/app
 *
 * Where a notification's visit link opens for each kind of user. The server's `/visits/:id`
 * and `/notifications` links used to land on "Page not found".
 */
import { describe, expect, it } from 'vitest';
import type { AuthUser, Permission } from '@entrygate/shared';
import { notificationTarget } from './NotificationLinkRedirect';

/** A minimal signed-in user for these tests. */
function user(code: string, permissions: Permission[], employeeId?: string): AuthUser {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Test',
    role: { code, name: code },
    permissions,
    ...(employeeId ? { employeeId } : {}),
  } as unknown as AuthUser;
}

const VISIT = '01a28a8a-51d3-7678-9df4-f973d6e1d67c';

describe('notificationTarget', () => {
  it('opens the visit status for a guard', () => {
    expect(notificationTarget(user('GUARD', ['visit.checkin', 'visit.view']), VISIT)).toBe(
      `/guard/visit/${VISIT}`,
    );
  });
  it('opens "My visitors" for a host', () => {
    expect(
      notificationTarget(user('HOST', ['approval.decide', 'invite.create'], 'e1'), VISIT),
    ).toBe('/host');
  });
  it('opens "My visitors" for a director (admin who receives visitors), not the guard result', () => {
    const director = user(
      'ADMIN',
      ['user.manage', 'approval.decide', 'invite.create', 'visit.checkin', 'visit.view'],
      'e9',
    );
    expect(notificationTarget(director, VISIT)).toBe('/host');
  });
  it("opens Today's log for an admin who does not receive visitors", () => {
    expect(
      notificationTarget(user('ADMIN', ['user.manage', 'visit.checkin', 'visit.view']), VISIT),
    ).toBe('/guard/log');
  });
  it("opens Today's log for someone who can only view visits", () => {
    expect(notificationTarget(user('AUDITOR', ['visit.view']), VISIT)).toBe('/guard/log');
  });
  it('without a visit, opens the home screen', () => {
    const target = notificationTarget(user('GUARD', ['visit.checkin']), undefined);
    expect(target).not.toMatch(/notifications|visits/);
  });
});
