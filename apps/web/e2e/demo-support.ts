/**
 * @file e2e/demo-support.ts
 *
 * Helpers for the demo-story E2E (demo-story.spec.ts): a small typed client for the REAL API
 * (setup, QR tokens, cleanup and restoring the demo data) and the identifiers of the demo data.
 *
 * Why an API client next to a UI test: the scenes drive the screens, but cleanup (check every
 * visit out, restore the visitor identifier and the form) must also work when a UI step failed, so
 * it goes through the API directly. The API is called on :4100 as a loopback client, where the
 * per-test `X-Forwarded-For` picks the rate-limit bucket (same trick as support.ts).
 */
import { randomInt } from 'node:crypto';
import { request as pwRequest, type APIRequestContext } from '@playwright/test';
import { randomIp } from './support';

/** Direct API base (not through the Vite proxy). */
export const API = 'http://localhost:4100/api/v1';

/** A 64x64 JPEG, small enough to inline: the visitor photo for visits created through the API. */
export const TINY_JPEG = Buffer.from(
  '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABAAEADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAUG/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AgAbZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf/9k=',
  'base64',
);

/** The seeded repeat visitor (docs/DEMO_PLAN.md scene 5). */
export const REPEAT = { mobile: '9876543210', name: 'Rahul Sharma' } as const;

/** A unique valid Indian mobile number (starts with 9) so every run is a NEW visitor. */
export function uniqueMobile(): string {
  return `9${String(randomInt(0, 1e9)).padStart(9, '0')}`;
}

/** A short unique suffix for names and labels created by one run. */
export function runTag(): string {
  return `${Date.now().toString(36).slice(-5)}${randomInt(10, 99)}`;
}

/** A visit as the API returns it (only the fields the tests read). */
export interface ApiVisit {
  id: string;
  status: string;
  qrToken: string | null;
  badgeNo: string | null;
  visitor: { fullName: string };
  host: { id: string; name: string };
}

/** Form definition shape used for publish/restore. */
export interface FormDef {
  fields: Record<string, unknown>[];
  consentText: string;
}

/** A visitor type as returned by `GET /admin/visitor-types`. */
export interface ApiType {
  id: string;
  code: string;
  name: string;
  form: { version: number; versionId: string; definition: FormDef };
}

/** An authenticated API session for one demo account. */
export class ApiSession {
  private constructor(
    private readonly ctx: APIRequestContext,
    private readonly token: string,
    readonly ip: string,
  ) {}

  /** Logs in with email + password through the API. */
  static async login(email: string, password: string): Promise<ApiSession> {
    const ip = randomIp();
    const ctx = await pwRequest.newContext({ extraHTTPHeaders: { 'X-Forwarded-For': ip } });
    const res = await ctx.post(`${API}/auth/login`, { data: { email, password } });
    if (res.status() !== 200) throw new Error(`API login ${email}: ${res.status()}`);
    const { accessToken } = (await res.json()) as { accessToken: string };
    return new ApiSession(ctx, accessToken, ip);
  }

  /** Calls the API with the Bearer token; returns status + parsed JSON (null when empty). */
  async call<T = unknown>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: T }> {
    const res = await this.ctx.fetch(`${API}${path}`, {
      method,
      data: body,
      headers: { Authorization: `Bearer ${this.token}`, ...headers },
    });
    const text = await res.text();
    return { status: res.status(), body: (text ? JSON.parse(text) : null) as T };
  }

  /** @returns The first gate id of the user's sites. */
  async gateId(): Promise<string> {
    const { body } = await this.call<{ items: { id: string }[] }>('GET', '/gates');
    const id = body.items[0]?.id;
    if (!id) throw new Error('no gate');
    return id;
  }

  /** Reads one visit (the guard also gets the QR token). */
  async visit(id: string): Promise<ApiVisit> {
    return (await this.call<ApiVisit>('GET', `/visits/${id}`)).body;
  }

  /** @returns Visits currently inside whose name contains `q` (name, mobile or badge). */
  async inside(q: string): Promise<ApiVisit[]> {
    const { body } = await this.call<{ items: ApiVisit[] }>(
      'GET',
      `/visits?status=CHECKED_IN&q=${encodeURIComponent(q)}`,
    );
    return body.items;
  }

  /** Visitor types with forms (admin view). */
  async types(): Promise<ApiType[]> {
    return (await this.call<ApiType[]>('GET', '/admin/visitor-types')).body;
  }

  /** Host (employee) id by employee code, e.g. `E001`. */
  async employee(code: string): Promise<{ id: string; name: string; code: string }> {
    const { body } = await this.call<{ id: string; name: string; code: string }[]>(
      'GET',
      '/employees?limit=50',
    );
    const found = body.find((e) => e.code === code);
    if (!found) throw new Error(`employee ${code} not found`);
    return found;
  }

  /**
   * Creates a visit through the API (photo upload + `POST /visits`), for tests where the screens
   * under test are the waiting/decision screens and not the check-in stepper.
   */
  async createVisit(opts: {
    type: ApiType;
    hostEmployeeId: string;
    name: string;
    mobile: string;
    customData: Record<string, unknown>;
  }): Promise<ApiVisit> {
    const upload = await this.ctx.post(`${API}/files?kind=VISITOR_PHOTO`, {
      headers: { Authorization: `Bearer ${this.token}` },
      multipart: { file: { name: 'p.jpg', mimeType: 'image/jpeg', buffer: TINY_JPEG } },
    });
    if (upload.status() >= 300) throw new Error(`photo upload ${upload.status()}`);
    const { id: photoFileId } = (await upload.json()) as { id: string };
    const res = await this.call<ApiVisit>(
      'POST',
      '/visits',
      {
        visitorTypeId: opts.type.id,
        mobile: opts.mobile,
        fullName: opts.name,
        photoFileId,
        hostEmployeeId: opts.hostEmployeeId,
        purpose: 'Meeting',
        customData: opts.customData,
        formVersionId: opts.type.form.versionId,
        consent: true,
      },
      { 'x-gate-id': await this.gateId() },
    );
    if (res.status !== 201 && res.status !== 200)
      throw new Error(`create visit ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
  }

  /** Checks a visit out by id; a visit that is not inside (409/404) is ignored. */
  async checkOut(visitId: string): Promise<number> {
    return (await this.call('POST', '/visits/checkout', { visitId })).status;
  }

  /** Releases the HTTP context. */
  async dispose(): Promise<void> {
    await this.ctx.dispose();
  }
}

/** The visitor-identifier setting that the demo ships with. */
export const MOBILE_IDENTIFIER = {
  type: 'MOBILE',
  label: 'Mobile number',
  uppercase: true,
} as const;
