/**
 * @file features/security/editVisitModel.spec.ts
 * @module web/features/security
 *
 * Unit tests of the Edit visit logic: only changed fields are sent, the reason is mandatory, an
 * extended stay must be after check-in, the quick buttons count from the later of the form time and
 * now (so an overstayer turns back to normal), and ID-number answers stay untouched.
 */
import { describe, expect, it } from 'vitest';
import type { VisitDetail } from '@entrygate/shared';
import {
  EXTEND_MINUTES,
  buildEditPayload,
  canExtendStay,
  editableDefinition,
  extendedLocal,
  fromLocalInput,
  initialEditValues,
  isVisitEditable,
  toLocalInput,
} from './editVisitModel';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = new Date('2026-12-17T10:00:00.000Z');
const minutes = (m: number) => new Date(NOW.getTime() + m * 60_000).toISOString();

function visit(over: Partial<VisitDetail> = {}): VisitDetail {
  return {
    id: id(1),
    status: 'CHECKED_IN',
    badgeNo: 'B-103',
    qrToken: 'abc',
    visitor: { id: id(2), fullName: 'Arun Nair', mobileMasked: '98xxxxxx44', photoFileId: null },
    visitorType: { id: id(3), code: 'VENDOR', name: 'Vendor', color: '#fa8c16' },
    host: { id: id(4), name: 'Vikram Singh', department: 'Engineering' },
    purpose: 'Stationery delivery',
    gateIn: null,
    gateOut: null,
    createdAt: minutes(-300),
    checkInAt: minutes(-300),
    checkOutAt: null,
    expectedOutAt: minutes(-60),
    overstay: true,
    approvalRequestedAt: null,
    customData: { company: 'Paper Co', idNumber: 'XXXXXXXX4321', vehicleNo: 'MH12AB1234' },
    formDefinition: {
      consentText: 'I agree to the recording of my visit details for security and safety purposes.',
      fields: [
        { key: 'company', label: 'Company name', type: 'text', required: true },
        {
          key: 'idNumber',
          label: 'ID card number',
          type: 'text',
          required: true,
          sensitive: 'id_number',
        },
        { key: 'vehicleNo', label: 'Vehicle number', type: 'text', required: false },
      ],
    },
    approvals: [],
    overrideReason: null,
    hostPhone: null,
    ...over,
  };
}

describe('which visits can be edited', () => {
  it('allows only PENDING_APPROVAL and CHECKED_IN, and extending only CHECKED_IN', () => {
    expect(isVisitEditable('CHECKED_IN')).toBe(true);
    expect(isVisitEditable('PENDING_APPROVAL')).toBe(true);
    expect(isVisitEditable('CHECKED_OUT')).toBe(false);
    expect(isVisitEditable('REJECTED')).toBe(false);
    expect(canExtendStay('CHECKED_IN')).toBe(true);
    expect(canExtendStay('PENDING_APPROVAL')).toBe(false);
  });
});

describe('buildEditPayload', () => {
  it('sends only the changed field plus the reason', () => {
    const v = visit();
    const values = {
      ...initialEditValues(v),
      purpose: ' Stationery and toner ',
      reason: 'Corrected',
    };
    const r = buildEditPayload(v, values);
    expect(r).toEqual({ ok: true, data: { purpose: 'Stationery and toner', reason: 'Corrected' } });
  });

  it('requires a reason', () => {
    const v = visit();
    const r = buildEditPayload(v, {
      ...initialEditValues(v),
      purpose: 'Other purpose',
      reason: '  ',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.reason).toBe('editVisit.err.reason');
  });

  it('saves although the stored masked ID cannot match the field’s own pattern', () => {
    const base = visit();
    const v = visit({
      formDefinition: {
        ...base.formDefinition,
        fields: base.formDefinition.fields.map((f) =>
          f.sensitive ? { ...f, pattern: '^[0-9]{12}$', minLength: 12 } : f,
        ),
      },
    });
    const values = initialEditValues(v);
    const r = buildEditPayload(v, {
      ...values,
      customData: { ...values.customData, vehicleNo: 'MH14CD9999' },
      reason: 'Wrong vehicle number',
    });
    expect(r).toEqual({
      ok: true,
      data: { customData: { vehicleNo: 'MH14CD9999' }, reason: 'Wrong vehicle number' },
    });
  });

  it('says so when nothing changed', () => {
    const v = visit();
    const r = buildEditPayload(v, { ...initialEditValues(v), reason: 'Just checking' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.form).toBe('editVisit.err.nothing');
  });

  it('sends the new expected-out time as an ISO instant, without touching other fields', () => {
    const v = visit();
    const values = {
      ...initialEditValues(v),
      expectedOutLocal: toLocalInput(minutes(90)),
      reason: 'Stock count took longer',
    };
    const r = buildEditPayload(v, values);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Object.keys(r.data).sort()).toEqual(['expectedOutAt', 'reason']);
      expect(r.data.expectedOutAt).toBe(fromLocalInput(toLocalInput(minutes(90))));
    }
  });

  it('refuses an expected-out time that is not after check-in', () => {
    const v = visit();
    const r = buildEditPayload(v, {
      ...initialEditValues(v),
      expectedOutLocal: toLocalInput(minutes(-400)),
      reason: 'Typo',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.expectedOut).toBe('editVisit.err.expectedOut');
  });

  it('ignores the time for a visit that is not inside yet', () => {
    const v = visit({ status: 'PENDING_APPROVAL', checkInAt: null, expectedOutAt: null });
    const values = {
      ...initialEditValues(v),
      expectedOutLocal: toLocalInput(minutes(60)),
      reason: 'Fix',
    };
    const r = buildEditPayload(v, values);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.form).toBe('editVisit.err.nothing');
  });

  it('sends only the answers that changed and never the masked ID', () => {
    const v = visit();
    const values = initialEditValues(v);
    const r = buildEditPayload(v, {
      ...values,
      customData: { ...values.customData, vehicleNo: 'MH14XY9999' },
      reason: 'Vehicle changed',
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.customData).toEqual({ vehicleNo: 'MH14XY9999' });
      expect(r.data.purpose).toBeUndefined();
    }
  });

  it('reports a required answer that was cleared', () => {
    const v = visit();
    const values = initialEditValues(v);
    const r = buildEditPayload(v, {
      ...values,
      customData: { ...values.customData, company: '' },
      reason: 'Fix',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.customData?.company).toBe('required');
  });

  it('does not offer ID-number fields for editing', () => {
    expect(editableDefinition(visit().formDefinition).fields.map((f) => f.key)).toEqual([
      'company',
      'vehicleNo',
    ]);
  });
});

describe('extend-stay quick buttons', () => {
  it('offers +30 min, +1 h and +2 h', () => {
    expect(EXTEND_MINUTES).toEqual([30, 60, 120]);
  });

  it('counts from the expected time when it is still in the future', () => {
    const future = toLocalInput(minutes(60));
    expect(extendedLocal(future, 30, NOW)).toBe(toLocalInput(minutes(90)));
  });

  it('counts from now for an overstayer, so the stay ends in the future', () => {
    const past = toLocalInput(minutes(-120));
    expect(extendedLocal(past, 30, NOW)).toBe(toLocalInput(minutes(30)));
    expect(extendedLocal('', 60, NOW)).toBe(toLocalInput(minutes(60)));
  });

  it('adds up when pressed several times', () => {
    const once = extendedLocal(toLocalInput(minutes(-120)), 30, NOW);
    expect(extendedLocal(once, 60, NOW)).toBe(toLocalInput(minutes(90)));
  });

  it('round-trips the local date-time input', () => {
    const local = toLocalInput(minutes(45));
    expect(toLocalInput(fromLocalInput(local))).toBe(local);
    expect(fromLocalInput('')).toBeNull();
    expect(toLocalInput(null)).toBe('');
  });
});
