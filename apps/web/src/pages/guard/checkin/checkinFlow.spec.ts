/**
 * @file pages/guard/checkin/checkinFlow.spec.ts
 * @module web/pages/guard/checkin
 *
 * The check-in step logic: when the guard may continue, the photo skip rule, the watchlist BLOCK,
 * the repeat-visitor shortcut and the request body (validated with the shared `CreateVisitSchema`);
 * the masked number the server keeps (ADR-053): no `mobile` sent unless the guard changes it.
 */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- test fixture */
import { describe, expect, it } from 'vitest';
import {
  CreateVisitSchema,
  type ExpectedVisit,
  type VisitorIdentifierConfig,
  type VisitorLookupResponse,
  type VisitorType,
} from '@entrygate/shared';
import {
  buildCreateVisit,
  canProceed,
  canQuickCheckIn,
  contactMobileText,
  EMPTY_CHECKIN,
  hasContactMobile,
  nextStep,
  prefillFromInvite,
  prefillFromLookup,
  prevStep,
  quickNext,
  showsContactField,
  type CheckInState,
} from './checkinFlow';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const vendor: VisitorType = {
  id: id(1),
  code: 'VENDOR',
  name: 'Vendor',
  color: '#fa8c16',
  requiresApproval: true,
  photoRequired: true,
  maxDurationMinutes: 240,
  maxStayEnabled: true,
  isActive: true,
  sortOrder: 10,
  form: {
    versionId: id(2),
    version: 3,
    definition: {
      consentText: 'I agree.',
      fields: [{ key: 'company', label: 'Company', type: 'text', required: true }],
    },
  },
};
const guest: VisitorType = {
  ...vendor,
  id: id(3),
  code: 'GUEST',
  name: 'Guest',
  photoRequired: false,
  requiresApproval: false,
  form: { versionId: id(4), version: 1, definition: { consentText: 'ok', fields: [] } },
};

const known: VisitorLookupResponse = {
  watchlist: 'NONE',
  invites: [],
  visitor: {
    id: id(9),
    mobileMasked: '98xxxxxx10',
    // A visitor.mobile_view holder's lookup (admin at the gate): the full number too.
    mobile: '9876543210',
    identifier: { type: 'MOBILE', display: '9876543210' },
    fullName: 'Rahul Sharma',
    photoFileId: id(10),
    visitCount: 7,
    lastVisitAt: '2026-12-10T09:00:00.000Z',
    lastCustomData: { VENDOR: { company: 'ABC Traders' } },
    lastVisitorTypeId: vendor.id,
    lastHost: { id: id(11), name: 'Rahul Mehta' },
  },
};

const at = (step: CheckInState['step'], extra: Partial<CheckInState> = {}): CheckInState => ({
  ...EMPTY_CHECKIN,
  step,
  ...extra,
});

describe('check-in step logic', () => {
  it('needs a valid mobile and a finished lookup on step 1; BLOCK stops', () => {
    expect(canProceed(at('mobile', { identifier: '12345', mobile: '12345' }), undefined)).toBe(
      false,
    );
    expect(
      canProceed(at('mobile', { identifier: '9876543210', mobile: '9876543210' }), undefined),
    ).toBe(false);
    expect(
      canProceed(
        at('mobile', {
          identifier: '9876543210',
          mobile: '9876543210',
          lookup: { visitor: null, watchlist: 'NONE', invites: [] },
        }),
        undefined,
      ),
    ).toBe(true);
    expect(
      canProceed(
        at('mobile', {
          identifier: '9876543210',
          mobile: '9876543210',
          lookup: { visitor: null, watchlist: 'ALERT', invites: [] },
        }),
        undefined,
      ),
    ).toBe(true);
    expect(
      canProceed(
        at('mobile', {
          identifier: '9876543210',
          mobile: '9876543210',
          lookup: { visitor: null, watchlist: 'BLOCK', invites: [] },
        }),
        undefined,
      ),
    ).toBe(false);
  });

  it('allows skipping the photo only when the type does not require one', () => {
    expect(canProceed(at('photo'), vendor)).toBe(false);
    expect(canProceed(at('photo', { photoFileId: id(20) }), vendor)).toBe(true);
    expect(canProceed(at('photo'), guest)).toBe(true);
  });

  it('validates the dynamic form and the name on the details step', () => {
    expect(canProceed(at('details', { fullName: 'Rahul Sharma' }), vendor)).toBe(false);
    expect(
      canProceed(at('details', { fullName: 'R', customData: { company: 'ABC' } }), vendor),
    ).toBe(false);
    // MOBILE identifier: the number typed on the first screen is the contact number.
    expect(
      canProceed(
        at('details', {
          identifier: '9876543210',
          mobile: '9876543210',
          fullName: 'Rahul Sharma',
          customData: { company: 'ABC' },
        }),
        vendor,
      ),
    ).toBe(true);
  });

  it('needs no tick when visit.consentCheckbox is off (notice only)', () => {
    const answered = { company: 'ABC' };
    const off = { consentCheckbox: false };
    expect(canProceed(at('review', { customData: answered }), vendor, undefined, off)).toBe(true);
    expect(canProceed(at('consent'), vendor, undefined, off)).toBe(true);
    // The details are still checked.
    expect(canProceed(at('review'), vendor, undefined, off)).toBe(false);
    // On (or not given): the tick is required.
    expect(canProceed(at('consent'), vendor, undefined, { consentCheckbox: true })).toBe(false);
  });

  it('needs host + purpose, then consent', () => {
    expect(canProceed(at('host', { host: { id: id(11), name: 'X' } }), vendor)).toBe(false);
    expect(
      canProceed(at('host', { host: { id: id(11), name: 'X' }, purpose: 'Meeting' }), vendor),
    ).toBe(true);
    expect(canProceed(at('review'), vendor)).toBe(false);
    const answered = { company: 'ABC' };
    expect(canProceed(at('review', { consent: true, customData: answered }), vendor)).toBe(true);
    // The review re-checks the details: a required answer that is missing blocks check-in.
    expect(canProceed(at('review', { consent: true }), vendor)).toBe(false);
    // With the consent on its own screen the review does not need the checkbox.
    expect(
      canProceed(at('review', { customData: answered }), vendor, undefined, {
        consentOnReview: false,
      }),
    ).toBe(true);
  });

  it('moves through the steps in order', () => {
    expect(nextStep('mobile')).toBe('type');
    expect(nextStep('review')).toBe('review');
    expect(prevStep('details')).toBe('photo');
    expect(prevStep('mobile')).toBe('mobile');
  });

  it('pre-fills a repeat visitor and offers the quick path', () => {
    const state = prefillFromLookup(at('mobile', { mobile: '9876543210' }), known, [vendor, guest]);
    expect(state).toMatchObject({
      fullName: 'Rahul Sharma',
      typeId: vendor.id,
      photoFileId: id(10),
      customData: { company: 'ABC Traders' },
    });
    expect(state.host?.name).toBe('Rahul Mehta');
    expect(canQuickCheckIn(state, [vendor, guest])).toBe(true);
  });

  it('still offers the quick path without a stored photo and sends the guard to the photo step', () => {
    const noPhoto = { ...known, visitor: { ...known.visitor!, photoFileId: null } };
    const state = prefillFromLookup(at('mobile', { mobile: '9876543210' }), noPhoto, [vendor]);
    expect(canQuickCheckIn(state, [vendor])).toBe(true);
    expect(quickNext(state, vendor)).toBe('photo');
    expect(quickNext({ ...state, photoFileId: id(10) }, vendor)).toBe('review');
    expect(quickNext({ ...state, photoFileId: null }, guest)).toBe('review');
  });

  it('sends the repeat visitor to the details when the form changed, and refuses when the type is gone or BLOCK', () => {
    const changed: VisitorType = {
      ...vendor,
      form: {
        ...vendor.form,
        definition: {
          ...vendor.form.definition,
          fields: [
            { key: 'company', label: 'Company', type: 'text', required: true },
            { key: 'serial', label: 'Laptop serial no.', type: 'text', required: true },
          ],
        },
      },
    };
    const state = prefillFromLookup(at('mobile'), known, [changed]);
    expect(canQuickCheckIn(state, [changed])).toBe(true);
    expect(quickNext(state, changed)).toBe('details');
    expect(canQuickCheckIn(prefillFromLookup(at('mobile'), known, [guest]), [guest])).toBe(false);
    const blocked = { ...known, watchlist: 'BLOCK' as const, invites: [] };
    expect(canQuickCheckIn(prefillFromLookup(at('mobile'), blocked, [vendor]), [vendor])).toBe(
      false,
    );
  });

  it('builds a request body the API contract accepts', () => {
    const state: CheckInState = {
      ...prefillFromLookup(at('review', { mobile: '9876543210' }), known, [vendor]),
      purpose: ' Meeting ',
      consent: true,
    };
    const body = buildCreateVisit(state, vendor);
    expect(CreateVisitSchema.safeParse(body).success).toBe(true);
    expect(body).toMatchObject({
      visitorTypeId: vendor.id,
      formVersionId: vendor.form.versionId,
      purpose: 'Meeting',
      hostEmployeeId: id(11),
      photoFileId: id(10),
    });
  });

  describe('configurable identifier (ADR-024)', () => {
    const custom: VisitorIdentifierConfig = {
      type: 'CUSTOM',
      label: 'Employee code',
      pattern: String.raw`^EMP\d{4}$`,
      uppercase: true,
    };
    const email: VisitorIdentifierConfig = { type: 'EMAIL', label: 'Email', uppercase: true };
    const idNo: VisitorIdentifierConfig = { type: 'ID_NUMBER', label: 'ID', uppercase: true };
    const none: VisitorLookupResponse = { visitor: null, watchlist: 'NONE', invites: [] };

    it('accepts a custom code only when it matches the pattern (case-insensitive when uppercased)', () => {
      expect(
        canProceed(at('mobile', { identifier: 'emp0042', lookup: none }), undefined, custom),
      ).toBe(true);
      expect(
        canProceed(at('mobile', { identifier: 'EMP42', lookup: none }), undefined, custom),
      ).toBe(false);
      expect(
        canProceed(at('mobile', { identifier: '9876543210', lookup: none }), undefined, custom),
      ).toBe(false);
    });

    it('validates email and ID number identifiers', () => {
      expect(
        canProceed(at('mobile', { identifier: 'a@b.in', lookup: none }), undefined, email),
      ).toBe(true);
      expect(
        canProceed(at('mobile', { identifier: 'not-an-email', lookup: none }), undefined, email),
      ).toBe(false);
      expect(
        canProceed(at('mobile', { identifier: 'abcd 1234', lookup: none }), undefined, idNo),
      ).toBe(true);
      expect(canProceed(at('mobile', { identifier: 'ab', lookup: none }), undefined, idNo)).toBe(
        false,
      );
    });

    it('needs the mobile number on the details step when the identifier is not a mobile', () => {
      const base = { fullName: 'Rahul Sharma', customData: { company: 'ABC' } };
      expect(canProceed(at('details', base), vendor, custom)).toBe(false);
      expect(canProceed(at('details', { ...base, mobile: '98765' }), vendor, custom)).toBe(false);
      expect(canProceed(at('details', { ...base, mobile: '9876543210' }), vendor, custom)).toBe(
        true,
      );
      // MOBILE: the identifier is the mobile; the details step does not ask again.
      expect(canProceed(at('details', { ...base, identifier: '9876543210' }), vendor)).toBe(true);
    });

    it('sends the quick path to the details when the contact mobile is missing', () => {
      const state = {
        ...prefillFromLookup(at('mobile', { identifier: 'EMP0042' }), known, [guest]),
        mobile: '',
      };
      expect(quickNext(state, guest, custom)).toBe('details');
      expect(quickNext({ ...state, mobile: '9876543210' }, guest, custom)).toBe('review');
    });

    it('copies the stored contact mobile from the lookup (visitor.mobile_view holder)', () => {
      const state = prefillFromLookup(
        at('mobile', { identifier: 'EMP0042' }),
        known,
        [vendor],
        custom,
      );
      expect(state.mobile).toBe('9876543210');
      expect(state.knownMobile).toBeNull();
    });

    it('sends the identifier only for a non-mobile type, and the body passes the contract', () => {
      const state: CheckInState = {
        ...prefillFromLookup(at('review', { identifier: ' EMP0042 ' }), known, [vendor]),
        purpose: 'Meeting',
        consent: true,
      };
      const body = buildCreateVisit(state, vendor, custom);
      expect(body.identifier).toBe('EMP0042');
      expect(CreateVisitSchema.safeParse(body).success).toBe(true);
      expect(buildCreateVisit(state, vendor).identifier).toBeUndefined();
    });
  });
  describe('number on file, masked by the server (ADR-053)', () => {
    const custom: VisitorIdentifierConfig = {
      type: 'CUSTOM',
      label: 'Employee code',
      pattern: String.raw`^EMP\d{4}$`,
      uppercase: true,
    };
    // What a guard (no visitor.mobile_view) receives: no `mobile`, masked display.
    const { mobile: _full, ...guardVisitor } = known.visitor!;
    void _full;
    const guardKnown: VisitorLookupResponse = { ...known, visitor: guardVisitor };
    const invited: ExpectedVisit = {
      visitId: id(20),
      inviteId: id(21),
      name: 'Meera Iyer',
      mobileMasked: '98xxxxxx01',
      company: 'Acme',
      email: null,
      state: 'INVITED',
      visitStatus: 'INVITED',
      visitorType: { id: guest.id, code: guest.code, name: guest.name, color: guest.color },
      host: { id: id(11), name: 'Rahul Mehta', department: null },
      purpose: 'Project review',
      purposeItemId: null,
      note: null,
      site: { id: id(22), name: 'HQ' },
      gate: null,
      expectedFrom: '2026-12-20T09:00:00.000Z',
      expectedTo: '2026-12-20T11:00:00.000Z',
      arrival: 'ON_TIME',
      arrivalOpensAt: '2026-12-20T07:00:00.000Z',
      arrivalClosesAt: '2026-12-20T15:00:00.000Z',
      canArrive: true,
      autoApprove: true,
      badgeNo: null,
      checkInAt: null,
    };
    const finish = (st: CheckInState): CheckInState => ({
      ...st,
      step: 'review',
      purpose: 'Meeting',
      consent: true,
      customData: { company: 'ABC' },
    });

    it('keeps a stored visitor’s number masked and sends no mobile', () => {
      const state = prefillFromLookup(
        at('mobile', { identifier: 'EMP0042' }),
        guardKnown,
        [vendor],
        custom,
      );
      expect(state.mobile).toBe('');
      expect(state.knownMobile).toEqual({ masked: '98xxxxxx10', from: 'VISITOR' });
      expect(contactMobileText(state)).toBe('98xxxxxx10');
      expect(hasContactMobile(state, custom)).toBe(true);
      expect(canProceed({ ...state, step: 'details' }, vendor, custom)).toBe(true);
      expect(quickNext(state, vendor, custom)).toBe('review');
      const body = buildCreateVisit(finish(state), vendor, custom);
      expect(body).not.toHaveProperty('mobile');
      expect(body.identifier).toBe('EMP0042');
      expect(CreateVisitSchema.safeParse(body).success).toBe(true);
    });

    it('"Change number": an empty input that must be valid, then the typed number is sent', () => {
      const kept = prefillFromLookup(
        at('details', { identifier: 'EMP0042' }),
        guardKnown,
        [vendor],
        custom,
      );
      const changed = { ...kept, knownMobile: null, mobile: '' };
      expect(canProceed(changed, vendor, custom)).toBe(false);
      expect(canProceed({ ...changed, mobile: '91234' }, vendor, custom)).toBe(false);
      const typed = { ...changed, mobile: '9123456789' };
      expect(canProceed(typed, vendor, custom)).toBe(true);
      expect(buildCreateVisit(finish(typed), vendor, custom).mobile).toBe('9123456789');
    });

    it('drops a stored visitor’s number when a later lookup finds nobody', () => {
      const first = prefillFromLookup(
        at('mobile', { identifier: 'EMP0042' }),
        guardKnown,
        [vendor],
        custom,
      );
      const none = prefillFromLookup(
        { ...first, identifier: 'EMP0999' },
        { visitor: null, watchlist: 'NONE', invites: [] },
        [vendor],
        custom,
      );
      expect(none.knownMobile).toBeNull();
      expect(hasContactMobile(none, custom)).toBe(false);
    });

    it('invite arrival, MOBILE identifier: no identifier, masked number, no mobile sent', () => {
      const state = prefillFromInvite(invited, [guest]);
      expect(state).toMatchObject({
        step: 'photo',
        identifier: '',
        mobile: '',
        knownMobile: { masked: '98xxxxxx01', from: 'INVITE' },
      });
      expect(showsContactField(state, { type: 'MOBILE', label: 'Mobile', uppercase: false })).toBe(
        true,
      );
      expect(canProceed({ ...state, step: 'details', customData: {} }, guest)).toBe(true);
      const body = buildCreateVisit(finish(state), guest);
      expect(body).not.toHaveProperty('mobile');
      expect(body).not.toHaveProperty('identifier');
      expect(CreateVisitSchema.safeParse(body).success).toBe(true);
    });

    it('invite arrival, other identifier: the invite’s number wins over a stored visitor’s', () => {
      const start = prefillFromInvite(invited, [guest], custom);
      expect(start.step).toBe('mobile');
      const after = prefillFromLookup(
        { ...start, identifier: 'EMP0042' },
        guardKnown,
        [guest],
        custom,
      );
      expect(after.knownMobile).toEqual({ masked: '98xxxxxx01', from: 'INVITE' });
      expect(after.mobile).toBe('');
    });

    it('a visitor.mobile_view holder still gets the full number pre-filled', () => {
      const state = prefillFromInvite({ ...invited, mobile: '9811000201' }, [guest]);
      expect(state).toMatchObject({
        identifier: '9811000201',
        mobile: '9811000201',
        knownMobile: null,
      });
      expect(showsContactField(state, { type: 'MOBILE', label: 'Mobile', uppercase: false })).toBe(
        false,
      );
      expect(buildCreateVisit(finish(state), guest).mobile).toBe('9811000201');
    });
  });
});

describe('changing the identifier after a visitor was filled in', () => {
  const nobody: VisitorLookupResponse = { visitor: null, watchlist: 'NONE', invites: [] };
  const custom: VisitorIdentifierConfig = {
    type: 'CUSTOM',
    label: 'Employee code',
    uppercase: true,
  };

  it('drops the previous visitor’s details for an unknown person', () => {
    const first = prefillFromLookup(at('mobile', { mobile: '9876543210' }), known, [vendor]);
    const next = prefillFromLookup(
      { ...first, identifier: '9000000000', mobile: '9000000000' },
      nobody,
      [vendor],
    );
    expect(next).toMatchObject({
      fullName: '',
      photoFileId: null,
      typeId: null,
      customData: {},
      host: null,
      mobile: '9000000000',
      knownMobile: null,
      prefilledVisitorId: null,
    });
  });

  it('keeps what the guard typed when no stored visitor had been filled in', () => {
    const typed = at('mobile', { mobile: '9000000000', fullName: 'Typed Name', purpose: 'Visit' });
    expect(prefillFromLookup(typed, nobody, [vendor])).toMatchObject({
      fullName: 'Typed Name',
      purpose: 'Visit',
    });
  });

  it('keeps the invite’s host and name when the identifier finds somebody else', () => {
    const invite = {
      id: id(20),
      name: 'Invited Person',
      mobileMasked: '98xxxxxx01',
      purpose: 'Audit',
      visitorType: { id: vendor.id, code: vendor.code, name: vendor.name, color: vendor.color },
      host: { id: id(21), name: 'Invite Host' },
    } as unknown as ExpectedVisit;
    const start = prefillFromInvite(invite, [vendor], custom);
    const found = prefillFromLookup({ ...start, identifier: 'EMP0042' }, known, [vendor], custom);
    const host = { id: invite.host.id, name: 'Invite Host' };
    expect(found).toMatchObject({ fullName: 'Invited Person', host, purpose: 'Audit' });
    const none = prefillFromLookup({ ...found, identifier: 'EMP0999' }, nobody, [vendor], custom);
    expect(none).toMatchObject({
      fullName: 'Invited Person',
      host,
      photoFileId: null,
      customData: start.customData,
    });
  });
});
