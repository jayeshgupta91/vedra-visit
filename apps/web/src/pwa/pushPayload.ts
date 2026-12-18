/**
 * @file pwa/pushPayload.ts
 * @module web/pwa
 *
 * Pure logic of the service worker's push handling (ADR-036), kept out of `sw.ts` so it is unit
 * tested and so the worker does not import Zod. It validates the decrypted push message the way
 * `PushPayloadSchema` (packages/shared/src/contracts/notifications.ts) defines it, builds the
 * notification to show, and works out where a click should open the app.
 *
 * Privacy (CLAUDE.md rule 5): the payload holds ids, an event code and template text without
 * names or numbers. The worker shows that text when present; otherwise (or when the payload is
 * malformed) it falls back to the small generic table below, which has no personal data either.
 * No token is ever kept or used here: Approve/Reject buttons only OPEN the app on the decision
 * page, where the signed-in session (page memory + httpOnly cookie) makes the call after a tap.
 */

/** A push message that passed validation. */
export interface ParsedPush {
  id: string;
  event: string;
  title: string;
  body: string;
  tag: string;
  /** App path to open on a plain click. */
  url: string;
  visitId: string | null;
  approvalId: string | null;
  actions: ('APPROVE' | 'REJECT')[];
  /** Unread count for the app badge, or null when the server did not know it. */
  badgeCount: number | null;
}

/** One notification button. */
export interface PushAction {
  action: 'approve' | 'reject';
  title: string;
}

/** What `showNotification` is called with. */
export interface NotificationPlan {
  title: string;
  options: {
    body: string;
    tag: string;
    renotify: boolean;
    /** Stays on screen until acted on (a ring-like request, not a passing notice). */
    requireInteraction: boolean;
    /** Vibration pattern in ms (long-short pulses for a call-like request, none otherwise). */
    vibrate: number[];
    /** False: the device's normal notification sound/vibration must play. */
    silent: boolean;
    icon: string;
    badge: string;
    lang: string;
    actions: PushAction[];
    data: { url: string; visitId: string | null; id: string | null };
  };
}

/**
 * Events (and their live-stream names) that must behave like an incoming call: the notification
 * stays until acted on, re-alerts on every repeat and vibrates in a long pattern. It is the closest
 * a PWA gets to a phone call (a web page cannot draw over the lock screen).
 */
const CALL_LIKE_EVENTS = new Set([
  'APPROVAL_REQUESTED',
  'APPROVAL_ESCALATED',
  'APPROVAL_CALL_HOST',
  'approval.requested',
  'approval.escalated',
  'approval.callHost',
]);

/** Vibration pattern of a call-like notification: three long pulses with short gaps. */
export const CALL_VIBRATION = [500, 250, 500, 250, 500, 250, 500];

/** Tag prefix shared by the notification of one visit's approval (see {@link approvalTag}). */
export const APPROVAL_TAG_PREFIX = 'approval:';

/** The notification tag of a visit's approval: one live "call" per visit, replaced on repeat. */
export function approvalTag(visitId: string): string {
  return `${APPROVAL_TAG_PREFIX}${visitId}`;
}

/** The host route that shows the ring screen for one visit's open request. */
function approvalsLink(visitId: string): string {
  return `/host/approvals?visit=${visitId}`;
}

/** True when the validated message is a call-like approval request. */
export function isCallLike(parsed: ParsedPush | null): boolean {
  return !!parsed && !!parsed.visitId && CALL_LIKE_EVENTS.has(parsed.event);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Accepts only an absolute path inside this app (the worker opens it on its own origin).
 *
 * @param url - A path from the payload (untrusted).
 * @param fallback - Used when it is not a safe app path.
 */
export function safePath(url: unknown, fallback = '/'): string {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//') || url.includes('\\'))
    return fallback;
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f]/.test(url) ? fallback : url;
}

/**
 * Validates a decrypted push message (mirror of `PushPayloadSchema`, strict on shape and sizes).
 *
 * @param raw - `event.data.json()`.
 * @returns The parsed message, or null when it is not a valid v1 payload.
 */
export function parsePushPayload(raw: unknown): ParsedPush | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const str = (v: unknown, max: number): string | null =>
    typeof v === 'string' && v.length <= max ? v : null;
  const id = str(p['id'], 64);
  const event = str(p['event'], 64);
  const title = str(p['title'], 120);
  const body = str(p['body'], 500);
  const tag = str(p['tag'], 100);
  const url = str(p['url'], 300);
  if (
    p['v'] !== 1 ||
    !id ||
    !UUID.test(id) ||
    !event ||
    title === null ||
    body === null ||
    !tag ||
    !url
  )
    return null;
  const visitId = p['visitId'] === null ? null : str(p['visitId'], 64);
  const approvalId = p['approvalId'] === null ? null : str(p['approvalId'], 64);
  if ((visitId !== null && !UUID.test(visitId)) || (approvalId !== null && !UUID.test(approvalId)))
    return null;
  if (p['visitId'] === undefined || p['approvalId'] === undefined) return null;
  const actions = Array.isArray(p['actions'])
    ? (p['actions'] as unknown[]).filter(
        (a): a is 'APPROVE' | 'REJECT' => a === 'APPROVE' || a === 'REJECT',
      )
    : [];
  const badge = p['badgeCount'];
  return {
    id,
    event,
    title,
    body,
    tag,
    url: safePath(url),
    visitId,
    approvalId,
    actions,
    badgeCount: typeof badge === 'number' && Number.isInteger(badge) && badge >= 0 ? badge : null,
  };
}

/** Generic, personal-data-free texts per event and language (the worker has no label system). */
const GENERIC: Record<string, Record<'en' | 'hi', { title: string; body: string }>> = {
  VISITOR_ARRIVED: {
    en: { title: 'Visitor arrived', body: 'A visitor has arrived. Open the app to see who.' },
    hi: { title: 'विज़िटर आया', body: 'एक विज़िटर आया है। देखने के लिए ऐप खोलें।' },
  },
  APPROVAL_REQUESTED: {
    en: { title: 'Visitor waiting', body: 'A visitor is waiting for your approval.' },
    hi: { title: 'विज़िटर इंतज़ार में', body: 'एक विज़िटर आपकी मंज़ूरी का इंतज़ार कर रहा है।' },
  },
  APPROVAL_DECIDED: {
    en: { title: 'Decision recorded', body: 'A visitor request was decided.' },
    hi: { title: 'फ़ैसला दर्ज', body: 'एक विज़िटर अनुरोध पर फ़ैसला हो गया।' },
  },
  VISITOR_CHECKED_OUT: {
    en: { title: 'Visitor left', body: 'A visitor has checked out.' },
    hi: { title: 'विज़िटर चला गया', body: 'एक विज़िटर ने चेक-आउट कर लिया।' },
  },
  OVERSTAY: {
    en: { title: 'Visitor overstaying', body: 'A visitor has stayed beyond the expected time.' },
    hi: { title: 'विज़िटर तय समय से ज़्यादा रुका', body: 'एक विज़िटर अपेक्षित समय से ज़्यादा रुका है।' },
  },
  WATCHLIST_HIT: {
    en: { title: 'Watchlist alert', body: 'A visitor matched the watchlist. Open the app.' },
    hi: { title: 'वॉचलिस्ट अलर्ट', body: 'एक विज़िटर वॉचलिस्ट से मिला है। ऐप खोलें।' },
  },
  APPROVAL_TIMEOUT: {
    en: { title: 'No answer in time', body: 'A visitor request was not answered in time.' },
    hi: { title: 'समय पर जवाब नहीं', body: 'एक विज़िटर अनुरोध का समय पर जवाब नहीं मिला।' },
  },
  DAILY_SUMMARY: {
    en: { title: 'Daily summary', body: 'Your daily visitor summary is ready.' },
    hi: { title: 'दैनिक सार', body: 'आपका दैनिक विज़िटर सार तैयार है।' },
  },
};
const OTHER = {
  en: { title: 'Vedra Visit', body: 'You have a new notification.' },
  hi: { title: 'Vedra Visit', body: 'आपके लिए एक नई सूचना है।' },
};
const ACTION_TITLES = {
  en: { approve: 'Approve', reject: 'Reject' },
  hi: { approve: 'मंज़ूर करें', reject: 'अस्वीकार करें' },
} as const;

/** Language of the worker's own texts: Hindi when the browser language is Hindi, else English. */
export function workerLanguage(browserLanguage: string | undefined): 'en' | 'hi' {
  return (browserLanguage ?? '').toLowerCase().startsWith('hi') ? 'hi' : 'en';
}

/**
 * Builds the notification to show.
 *
 * @param parsed - A validated message, or null for a malformed one (a generic notice is still
 *   shown: a push that shows nothing can get the subscription revoked by the browser).
 * @param language - `workerLanguage(navigator.language)`.
 */
export function buildNotification(
  parsed: ParsedPush | null,
  language: 'en' | 'hi',
): NotificationPlan {
  const generic = (parsed && GENERIC[parsed.event]?.[language]) || OTHER[language];
  const titles = ACTION_TITLES[language];
  const call = isCallLike(parsed);
  return {
    title: parsed?.title.trim() ? parsed.title : generic.title,
    options: {
      body: parsed?.body.trim() ? parsed.body : generic.body,
      // The same tag replaces an older notice of the same approval; renotify keeps it audible.
      // A call-like request always uses `approval:<visitId>` so the page can close exactly this one
      // when the host decides elsewhere.
      tag: call && parsed?.visitId ? approvalTag(parsed.visitId) : (parsed?.tag ?? 'eg-generic'),
      renotify: true,
      requireInteraction: call,
      vibrate: call ? CALL_VIBRATION : [],
      silent: false,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      lang: language === 'hi' ? 'hi-IN' : 'en-IN',
      // Buttons only for requests that can still be decided from the app.
      actions: (parsed?.actions ?? []).map((a) =>
        a === 'APPROVE'
          ? { action: 'approve' as const, title: titles.approve }
          : { action: 'reject' as const, title: titles.reject },
      ),
      data: {
        url: call && parsed?.visitId ? approvalsLink(parsed.visitId) : (parsed?.url ?? '/'),
        visitId: parsed?.visitId ?? null,
        id: parsed?.id ?? null,
      },
    },
  };
}

/**
 * Where a click on the notification (or one of its buttons) opens the app. A button needs a visit
 * to point at: Approve opens the host's approvals list on that visit, Reject opens it on the reject
 * form. Nothing is decided by the click itself.
 *
 * @param data - The notification's `data` (its url for a call-like request is the host approvals
 *   route with `?visit=`, which opens the ring screen).
 * @param action - `event.action` ('' for the notification body).
 */
export function clickTarget(
  data: { url?: unknown; visitId?: unknown } | null | undefined,
  action: string,
): string {
  const base = safePath(data?.url);
  const visitId =
    typeof data?.visitId === 'string' && UUID.test(data.visitId) ? data.visitId : null;
  if (visitId && (action === 'approve' || action === 'reject')) {
    // The full-screen ring screen (ApprovalRinger) shows for the open request on this route, so the
    // host sees who is waiting before choosing. Nothing is decided from the notification, so the
    // button does not pre-select an answer either.
    return approvalsLink(visitId);
  }
  return base;
}
