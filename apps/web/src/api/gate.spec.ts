/**
 * @file api/gate.spec.ts
 * @module web/api
 *
 * The saved gate (`eg.gate`) is forgotten when the server refuses it (403 GATE_NOT_ALLOWED), so a
 * stale id (gate deleted, e.g. after a demo reseed) cannot keep the live stream and config loads
 * failing on admin and host screens, which have no gate picker. Production, 2026-12-18: an admin's
 * browser was refused the live-stream ticket again and again with an old gate id.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { apiRequest, setFetchImplementation } from './client';
import { gateHeaders, getSelectedGateId, setSelectedGateId } from './gate';

const GATE = '01a284ff-670f-7301-a813-d19236040ebe';

const refused = () =>
  new Response(
    JSON.stringify({
      code: 'GATE_NOT_ALLOWED',
      message: 'This device is set to a gate you cannot use.',
    }),
    { status: 403 },
  );

afterEach(() => {
  setFetchImplementation(null);
  setSelectedGateId(null);
});

describe('saved gate', () => {
  it('is forgotten when the server refuses it, and the next request goes without it', async () => {
    setSelectedGateId(GATE);
    const sentGates: (string | null)[] = [];
    setFetchImplementation((_url, init) => {
      const gate = new Headers(init?.headers).get('x-gate-id');
      sentGates.push(gate);
      return Promise.resolve(
        gate ? refused() : new Response(JSON.stringify({ ticket: 't' }), { status: 200 }),
      );
    });

    await expect(
      apiRequest('/events/ticket', { method: 'POST', headers: gateHeaders() }),
    ).rejects.toMatchObject({ status: 403, code: 'GATE_NOT_ALLOWED' });
    expect(getSelectedGateId()).toBeNull();

    // The live client asks for a new ticket: no stale gate any more, so it works.
    await expect(
      apiRequest('/events/ticket', { method: 'POST', headers: gateHeaders() }),
    ).resolves.toEqual({ ticket: 't' });
    expect(sentGates).toEqual([GATE, null]);
  });

  it('is kept for any other refusal', async () => {
    setSelectedGateId(GATE);
    setFetchImplementation(() =>
      Promise.resolve(
        new Response(JSON.stringify({ code: 'FORBIDDEN', message: 'no' }), { status: 403 }),
      ),
    );
    await expect(apiRequest('/visits', { headers: gateHeaders() })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(getSelectedGateId()).toBe(GATE);
  });
});
