/**
 * @file api/gate.ts
 * @module web/api
 *
 * The gate this tablet is standing at. Check-in and check-out send it as the `x-gate-id` header
 * so every visit and audit record knows where it happened (SYSTEM_DESIGN §6, request context).
 *
 * The choice is remembered on the device (localStorage; a gate id is not personal data). Gates
 * are listed by `GET /gates` (TODO(contract): not yet in packages/shared; the demo API may not
 * provide it, in which case the selector stays hidden and no header is sent).
 */
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiRequest, onGateRejected } from './client';

const KEY = 'eg.gate';
const listeners = new Set<() => void>();

/** The server refused the saved gate and it was forgotten: the next automatic pick says so. */
let gateWasRejected = false;

/** Set when the remembered gate disappeared (closed by an admin) and another was chosen. */
let fallbackNotice: { name: string } | null = null;

function setFallbackNotice(next: { name: string } | null): void {
  fallbackNotice = next;
  listeners.forEach((l) => l());
}

/** Short notice that the remembered gate was closed, or null; `dismiss` hides it. */
export function useGateNotice(): { name: string } | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => fallbackNotice,
    () => null,
  );
}

/** Hides the "gate closed" notice. */
export function dismissGateNotice(): void {
  if (fallbackNotice) setFallbackNotice(null);
}

/** One selectable gate. */
export interface GateOption {
  id: string;
  name: string;
  /** The gate's site (the API sends it; an older API may not). */
  siteId?: string;
  /** Gate code, used by show-if rules on `visit.gateCode` (TODO(contract): not in `GET /gates` yet). */
  code?: string;
}

function read(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** The remembered gate id, or null. For non-React callers (request headers). */
export function getSelectedGateId(): string | null {
  return read();
}

/** Remembers a gate on this device and tells subscribers. */
export function setSelectedGateId(id: string | null): void {
  try {
    if (id) localStorage.setItem(KEY, id);
    else localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the choice just won't survive a reload.
  }
  listeners.forEach((l) => l());
}

// A refused gate (403 GATE_NOT_ALLOWED: deleted, or not at the user's sites) is forgotten at once,
// on every screen. Admin and host screens have no gate picker, so without this every live-stream
// ticket and config load would keep failing with the stale id. Subscribers (LiveSync, ConfigSync,
// the guard's useSelectedGate) re-run with no gate, and the guard screen picks a valid one.
onGateRejected(() => {
  if (!read()) return;
  gateWasRejected = true;
  setSelectedGateId(null);
});

/** Request headers carrying the current gate (empty when none is chosen). */
export function gateHeaders(): Record<string, string> {
  const id = read();
  return id ? { 'x-gate-id': id } : {};
}

/**
 * The gate id remembered on this device (reactive), without loading the gate list. The config
 * snapshot and the live stream depend on it: they are scoped by `x-gate-id`.
 */
export function useStoredGateId(): string | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
    () => null,
  );
}

/** Gates of the user's sites, tolerant of an API that does not list them yet. */
export function useGates(): GateOption[] {
  const query = useQuery({
    queryKey: ['gates'],
    queryFn: async () => {
      try {
        return (await apiRequest<{ items: GateOption[] }>('/gates')).items;
      } catch {
        return [] as GateOption[];
      }
    },
    staleTime: 10 * 60_000,
  });
  return query.data ?? [];
}

/**
 * The selected gate, defaulting to the first available gate (remembered) when none is chosen.
 *
 * @returns The gate id (or null) and a setter.
 */
export function useSelectedGate(): { gateId: string | null; setGateId: (id: string) => void } {
  const gates = useGates();
  const stored = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    read,
    () => null,
  );
  const valid = stored && gates.some((g) => g.id === stored) ? stored : null;
  useEffect(() => {
    // First visit on this tablet (or a stale id): pick the first gate so check-in works at once.
    if (!valid && gates[0]) {
      // A remembered gate that is no longer listed was closed (ADR-027), or the server just refused
      // it (forgotten above): say so, do not switch silently.
      if (stored || gateWasRejected) setFallbackNotice({ name: gates[0].name });
      gateWasRejected = false;
      setSelectedGateId(gates[0].id);
    }
  }, [valid, gates, stored]);
  const setGateId = useCallback((id: string) => setSelectedGateId(id), []);
  return { gateId: valid ?? gates[0]?.id ?? null, setGateId };
}
