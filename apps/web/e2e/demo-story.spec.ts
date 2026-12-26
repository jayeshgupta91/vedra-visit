/**
 * @file e2e/demo-story.spec.ts
 *
 * Risk covered (docs/DEMO_PLAN.md, client demo 2026-12-18): the whole demo story works end to end
 * on the REAL API and dev DB, with SEPARATE browser contexts for admin, guard, host, security and
 * auditor (the refresh cookie is per browser profile, so one profile could hold only one login).
 * A fake camera feeds the photo step. Scenes run in order and share state (serial mode):
 *   1 admin adds a field to the VENDOR form and publishes   2 guard checks in a NEW visitor
 *   3 host ring + approve   4 badge + QR   5 repeat visitor Rahul ("Same as last time")
 *   6 Inside now   7 check-out by QR (token reuse fails) and by search   8 dashboard, reports, Excel
 *   9 audit timeline + integrity   11 reject and override paths   10 configurable identifier.
 *
 * Deviation from the scene list: the form field goes on VENDOR, not GUEST, because only VENDOR
 * (and CONTRACTOR) need host approval in the seed; a GUEST check-in enters directly and would
 * never ring the host. The identifier scene (10) runs last on purpose (it changes a tenant-wide
 * setting) and a try/finally plus afterAll restore MOBILE through the API, even after a failure.
 *
 * Idempotent: unique visitor names/numbers/labels per run, every created visit is checked out
 * (reject leaves no one inside), and afterAll republishes the original VENDOR form.
 */
import { randomInt } from 'node:crypto';
import { type Browser, type BrowserContext, type Page } from '@playwright/test';
import {
  ApiSession,
  MOBILE_IDENTIFIER,
  REPEAT,
  runTag,
  uniqueMobile,
  type ApiType,
  type FormDef,
} from './demo-support';
import { DEMO, HOST_LOGIN, expect, randomIp, staffLogin, test } from './support';

const WEB = 'http://localhost:5173';
const TAG = runTag();
const NEW_VISITOR = `E2E Visitor ${TAG}`;
const NEW_MOBILE = uniqueMobile();
const FIELD_LABEL = `Laptop serial ${TAG}`;
const FIELD_VALUE = `SN-${TAG.toUpperCase()}`;

/** State shared by the scenes. */
const S: {
  admin?: ApiSession;
  guardApi?: ApiSession;
  vendor?: ApiType;
  originalForm?: FormDef;
  browser?: Browser;
  hostCode: string;
  hostName: string;
  visitId?: string;
  qrToken?: string;
  badgeNo?: string;
  rahulVisitId?: string;
  rahulHostCode?: string;
  created: string[];
} = { hostCode: 'E001', hostName: '', created: [] };

let contexts: BrowserContext[] = [];
const pages: Record<string, Page> = {};

/** Opens a context with its own client IP (rate-limit bucket) and the camera permission. */
async function newCtx(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    baseURL: WEB,
    permissions: ['camera'],
    extraHTTPHeaders: { 'X-Forwarded-For': randomIp() },
  });
  contexts.push(ctx);
  return ctx;
}

/** Types a number on the guard's on-screen number pad. */
async function typeOnPad(page: Page, digits: string): Promise<void> {
  // The check-in identifier is a real input (device keyboard); no on-screen number pad.
  await page.locator('#visitor-identifier').fill(digits);
}

/** Fake-camera photo step: take a photo and accept it. */
async function takePhoto(page: Page): Promise<void> {
  const take = page.getByRole('button', { name: 'Take photo' });
  await expect(take).toBeEnabled({ timeout: 15_000 });
  await take.click();
  await page.getByRole('button', { name: 'Use this photo' }).click();
}

/** Picks the host in the check-in host step by typing the name and tapping the card. */
async function pickHost(page: Page, name: string): Promise<void> {
  await page.getByLabel('Search by name or department').fill(name);
  await page
    .getByRole('button', { name: new RegExp(name) })
    .first()
    .click();
  await page.getByText('Business meeting', { exact: true }).click();
}

/** Consent checkbox + final "Check in" tap on the review step. */
async function consentAndSubmit(page: Page): Promise<void> {
  await expect(page.getByText('Check and confirm')).toBeVisible();
  // visit.consentCheckbox is off by default: the privacy notice shows without a tick box.
  await expect(page.getByText('Privacy notice')).toBeVisible();
  await page.getByRole('button', { name: /Check in$/ }).click();
}

/** The host approves the ringing visit for `visitor`. */
async function hostApproves(host: Page, visitor: string): Promise<void> {
  const ring = host.getByRole('alertdialog', { name: 'Visitor waiting' });
  await expect(ring).toBeVisible({ timeout: 20_000 });
  await expect(ring).toContainText(visitor);
  await ring.getByRole('button', { name: /Approve$/ }).click();
  await expect(ring).toBeHidden({ timeout: 15_000 });
}

/** Logs a host in a fresh context (a different employee than the main host context). */
async function openHost(code: string): Promise<Page> {
  const ctx = await newCtx(S.browser!);
  const page = await ctx.newPage();
  await staffLogin(page, HOST_LOGIN[code]!, DEMO.password);
  await expect(page).toHaveURL(/\/host$/);
  pages[`host-${code}`] = page;
  return page;
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  S.browser = browser;
  S.admin = await ApiSession.login(DEMO.admin, DEMO.password);
  S.guardApi = await ApiSession.login(DEMO.guard, DEMO.password);
  const types = await S.admin.types();
  S.vendor = types.find((t) => t.code === 'VENDOR');
  expect(S.vendor, 'VENDOR type in the seed').toBeDefined();
  S.originalForm = structuredClone(S.vendor!.form.definition);
  S.hostName = (await S.admin.employee(S.hostCode)).name;

  // Long-lived contexts for the actors that stay logged in across scenes.
  for (const name of ['admin', 'guard', 'host']) {
    const ctx = await newCtx(browser);
    pages[name] = await ctx.newPage();
  }
  await staffLogin(pages['admin']!, DEMO.admin, DEMO.password);
  await expect(pages['admin']!).toHaveURL(/\/admin$/);
  await staffLogin(pages['guard']!, DEMO.guard, DEMO.password);
  await expect(pages['guard']!).toHaveURL(/\/guard$/);
  await staffLogin(pages['host']!, HOST_LOGIN[S.hostCode]!, DEMO.password);
  await expect(pages['host']!).toHaveURL(/\/host$/);
});

test.afterAll(async () => {
  // Cleanup must run even when a scene failed half way. Every step is independent and best effort.
  const guard = S.guardApi;
  const admin = S.admin;
  try {
    if (guard) {
      for (const id of S.created) await guard.checkOut(id);
      for (const v of await guard.inside('E2E ')) await guard.checkOut(v.id);
    }
  } finally {
    try {
      if (admin && S.vendor && S.originalForm) {
        const now = (await admin.types()).find((t) => t.code === 'VENDOR');
        if (now && JSON.stringify(now.form.definition) !== JSON.stringify(S.originalForm)) {
          await admin.call('PUT', `/admin/visitor-types/${S.vendor.id}/form`, {
            definition: S.originalForm,
          });
        }
      }
    } finally {
      try {
        // 409 SETTING_UNCHANGED just means it is already MOBILE.
        if (admin) await admin.call('PUT', '/admin/settings/visitor-identifier', MOBILE_IDENTIFIER);
      } finally {
        await admin?.dispose();
        await guard?.dispose();
        for (const c of contexts) await c.close();
        contexts = [];
      }
    }
  }
});

test('1. admin adds a text field to the Vendor form and publishes a new version', async () => {
  const page = pages['admin']!;
  await page.goto('/admin/config');
  await page.getByText('Vendor', { exact: true }).first().click();
  const badge = page.getByText(/Published: version \d+/);
  await expect(badge).toBeVisible();
  const before = Number(/version (\d+)/.exec((await badge.textContent()) ?? '')?.[1]);

  await page.getByRole('button', { name: 'Add a field' }).click();
  await page.getByLabel('Field label').last().fill(FIELD_LABEL);
  // Live preview shows the new field before publishing.
  await expect(page.getByText(FIELD_LABEL).first()).toBeVisible();
  await page.getByRole('button', { name: 'Publish new version' }).click();
  // The version badge moves on. (The "Published as version N" toast is NOT asserted: the builder
  // remounts on the new version key and its message holder goes with it, so the toast never shows.
  // Reported as a UX bug, features/admin is owned by another agent.)
  await expect(page.getByText(`Published: version ${before + 1}`)).toBeVisible();

  // The API agrees: the published definition has the field.
  const vendor = (await S.admin!.types()).find((t) => t.code === 'VENDOR')!;
  expect(vendor.form.version).toBe(before + 1);
  expect(vendor.form.definition.fields.map((f) => f['label'])).toContain(FIELD_LABEL);
  S.vendor = vendor;
});

test('2. guard checks in a NEW visitor with a photo and the new field filled', async () => {
  const page = pages['guard']!;
  await page.goto('/guard/check-in');
  await typeOnPad(page, NEW_MOBILE);
  await expect(page.getByText('New visitor. Tap Next to continue.')).toBeVisible();
  await page.getByRole('button', { name: /^Next/ }).click();
  await page.getByRole('button', { name: /Vendor/ }).click();
  await takePhoto(page);

  await page.getByLabel('Full name').fill(NEW_VISITOR);
  await page.getByLabel('Company').fill('E2E Traders');
  await page.getByLabel('ID type').click();
  await page.getByTitle('PAN').click();
  await page.getByLabel(FIELD_LABEL).fill(FIELD_VALUE);
  await page.getByRole('button', { name: /^Next/ }).click();

  await pickHost(page, S.hostName);
  await page.getByRole('button', { name: /^Next/ }).click();
  await expect(page.getByText(FIELD_VALUE)).toBeVisible(); // review shows the new answer
  await consentAndSubmit(page);

  await expect(page).toHaveURL(/\/guard\/visit\/[0-9a-f-]{36}$/);
  await expect(page.getByText(`Waiting for ${S.hostName}`)).toBeVisible();
  S.visitId = /visit\/([0-9a-f-]{36})$/.exec(page.url())![1]!;
  S.created.push(S.visitId);
  expect((await S.guardApi!.visit(S.visitId)).status).toBe('PENDING_APPROVAL');
});

test('3. the host ring appears in the host context and the host approves', async () => {
  await hostApproves(pages['host']!, NEW_VISITOR);
});

test('4. the guard screen turns into the badge with the QR code', async () => {
  const page = pages['guard']!;
  await expect(page.getByText('Approved', { exact: true })).toBeVisible({ timeout: 20_000 });
  const badge = page.getByLabel('Visitor pass');
  await expect(badge).toBeVisible();
  await expect(badge).toContainText(NEW_VISITOR);
  const qr = page.getByAltText('QR code for check-out');
  await expect(qr).toBeVisible();
  // The QR image really rendered (decoded to pixels), not a broken image.
  await expect
    .poll(() => qr.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 10_000 })
    .toBeGreaterThan(50);
  const visit = await S.guardApi!.visit(S.visitId!);
  expect(visit.status).toBe('CHECKED_IN');
  expect(visit.badgeNo).toBeTruthy();
  expect(visit.qrToken, 'guard receives the QR token').toBeTruthy();
  S.qrToken = visit.qrToken!;
  S.badgeNo = visit.badgeNo!;
});

test('5. repeat visitor Rahul: photo card, "Same as last time", check-in, host approves', async () => {
  const guardApi = S.guardApi!;
  // Rahul's last host decides which host context must approve him.
  const lookup = await guardApi.call<{
    visitor: {
      fullName: string;
      photoFileId: string | null;
      lastHost: { name: string } | null;
    } | null;
  }>('GET', `/visitors/lookup?identifier=${REPEAT.mobile}`);
  expect(lookup.body.visitor?.fullName).toBe(REPEAT.name);
  expect(lookup.body.visitor?.photoFileId, 'stored photo').toBeTruthy();
  const lastHost = lookup.body.visitor?.lastHost?.name;
  expect(lastHost, 'seeded repeat visitor has a last host').toBeTruthy();
  const emp = await guardApi.call<{ code: string; name: string }[]>('GET', '/employees?limit=50');
  S.rahulHostCode = emp.body.find((e) => e.name === lastHost)!.code;

  // If Rahul is still inside from an earlier run, release him first.
  for (const v of await guardApi.inside(REPEAT.mobile)) await guardApi.checkOut(v.id);

  const page = pages['guard']!;
  await page.goto('/guard/check-in');
  await typeOnPad(page, REPEAT.mobile);
  const card = page.getByLabel('Returning visitor');
  await expect(card).toBeVisible();
  await expect(card).toContainText(REPEAT.name);
  // The stored photo is shown: an <img> that loaded (authenticated blob URL), not initials.
  const photo = card.getByRole('img', { name: REPEAT.name });
  await expect(photo).toBeVisible();
  await expect
    .poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth), { timeout: 10_000 })
    .toBeGreaterThan(0);

  await card.getByRole('button', { name: 'Same as last time' }).click();
  await expect(page.getByText('Check and confirm')).toBeVisible(); // straight to review
  await expect(page.getByText(REPEAT.name).first()).toBeVisible();
  await consentAndSubmit(page);
  await expect(page).toHaveURL(/\/guard\/visit\/[0-9a-f-]{36}$/);
  S.rahulVisitId = /visit\/([0-9a-f-]{36})$/.exec(page.url())![1]!;
  S.created.push(S.rahulVisitId);

  const rahulHost =
    S.rahulHostCode === S.hostCode ? pages['host']! : await openHost(S.rahulHostCode);
  await hostApproves(rahulHost, REPEAT.name);
  await expect(page.getByText('Approved', { exact: true })).toBeVisible({ timeout: 20_000 });
  expect((await guardApi.visit(S.rahulVisitId)).status).toBe('CHECKED_IN');
});

test('6. Inside now lists both visitors', async () => {
  const page = pages['guard']!;
  await page.goto('/guard/inside');
  await expect(page.getByText(/Inside now: \d+/)).toBeVisible();
  await expect(page.getByText(REPEAT.name).first()).toBeVisible();
  await expect(page.getByText(NEW_VISITOR).first()).toBeVisible();
});

test('7. check-out by QR token; the same token cannot be used twice; manual search for Rahul', async () => {
  const page = pages['guard']!;
  await page.goto('/guard/check-out');
  const scanner = page.getByLabel('Or use a scanner: scan or paste the code here');
  await scanner.fill(S.qrToken!);
  await scanner.press('Enter');
  await expect(page.getByText('Checked out').first()).toBeVisible();
  await expect(page.getByText(NEW_VISITOR).first()).toBeVisible();
  expect((await S.guardApi!.visit(S.visitId!)).status).toBe('CHECKED_OUT');

  // Reusing the token fails: in the UI and at the API.
  await scanner.fill(S.qrToken!);
  await scanner.press('Enter');
  await expect(page.getByText(/not valid or was already used|already left/)).toBeVisible();
  const again = await S.guardApi!.call('POST', '/visits/checkout', { qrToken: S.qrToken });
  expect([404, 409]).toContain(again.status);

  // Manual search (the fallback when scanning is not possible).
  await page.getByLabel('Name, mobile or badge number').fill(REPEAT.mobile);
  await page.getByRole('button', { name: 'Check out' }).first().click();
  await expect(page.getByText('Checked out').first()).toBeVisible();
  await expect(page.getByText(REPEAT.name).first()).toBeVisible();
  expect((await S.guardApi!.visit(S.rahulVisitId!)).status).toBe('CHECKED_OUT');
});

test('8. admin dashboard, reports and the Excel export', async () => {
  const page = pages['admin']!;
  await page.goto('/admin');
  await expect(page.getByText('Checked in today')).toBeVisible();
  await expect(page.getByText('Inside now').first()).toBeVisible();
  await expect(page.getByText('Visits in the last 7 days')).toBeVisible();

  await page.goto('/admin/reports');
  await expect(page.getByText('Total visits')).toBeVisible();
  await expect(page.getByText('Visits by visitor type')).toBeVisible();
  await expect(page.getByText('Most visited hosts')).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 30_000 }),
    page.getByRole('button', { name: 'Export Excel' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/i);
  const { readFileSync } = await import('node:fs');
  const bytes = readFileSync(await download.path());
  expect(bytes.length).toBeGreaterThan(1000);
  expect(bytes.subarray(0, 2).toString()).toBe('PK'); // a real zip container (xlsx)
});

test('9. audit: visit timeline shows requested, approved, checked in, checked out; integrity OK', async ({
  browser,
}) => {
  const ctx = await newCtx(browser);
  const page = await ctx.newPage();
  await staffLogin(page, DEMO.auditor, DEMO.password);
  await expect(page).toHaveURL(/\/auditor$/);
  await page.goto('/auditor/timeline');
  const search = page.getByLabel('Search name, action or reference');
  // Audit labels carry the badge number, never the visitor's name (no personal data), so the
  // auditor finds the visit by its badge number.
  await search.fill(S.badgeNo!);
  await search.press('Enter');
  const row = page.getByRole('row').filter({ hasText: S.badgeNo! }).first();
  await expect(row).toBeVisible();
  await row.click();
  await page.getByRole('tab', { name: 'Audit timeline' }).click();

  // Oldest first. The wording comes from `actionText` (category.action, lower case).
  const items = page.locator('.ant-timeline-item');
  await expect(items.first()).toBeVisible();
  const text = (await items.allInnerTexts()).join('\n').toLowerCase();
  const order = [
    'approval requested',
    'approval approved',
    'visit checked in',
    'visit checked out',
  ].map((needle) => text.indexOf(needle));
  expect(
    order.every((i) => i >= 0),
    `timeline text:\n${text}`,
  ).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  // No personal data in the timeline: the full mobile number never appears.
  expect(text).not.toContain(NEW_MOBILE);

  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Integrity check' }).click();
  await expect(page.getByText(/OK: no tampering found/)).toBeVisible();
});

test('11a. reject path: red screen with the host remarks on the guard screen', async () => {
  const host = await S.admin!.employee(S.hostCode);
  const name = `E2E Reject ${TAG}`;
  const visit = await S.guardApi!.createVisit({
    type: S.vendor!,
    hostEmployeeId: host.id,
    name,
    mobile: uniqueMobile(),
    customData: { company: 'E2E Traders', idType: 'PAN' },
  });
  S.created.push(visit.id);
  const guard = pages['guard']!;
  await guard.goto(`/guard/visit/${visit.id}`);
  await expect(guard.getByText(`Waiting for ${S.hostName}`)).toBeVisible();

  const hostPage = pages['host']!;
  const ring = hostPage.getByRole('alertdialog', { name: 'Visitor waiting' });
  await expect(ring).toContainText(name, { timeout: 20_000 });
  await ring.getByRole('button', { name: /Reject$/ }).click();
  await hostPage.getByLabel('Remarks (optional)').fill('Not expecting anyone today');
  await hostPage.getByRole('button', { name: 'Reject visitor' }).click();
  await expect(ring).toBeHidden({ timeout: 15_000 });

  const title = guard.getByText('Visit rejected');
  await expect(title).toBeVisible({ timeout: 20_000 });
  await expect(guard.getByText('Host remarks: Not expecting anyone today')).toBeVisible();
  // "Red": the rejected title or one of its ancestors paints a red-dominant colour.
  const red = await title.evaluate((el) => {
    for (let n: Element | null = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      for (const c of [cs.color, cs.backgroundColor]) {
        const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(c);
        if (m && Number(m[1]) > 150 && Number(m[2]) < 90 && Number(m[3]) < 90) return true;
      }
    }
    return false;
  });
  expect(red, 'rejected screen is red').toBe(true);
  expect((await S.guardApi!.visit(visit.id)).status).toBe('REJECTED');
});

test('11b. override path: security overrides a pending visit with a reason', async ({
  browser,
}) => {
  const host = await S.admin!.employee(S.hostCode);
  const name = `E2E Override ${TAG}`;
  const visit = await S.guardApi!.createVisit({
    type: S.vendor!,
    hostEmployeeId: host.id,
    name,
    mobile: uniqueMobile(),
    customData: { company: 'E2E Traders', idType: 'PAN' },
  });
  S.created.push(visit.id);

  const ctx = await newCtx(browser);
  const sec = await ctx.newPage();
  await staffLogin(sec, DEMO.security, DEMO.password);
  await expect(sec).toHaveURL(/\/admin$/);
  await sec.goto(`/guard/visit/${visit.id}`);
  await expect(sec.getByText(`Waiting for ${S.hostName}`)).toBeVisible();
  await sec.getByRole('button', { name: 'Admit without approval' }).click();
  await sec
    .getByLabel('Reason (required)')
    .fill('Host unreachable, visitor expected by management');
  await sec.getByRole('button', { name: 'Admit visitor' }).click();
  await expect(sec.getByLabel('Visitor pass')).toBeVisible({ timeout: 15_000 });
  expect((await S.guardApi!.visit(visit.id)).status).toBe('CHECKED_IN');

  // The override is in the audit trail with its reason.
  const { body } = await S.admin!.call<{ items: { action: string; reason: string | null }[] }>(
    'GET',
    `/audit/entity/Visit/${visit.id}`,
  );
  const overridden = body.items.find((i) => i.action === 'VISIT.OVERRIDDEN');
  expect(overridden?.reason).toContain('Host unreachable');

  await S.guardApi!.checkOut(visit.id);
  expect((await S.guardApi!.visit(visit.id)).status).toBe('CHECKED_OUT');
});

test('10. configurable identifier: CUSTOM ^EMP\\d{4}$, label on the guard screen, repeat card', async () => {
  const admin = pages['admin']!;
  const guard = pages['guard']!;
  // EMP0042 itself already exists as a visitor in the dev DB (earlier manual testing), which would
  // skip the "new visitor" path; a fresh EMPnnnn per run matches the same pattern and stays new.
  const CODE = `EMP${String(randomInt(1000, 10000))}`;
  try {
    await admin.goto('/admin/config');
    await admin.getByRole('tab', { name: 'Visitor identifier' }).click();
    await admin.getByText('Custom code', { exact: true }).click();
    await admin.getByLabel('Label on the guard screen').fill('Employee ID');
    await admin.getByLabel('Allowed format (regular expression)').fill('^EMP\\d{4}$');
    // The built-in tester accepts and rejects as the pattern says.
    await admin.getByLabel('Test a value').fill('emp0042');
    await expect(admin.getByText(/Accepted\. Stored and matched as: EMP0042/)).toBeVisible();
    await admin.getByLabel('Test a value').fill('XYZ12');
    await expect(admin.getByText(/Rejected/)).toBeVisible();
    await admin.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(admin.getByText('Visitor identifier saved.')).toBeVisible();

    // Guard screen shows the new label and the text input (no number pad).
    await guard.goto('/guard/check-in');
    const input = guard.getByLabel('Employee ID');
    await expect(input).toBeVisible();
    await input.fill('BAD1');
    await expect(guard.getByRole('alert').first()).toBeVisible();
    await input.fill(CODE);
    await expect(guard.getByText('New visitor. Tap Next to continue.')).toBeVisible();
    await guard.getByRole('button', { name: /^Next/ }).click();
    await guard.getByRole('button', { name: /Guest/ }).click();
    await takePhoto(guard);
    const name = `E2E Employee ${TAG}`;
    await guard.getByLabel('Full name').fill(name);
    await guard.locator('#visitor-mobile').fill(uniqueMobile());
    await guard.getByRole('button', { name: /^Next/ }).click();
    await pickHost(guard, S.hostName);
    await guard.getByRole('button', { name: /^Next/ }).click();
    await expect(guard.getByText(CODE)).toBeVisible();
    await consentAndSubmit(guard);
    await expect(guard).toHaveURL(/\/guard\/visit\/[0-9a-f-]{36}$/);
    const id = /visit\/([0-9a-f-]{36})$/.exec(guard.url())![1]!;
    S.created.push(id);
    await expect(guard.getByLabel('Visitor pass')).toBeVisible(); // GUEST enters directly

    // Re-entering the same code shows the repeat card.
    await guard.goto('/guard/check-in');
    await guard.getByLabel('Employee ID').fill(CODE);
    const card = guard.getByLabel('Returning visitor');
    await expect(card).toBeVisible();
    await expect(card).toContainText(name);
    await expect(card).toContainText(CODE);
    await S.guardApi!.checkOut(id);
  } finally {
    // Always restore MOBILE, whatever happened above.
    const res = await S.admin!.call('PUT', '/admin/settings/visitor-identifier', MOBILE_IDENTIFIER);
    expect([200, 409]).toContain(res.status);
    const now = await S.admin!.call<{ type: string }>('GET', '/settings/visitor-identifier');
    expect(now.body.type).toBe('MOBILE');
  }
});

test('12. nothing created by this run is still inside', async () => {
  for (const id of S.created) {
    const v = await S.guardApi!.visit(id);
    expect(['CHECKED_OUT', 'REJECTED'], v.visitor.fullName).toContain(v.status);
  }
});
