/**
 * @file i18n/en.ts
 * @module web/i18n
 *
 * The default English label dictionary. Every user-visible string in the app lives here and is
 * read through `useLabel('key')` (CONVENTIONS §7), so that:
 *   - admins can override any label per tenant (Config Studio "Labels & languages", step 6), and
 *   - other languages only need a translated copy of the same keys (see hi.ts).
 *
 * Keys are `area.name`. `{name}` placeholders are filled by `useLabel(key, { name })`.
 * TODO(step-2): merge tenant label overrides from the config snapshot over this dictionary.
 */
export const en = {
  // Brand and common
  'app.name': 'Vedra Visit',
  'app.tagline': 'Smart visits. Seamless check-ins.',
  'app.by': 'by {company}',
  'common.loading': 'Loading…',
  'common.retry': 'Try again',
  'common.back': 'Back',
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'common.logout': 'Log out',
  'common.comingSoon': 'Coming soon',
  'common.comingInStep': 'This screen is built in step {step} of the project.',
  'common.skipToContent': 'Skip to content',
  'common.notFound.title': 'Page not found',
  'common.notFound.text': 'The page you are looking for does not exist.',
  'common.goHome': 'Go to my home screen',
  'common.forbidden.title': 'You do not have access',
  'common.forbidden.text':
    'Your role cannot open this screen. Ask your administrator if you need it.',
  'common.error.title': 'Something went wrong',
  'common.error.text': 'Please try again. If it keeps happening, tell your administrator.',

  // Errors (mapped from API error codes, never the server message)
  'error.INVALID_CREDENTIALS': 'These details do not match. Check them and try again.',
  'error.INVALID_CREDENTIALS.login':
    'The email or password is not correct. Check them and try again.',
  'error.INVALID_CREDENTIALS.pin':
    'The employee code or PIN is not correct. Check them and try again.',
  'error.ACCOUNT_LOCKED':
    'This account is locked for a while because of too many wrong attempts. Please wait a few minutes, or ask your administrator to unlock it.',
  'error.ACCOUNT_AMBIGUOUS':
    'This email is used in more than one organisation. Enter your organisation code below and log in again.',
  'error.RATE_LIMITED': 'Too many attempts. Please wait a minute and try again.',
  'error.VALIDATION_FAILED': 'Please check the details you entered.',
  'error.UNAUTHENTICATED': 'Your session has ended. Please log in again.',
  'error.FORBIDDEN': 'You are not allowed to do this.',
  'error.NETWORK_ERROR': 'Cannot reach the server. Check your internet connection and try again.',
  'error.SERVICE_UNAVAILABLE':
    'The service is temporarily unavailable. Please try again in a moment.',
  'error.UNKNOWN': 'Something went wrong. Please try again.',

  // Login
  'login.title': 'Welcome',
  'login.subtitle': 'Log in to continue',
  'login.feature.fast': 'Check visitors in at the gate in under a minute',
  'login.feature.approve': 'Hosts approve visits from their phone',
  'login.feature.audit': 'Every action recorded in a tamper-evident log',
  'login.productOf': 'A product of',
  'login.tab.staff': 'Staff login',
  'login.tab.pin': 'Employee PIN',
  'login.email': 'Email',
  'login.email.placeholder': 'name@company.com',
  'login.password': 'Password',
  'login.submit': 'Log in',
  'login.tenant': 'Organisation code',
  'login.tenant.help': 'Given by your administrator. This device will remember it.',
  'login.employeeCode': 'Employee code',
  'login.employeeCode.placeholder': 'For example E001',
  'login.pin': 'PIN',
  'login.pin.enter': 'Enter your PIN',
  'login.pin.digits': '{count} digits entered',
  'login.pin.delete': 'Delete last digit',
  'login.pin.clear': 'Clear',
  'login.pin.key': 'Digit {digit}',
  'login.pin.submit': 'Log in',
  'login.changeOrganisation': 'Change organisation',
  'login.validation.email': 'Enter your email address, for example name@company.com',
  'login.validation.password': 'Enter your password',
  'login.validation.tenant': 'Enter the organisation code',
  'login.validation.code': 'Enter your employee code',

  // Roles / navigation
  'role.guard': 'Gate',
  'role.host': 'Host',
  'role.admin': 'Administration',
  'role.auditor': 'Audit',
  'nav.guard.checkIn': 'Check-in',
  'nav.guard.checkOut': 'Check-out',
  'nav.guard.inside': 'Inside now',
  'nav.guard.log': "Today's log",
  'nav.guard.home': 'Gate home',
  'nav.guard.admin': 'Admin area',
  'nav.host.visitors': 'My visitors',
  'nav.host.approvals': 'Approvals',
  'nav.host.settings': 'Settings',
  'nav.admin.dashboard': 'Dashboard',
  'nav.admin.config': 'Config Studio',
  'nav.admin.users': 'Users & hosts',
  'nav.admin.sites': 'Sites & Gates',
  'nav.admin.reports': 'Reports',
  'nav.admin.audit': 'Audit',
  'nav.admin.watchlist': 'Watchlist',
  'nav.admin.group.gate': 'Gate',
  'nav.auditor.log': 'Audit log',
  'nav.auditor.timeline': 'Visit timeline',
  'nav.main': 'Main navigation',

  // Guard
  'guard.home.title': 'What would you like to do?',
  'guard.checkIn.desc': 'Register an arriving visitor',
  'guard.checkOut.desc': 'Scan a badge to sign a visitor out',
  'guard.inside.desc': 'Who is in the building right now',
  'guard.log.desc': 'Everyone who came today',
  'guard.checkIn.title': 'Check-in',
  'guard.checkOut.title': 'Check-out',
  'guard.inside.title': 'Inside now',
  'guard.log.title': "Today's log",

  // Host
  'host.visitors.title': 'My visitors',
  'host.approvals.title': 'Approvals',
  'host.settings.title': 'Settings',
  'host.settings.account': 'Signed in as {name}',
  'host.settings.notifications': 'Approval notifications',
  'host.settings.notifications.help':
    'Set up push notifications so you can approve visitors from your phone.',
  'host.settings.notifications.todo': 'Notification setup arrives in step 5.',

  // Admin
  'admin.dashboard.title': 'Dashboard',
  'admin.config.title': 'Config Studio',
  'admin.users.title': 'Users & hosts',
  'admin.sites.title': 'Sites & Gates',
  'admin.reports.title': 'Reports',
  'admin.audit.title': 'Audit',
  'admin.palette.title': 'Go to…',
  'admin.palette.placeholder': 'Type to find a screen',
  'admin.palette.empty': 'Nothing matches that',
  'admin.palette.hint': 'Press Ctrl+K to open this at any time',
  'admin.palette.open': 'Quick search (Ctrl+K)',
  'admin.nav.menu': 'Menu',

  // Auditor
  'auditor.log.title': 'Audit log',
  'auditor.timeline.title': 'Visit timeline',

  // Preferences
  'prefs.theme': 'Display',
  'prefs.theme.light': 'Light',
  'prefs.theme.dark': 'Dark (night shift)',
  'prefs.theme.contrast': 'High contrast (sunlight)',
  'prefs.language': 'Language',
  'prefs.language.en': 'English',
  'prefs.language.hi': 'हिन्दी',
  'prefs.open': 'Display and language',

  // PWA
  'pwa.install': 'Install app',
  'pwa.install.done': 'App installed',
  'pwa.ios.title': 'Add Vedra Visit to your Home Screen',
  'pwa.ios.step1': 'Tap the Share button at the bottom of Safari.',
  'pwa.ios.step2': 'Scroll down and tap "Add to Home Screen".',
  'pwa.ios.step3': 'Tap "Add". Open Vedra Visit from your Home Screen.',
  'pwa.ios.note': 'On iPhone, notifications only work after you add the app to the Home Screen.',
  'pwa.update.text': 'A new version is available.',
  'pwa.update.reload': 'Reload',
  'pwa.update.later': 'Later',
  'pwa.update.busy': 'Finish what you are doing first, then reload.',
  'pwa.offline': 'You are offline. Some things may not work until the connection is back.',
  'guard.gate': 'Gate',
  'guard.gate.closed': 'The gate you were at is closed. You are now at {name}.',
} as const;

import type { enScreens } from './enScreens';

/** A label key that exists in the default dictionaries (core + lazy screen labels). */
export type LabelKey = keyof typeof en | keyof typeof enScreens;

/** A label dictionary: the English one is complete, other languages may be partial. */
export type LabelDictionary = Readonly<Partial<Record<LabelKey, string>>>;
