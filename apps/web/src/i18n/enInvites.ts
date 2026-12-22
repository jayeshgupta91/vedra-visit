/**
 * @file i18n/enInvites.ts
 * @module web/i18n
 *
 * English labels of the pre-registration (invites) screens of Phase 2 Step 8 (ADR-038, ADR-039):
 * the host's "Invite visitors" form and "My invites", the admin "Invites" page, the guard's
 * "Expected today" list and its check-in messages, and the API errors those screens show.
 * Spread into `enScreens`, so it belongs to the lazy screens dictionary and never to the guard
 * route's first download (the guard home tile that uses these keys is itself a lazy chunk).
 * The Hindi counterpart is `hiInvites.ts`; `hi.spec.ts` checks keys and placeholders.
 */
export const enInvites = {
  // Navigation and the guard home tile
  'inv.nav.invites': 'Invites',
  'inv.nav.guardExpected': 'Expected today',
  'inv.tile.desc': 'People invited by hosts: check them in quickly',
  'inv.tile.count': '{n} waiting',
  'inv.tile.none': 'Nobody is waiting',

  // Guard: expected list
  'inv.guard.title': 'Expected visitors',
  'inv.guard.search': 'Search name, mobile, company or host',
  'inv.guard.date': 'Date',
  'inv.guard.today': 'Today',
  'inv.guard.prevDay': 'Previous day',
  'inv.guard.nextDay': 'Next day',
  'inv.guard.filter': 'Show',
  'inv.guard.filter.waiting': 'Waiting ({n})',
  'inv.guard.filter.arrived': 'Arrived ({n})',
  'inv.guard.filter.all': 'All ({n})',
  'inv.guard.site': 'Site',
  'inv.guard.empty': 'Nobody is expected on this day.',
  'inv.guard.empty.hint': 'Visitors who are not on the list can still be checked in as walk-ins.',
  'inv.guard.empty.search': 'Nobody on the list matches your search.',
  'inv.guard.empty.filter': 'Nobody here in this view. Try "All".',
  'inv.guard.walkin': 'Check in a walk-in',
  'inv.guard.checkin': 'Check in',
  'inv.guard.opensAt': 'Check-in opens at {time}',
  'inv.guard.closedAt': 'The invite closed at {time}',
  'inv.guard.walkinInstead': 'Check in as a walk-in instead',
  // The number typed at check-in has an invite today (ADR-056)
  'inv.match.title': 'Pre-invited by {host}',
  'inv.match.use': 'Use invite',
  'inv.match.walkinBelow':
    'The invite cannot be used now. You can check them in as a walk-in below.',
  'inv.guard.note': 'Note from the host',
  'inv.guard.host': 'Host: {name}',
  'inv.guard.expectedAt': 'Expected {window}',
  'inv.guard.noApproval': 'No approval needed: pre-invited',
  'inv.guard.needsApproval': 'The host will be asked to approve',
  'inv.guard.badge': 'Badge {badge}',
  'inv.guard.openVisit': 'Open visit',
  'inv.guard.link': 'Expecting someone? See the expected list',
  'inv.guard.live': 'This list updates by itself.',

  // Guard: check-in of an invited person
  'inv.arrive.loading': 'Loading the invite…',
  'inv.arrive.gone': 'This person is no longer on the expected list. Check the list and try again.',
  'inv.arrive.cannot': 'This invite cannot be used right now.',
  'inv.arrive.backToList': 'Back to the expected list',
  'inv.arrive.prefilled': 'Pre-invited: the details are filled in. Take the photo and confirm.',
  'inv.arrive.hostFixed': 'The host is fixed by the invite: {name}',
  'inv.arrive.blocked': 'This visitor cannot be admitted. Call your security supervisor.',

  // Guard: check-in refusals (409) with the invite's own details
  'inv.err.mismatch.hostEmployeeId':
    'This invite is for a different host. Go back and keep the invited host.',
  'inv.err.mismatch.visitorTypeId':
    'This invite is for a different visitor type. Go back and keep the invited type.',
  'inv.err.mismatch.default': 'These details do not match the invite. Go back and check them.',
  'inv.err.notArrivable.TOO_EARLY':
    'Too early. This invite can be used from {time}. You can still check the visitor in as a walk-in.',
  'inv.err.notArrivable.MISSED':
    'The invite time has passed (it closed at {time}). You can still check the visitor in as a walk-in.',
  'inv.err.notArrivable.default':
    'This invite cannot be used right now. You can still check the visitor in as a walk-in.',

  // Arrival window and state tags
  'inv.arrival.TOO_EARLY': 'Too early',
  'inv.arrival.EARLY': 'Early',
  'inv.arrival.ON_TIME': 'On time',
  'inv.arrival.LATE': 'Late',
  'inv.arrival.MISSED': 'Missed',
  'inv.state.INVITED': 'Invited',
  'inv.state.ARRIVED': 'Arrived',
  'inv.state.CANCELLED': 'Removed',
  'inv.state.NO_SHOW': 'Did not come',
  'inv.status.ACTIVE': 'Upcoming',
  'inv.status.COMPLETED': 'Completed',
  'inv.status.EXPIRED': 'Expired',
  'inv.status.CANCELLED': 'Cancelled',

  // Invite form (host and admin)
  'inv.new.title': 'Invite visitors',
  'inv.new.subtitle': 'Tell the gate who is coming. The guard sees their details and lets them in.',
  'inv.new.onBehalf': 'Invite on behalf of a host',
  'inv.form.when': 'When are they coming?',
  'inv.form.date': 'Date',
  'inv.form.today': 'Today',
  'inv.form.tomorrow': 'Tomorrow',
  'inv.form.from': 'From',
  'inv.form.to': 'Until',
  'inv.form.anyTime': 'Any time that day (no fixed time)',
  'inv.anyTime': 'Any time',
  'inv.form.where': 'Where',
  'inv.form.site': 'Site',
  'inv.form.gate': 'Gate (optional)',
  'inv.form.gate.any': 'Any gate',
  'inv.form.host': 'Host',
  'inv.form.host.search': 'Search the host by name or code',
  'inv.form.host.none': 'No host found.',
  'inv.form.type': 'Visitor type',
  'inv.form.purpose': 'Why are they coming?',
  'inv.form.note': 'Note for the guard (optional)',
  'inv.form.note.placeholder': 'For example: meeting room 3, bring the laptop pass',
  'inv.form.people': 'Who is coming?',
  'inv.form.person': 'Person {n}',
  'inv.form.name': 'Full name',
  'inv.form.mobile': 'Mobile number',
  'inv.form.company': 'Company (optional)',
  'inv.form.email': 'Email (optional)',
  'inv.form.add': 'Add another person',
  'inv.form.remove': 'Remove person {n}',
  'inv.form.maxPeople': 'You can invite up to {max} people at a time.',
  'inv.form.review': 'Review invite',
  'inv.form.edit': 'Change something',
  'inv.form.save': 'Save invite',
  'inv.form.summary': 'Check before saving',
  'inv.form.summary.people': '{count} people',
  'inv.form.summary.person': '1 person',
  'inv.form.summary.noApproval': 'They do not need your approval at the gate.',
  'inv.form.summary.approval': 'You will still be asked to approve each arrival.',
  'inv.form.summary.noGuardMsg':
    'Nothing is sent to the visitors. The guard sees this on the expected list.',
  'inv.form.done.title': 'Invite saved',
  'inv.form.done.text': '{count} people are on the guard’s expected list for {window}.',
  'inv.form.done.textOne': '1 person is on the guard’s expected list for {window}.',
  'inv.form.done.more': 'Invite more people',
  'inv.form.done.mine': 'See my invites',
  'inv.form.disabled': 'Invites are switched off for your site.',
  'inv.form.noTypes': 'No visitor types are available. Ask your administrator.',
  'inv.form.fixErrors': 'Please fix the highlighted fields.',

  // Validation (plain language; the shared schema decides what is valid)
  'inv.v.name': 'Enter the full name (at least 2 letters)',
  'inv.v.mobile': 'Enter a 10-digit mobile number',
  'inv.v.email': 'This email address is not valid',
  'inv.v.dup': 'This mobile number is already on the invite',
  'inv.v.purpose': 'Say why they are coming',
  'inv.v.type': 'Choose a visitor type',
  'inv.v.host': 'Choose the host',
  'inv.v.date': 'Choose a date',
  'inv.v.past': 'This time has already passed',
  'inv.v.end': 'The end time must be after the start time',
  'inv.v.ahead': 'You can invite up to {days} days ahead',

  // My invites (host)
  'inv.mine.title': 'My invites',
  'inv.mine.new': 'Invite visitors',
  'inv.mine.upcoming': 'Upcoming',
  'inv.mine.past': 'Earlier',
  'inv.mine.empty': 'No upcoming invites',
  'inv.mine.empty.hint': 'Tell the guard who is coming and they are let in faster.',
  'inv.mine.emptyPast': 'No earlier invites in the last 30 days.',

  // Share a day's invite list as PDF (ADR-055)
  'inv.share.open': 'Share day list',
  'inv.share.title': 'Share invite list',
  'inv.share.hint':
    'One PDF of who is coming on the day you choose: time, name, mobile and company of everyone you invited. Share it on WhatsApp or save it.',
  'inv.share.date': 'Day',
  'inv.share.create': 'Create PDF',
  'inv.share.ready': '{name} is ready.',
  'inv.share.share': 'Share (WhatsApp, …)',
  'inv.share.download': 'Download',
  'inv.share.another': 'Choose another day',
  'inv.share.saved': 'PDF saved to your downloads.',
  'inv.share.privacy': 'It contains personal data. Share it only with people who need it.',

  // Invite card / detail (host and admin)
  'inv.count.person': '1 person',
  'inv.count.people': '{n} people',
  'inv.count.arrived': '{n} arrived',
  'inv.count.waiting': '{n} waiting',
  'inv.count.noShow': '{n} did not come',
  'inv.count.removed': '{n} removed',
  'inv.card.host': 'Host: {name}',
  'inv.card.site': '{site}',
  'inv.card.gate': 'Gate: {gate}',
  'inv.card.note': 'Note: {note}',
  'inv.card.createdBy': 'Created by {name}',
  'inv.card.cancelledWhy': 'Cancelled: {reason}',
  'inv.card.edit': 'Change time or note',
  'inv.card.cancel': 'Cancel invite',
  'inv.card.removePerson': 'Remove',
  'inv.card.people': 'People',
  'inv.card.badge': 'Badge {badge}',

  // Edit
  'inv.edit.title': 'Change invite',
  'inv.edit.save': 'Save changes',
  'inv.edit.saved': 'Invite updated.',
  'inv.edit.hint': 'People who have not arrived move to the new time.',

  // Cancel
  'inv.cancel.title': 'Cancel this invite?',
  'inv.cancel.text':
    'The {n} people who have not arrived are taken off the guard’s list. People already inside stay.',
  'inv.cancel.reason': 'Reason (optional)',
  'inv.cancel.confirm': 'Cancel invite',
  'inv.cancel.keep': 'Keep it',
  'inv.cancel.done': 'Invite cancelled.',
  'inv.cancelPerson.title': 'Remove {name} from this invite?',
  'inv.cancelPerson.text': 'The guard will no longer expect this person.',
  'inv.cancelPerson.confirm': 'Remove person',
  'inv.cancelPerson.done': 'Person removed.',

  // Admin page
  'inv.admin.title': 'Invites',
  'inv.admin.intro':
    "Expected visitors of every host. Open an invite to change it, or invite someone on a host's behalf.",
  'inv.admin.new': 'New invite',
  'inv.admin.from': 'From date',
  'inv.admin.to': 'To date',
  'inv.admin.site': 'Site',
  'inv.admin.status': 'Status',
  'inv.admin.all': 'All',
  'inv.admin.search': 'Search person, company or host',
  'inv.admin.empty': 'No invites in this period',
  'inv.admin.empty.hint': 'Change the dates or filters, or create an invite on behalf of a host.',
  'inv.col.when': 'When',
  'inv.col.host': 'Host',
  'inv.col.people': 'People',
  'inv.col.site': 'Site',
  'inv.col.status': 'Status',
  'inv.col.purpose': 'Purpose',
  'inv.admin.open': 'Open',

  // API errors
  'error.INVITE_NOT_FOUND':
    'That invite was not found. It may have been removed. Refresh and try again.',
  'error.INVITE_VISITOR_NOT_FOUND':
    'That person is not on this invite any more. Refresh and try again.',
  'error.INVITES_DISABLED': 'Invites are switched off for this site.',
  'error.INVITE_WINDOW_INVALID':
    'The time window is not valid. The start must not be in the past and the end must come after it.',
  'error.INVITE_TOO_FAR_AHEAD': 'That date is too far ahead. Choose an earlier date.',
  'error.INVITE_TOO_MANY_VISITORS': 'There are too many people on this invite. Remove some.',
  'error.INVITE_HOST_REQUIRED': 'Choose the host for this invite.',
  'error.INVITE_HOST_NOT_FOUND': 'That host could not be found. Choose the host again.',
  'error.INVITE_SITE_NOT_FOUND': 'That site is not available to you. Choose another site.',
  'error.INVITE_GATE_NOT_FOUND': 'That gate is not at this site. Choose another gate.',
  'error.INVITE_VISITOR_TYPE_NOT_FOUND': 'That visitor type is not available. Choose another type.',
  'error.INVITE_NOT_ACTIVE':
    'This invite was cancelled or already used. Refresh the list and check again.',
  'error.INVITE_NOT_ARRIVABLE': 'This invite cannot be used right now.',
  'error.INVITE_MISMATCH': 'These details do not match the invite.',
  'error.INVITE_SHARE_DISABLED': 'Sharing the invite list is switched off for your organisation.',
  'error.INVITE_DAY_EMPTY': 'No visitors on this day. Nothing to share.',
} as const;
