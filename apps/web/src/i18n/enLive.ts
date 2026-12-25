/**
 * @file i18n/enLive.ts
 * @module web/i18n
 *
 * English labels of the live host/guard/PWA features of Steps 5 to 7 (ADR-036): the approval chain
 * view, the "call the host" prompt, check-out undo, the notification inbox, "Notifications on this
 * device" (push setup), the offline check-out time notes, "Met host" (ADR-050) and the API errors
 * those screens show.
 * Spread into `enScreens`, so it is part of the lazy screens dictionary (never in the guard
 * route's first download; the few labels the guard header itself needs are in `en.ts`). The Hindi
 * counterpart is `hiLive.ts`; `hi.spec.ts` checks keys and placeholders.
 */
export const enLive = {
  // Approval chain view (guard waiting screen, host cards, visit details)
  'chain.title': 'Who has to approve',
  'chain.step': 'Step {n}',
  'chain.or': ' or ',
  'chain.type.HOST': 'Host: {name}',
  'chain.type.HOST_MANAGER': "Host's manager: {name}",
  'chain.policy': 'Rule: {name}',
  'chain.empty': 'No approval was needed for this visit.',
  'chain.mine': 'You can answer',
  'chain.show': 'Who has to approve',
  'chain.hide': 'Hide approval steps',
  'chain.outcome.PENDING': 'Waiting',
  'chain.outcome.APPROVED': 'Approved',
  'chain.outcome.REJECTED': 'Rejected',
  'chain.outcome.TIMED_OUT': 'No answer in time',
  'chain.outcome.SKIPPED': 'Skipped',
  'chain.outcome.CANCELLED': 'Cancelled',
  'chain.due.in': 'Answer due in {time}',
  'chain.due.passed': 'Time limit passed at {time}',
  'chain.noTimer': 'No time limit',
  'chain.decidedBy': '{name} at {time}',
  'chain.timedOut.hint': 'Nobody answered, so the request moved on.',
  'approval.SKIPPED': 'Skipped',
  'approval.TIMED_OUT': 'No answer in time',
  'approval.CANCELLED': 'Cancelled',

  // Host decisions in a multi-step chain
  'approval.sentToNext': 'Approved. It has gone to the next approver.',
  'approval.sentToNext.short': 'With the next approver',
  'host.approvals.linkedGone':
    'That request is no longer waiting for you. Someone else answered it, or it timed out.',

  // Guard waiting screen
  'pending.guardMayAdmit': 'Nobody answered in time',
  'pending.guardMayAdmit.hint':
    'You may admit this visitor on your own. Give a reason: it is recorded with your name.',
  'pending.waitingFor.elapsed': 'Waiting for an answer. This screen updates by itself.',
  'callHost.prompt': '{host} has not answered for {visitor}. Please call the host.',
  'callHost.prompt.generic': 'A visitor is still waiting for approval. Please call the host.',
  'callHost.call': 'Call host',
  'callHost.open': 'Open',
  'callHost.dismiss': 'Dismiss',

  // Check-out undo
  'undo.button.timer': 'Undo check-out ({time} left)',
  'undo.title': 'Undo this check-out',
  'undo.text':
    'Use this only if {name} was checked out by mistake. The visitor is inside again, the badge works again and your reason is recorded.',
  'undo.reason': 'Reason (5 to 300 characters)',
  'undo.confirm': 'Undo check-out',
  'undo.tooShort': 'Write at least 5 characters.',
  'undo.done': 'Check-out undone. {name} is inside again and the badge works.',

  // Offline check-out: which time was recorded (the rest of the offline texts is in enScreens)
  'offline.result.serverTime.title': 'Some check-outs were recorded at the time they were sent',
  'offline.result.serverTime.tooOld':
    '{count} saved check-out(s) were older than {hours} hours, so the time they were sent was recorded.',
  'offline.result.serverTime.beforeCheckIn':
    '{count} saved check-out(s) had a time before the visitor checked in (check the tablet clock), so the time they were sent was recorded.',
  'offline.result.serverTime.future':
    '{count} saved check-out(s) had a time ahead of the server clock (check the tablet clock), so the time they were sent was recorded.',

  // Notification inbox (the bell itself is in en.ts)
  'notify.title': 'Notifications',
  'notify.markAll': 'Mark all read',
  'notify.empty': 'No notifications yet.',
  'notify.empty.hint': 'Requests and updates for you will show up here.',
  'notify.loadMore': 'Show older notifications',
  'notify.unread': 'Unread',
  'notify.event.VISITOR_ARRIVED': 'Visitor arrived',
  'notify.event.APPROVAL_REQUESTED': 'Visitor waiting for approval',
  'notify.event.APPROVAL_DECIDED': 'Visitor request decided',
  'notify.event.VISITOR_CHECKED_OUT': 'Visitor left',
  'notify.event.OVERSTAY': 'Visitor staying too long',
  'notify.event.WATCHLIST_HIT': 'Watchlist alert',
  'notify.event.APPROVAL_TIMEOUT': 'No answer in time',
  'notify.event.DAILY_SUMMARY': 'Daily summary',
  'notify.event.other': 'New notification',

  // Notifications on this device (push setup)
  'push.title': 'Notifications on this device',
  'push.intro':
    'Get an alert on this device when a visitor needs you, even when the app is closed.',
  'push.status.on': 'Notifications are on for this device.',
  'push.status.off': 'Notifications are off for this device.',
  'push.lastOk': 'Last alert delivered {time}',
  'push.failing':
    'The last alerts could not be delivered to this device. Turn notifications off and on again.',
  'push.turnOn': 'Turn on notifications',
  'push.turnOff': 'Turn off',
  'push.test': 'Send a test alert',
  'push.test.sent': 'Test alert sent. It should arrive in a few seconds.',
  'push.test.inboxOnly':
    'The test is in your inbox, but no device of yours is set up for alerts yet.',
  'push.on.done': 'Notifications are on. Send a test alert to check.',
  'push.off.done': 'Notifications are off for this device.',
  'push.otherDevices': 'Other devices set up: {count}',
  'push.serverOff':
    'Alerts to phones are switched off on this server. Ask your administrator to set them up. You still see everything in the app and under the bell.',
  'push.unsupported':
    'This browser cannot show alerts when the app is closed. Use the bell inside the app, or open Vedra Visit in Chrome, Edge or Firefox.',
  'push.ios':
    'On iPhone, alerts only work after you add Vedra Visit to your Home Screen. Install it, open it from the Home Screen, then turn on notifications here.',
  'push.batterySaver':
    'Android tip: on some phones (Xiaomi, Oppo, Vivo, Realme) battery saver stops alerts when the app is closed. In the phone settings, set battery use for Chrome to "No restrictions" (or "Unrestricted") and allow it to start automatically, so visitor requests ring like a call.',
  'push.denied':
    'Notifications are blocked for this site. Allow them in your browser or phone settings, then come back and tap Turn on.',
  'push.err.PERMISSION_DENIED':
    'Notifications are blocked. Allow them in your browser or phone settings, then try again.',
  'push.err.PERMISSION_DISMISSED': 'You did not allow notifications. Tap Turn on to try again.',
  'push.err.NO_SERVICE_WORKER':
    'Alerts need the installed app version of Vedra Visit. This build cannot receive them.',
  'push.err.SUBSCRIBE_FAILED':
    'This browser could not set up alerts. Try again, or use another browser.',
  'push.err.BAD_SUBSCRIPTION':
    'This browser gave an incomplete answer. Try again, or use another browser.',

  // "Met host" (ADR-050): host button, guard status and check-out warning
  'met.mark': 'Mark as met',
  'met.markedAt': 'Met at {time}',
  'met.tag': 'Met host · {time}',
  'met.notYet': 'Not met yet',
  'met.label': 'Met host',
  'met.warning': 'Host has not confirmed the meeting',
  'met.warning.checkout': 'Host had not confirmed the meeting.',
  'met.done': 'Marked as met. The gate can see it.',

  // API errors of these screens
  'error.UNDO_WINDOW_PASSED':
    'It is too late to undo this check-out. Check the visitor in again instead.',
  'error.PUSH_ENDPOINT_NOT_ALLOWED':
    'This browser uses a push service the server does not accept. Try Chrome, Edge, Firefox or Safari.',
  'error.PUSH_NOT_CONFIGURED':
    'Alerts are not set up on this server, so no alert could be sent to phones.',
  'error.PUSH_SUBSCRIPTION_NOT_FOUND': 'This device was not set up for alerts.',
  'error.NOTIFICATION_NOT_FOUND': 'That notification no longer exists.',
  'error.APPROVAL_NOT_YOURS':
    'This request is not waiting for you any more. Someone else may have answered it.',
  'error.NOT_YOUR_VISIT': 'Only the host this visitor came to see can confirm the meeting.',
  'error.HOST_MEET_DISABLED': 'Confirming meetings is switched off for this site.',
  'error.BADGE_SHARE_DISABLED': 'Sharing the visitor pass is switched off for this site.',
} as const;
