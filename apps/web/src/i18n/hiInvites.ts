/**
 * @file i18n/hiInvites.ts
 * @module web/i18n
 *
 * Hindi labels of the pre-registration (invites) screens (the Hindi counterpart of
 * `enInvites.ts`). Spread into `hiScreens`, so it is loaded only with the other Hindi dictionaries.
 * Complete by type (`Record<keyof enInvites, string>`) and by `hi.spec.ts` (placeholders match).
 * Style: short, plain Hindi as spoken in Indian offices; everyday English words stay as they are.
 */
import type { enInvites } from './enInvites';

/** Hindi labels of the invites screens. Same keys and `{placeholders}` as English. */
export const hiInvites: Readonly<Record<keyof typeof enInvites, string>> = {
  // Navigation and the guard home tile
  'inv.nav.invites': 'इनवाइट',
  'inv.nav.guardExpected': 'आज अपेक्षित',
  'inv.tile.desc': 'होस्ट द्वारा बुलाए गए लोग: जल्दी चेक-इन करें',
  'inv.tile.count': '{n} इंतज़ार में',
  'inv.tile.none': 'कोई इंतज़ार में नहीं',

  // Guard: expected list
  'inv.guard.title': 'अपेक्षित विज़िटर',
  'inv.guard.search': 'नाम, मोबाइल, कंपनी या होस्ट खोजें',
  'inv.guard.date': 'तारीख़',
  'inv.guard.today': 'आज',
  'inv.guard.prevDay': 'पिछला दिन',
  'inv.guard.nextDay': 'अगला दिन',
  'inv.guard.filter': 'दिखाएँ',
  'inv.guard.filter.waiting': 'इंतज़ार में ({n})',
  'inv.guard.filter.arrived': 'आ चुके ({n})',
  'inv.guard.filter.all': 'सभी ({n})',
  'inv.guard.site': 'साइट',
  'inv.guard.empty': 'इस दिन कोई अपेक्षित नहीं है।',
  'inv.guard.empty.hint': 'जो विज़िटर सूची में नहीं हैं, उन्हें वॉक-इन की तरह चेक-इन किया जा सकता है।',
  'inv.guard.empty.search': 'आपकी खोज से सूची में कोई नहीं मिला।',
  'inv.guard.empty.filter': 'इस दृश्य में कोई नहीं है। "सभी" देखें।',
  'inv.guard.walkin': 'वॉक-इन चेक-इन करें',
  'inv.guard.checkin': 'चेक-इन करें',
  'inv.guard.opensAt': 'चेक-इन {time} पर खुलेगा',
  'inv.guard.closedAt': 'इनवाइट {time} पर बंद हो गया',
  'inv.guard.walkinInstead': 'इसके बदले वॉक-इन चेक-इन करें',
  // चेक-इन पर टाइप किए गए नंबर का आज का इनवाइट (ADR-056)
  'inv.match.title': '{host} ने पहले से बुलाया है',
  'inv.match.use': 'इनवाइट से चेक-इन करें',
  'inv.match.walkinBelow': 'इनवाइट अभी इस्तेमाल नहीं हो सकता। आप नीचे वॉक-इन के रूप में चेक-इन कर सकते हैं।',
  'inv.guard.note': 'होस्ट का नोट',
  'inv.guard.host': 'होस्ट: {name}',
  'inv.guard.expectedAt': 'अपेक्षित {window}',
  'inv.guard.noApproval': 'मंज़ूरी की ज़रूरत नहीं: पहले से बुलाए गए',
  'inv.guard.needsApproval': 'होस्ट से मंज़ूरी माँगी जाएगी',
  'inv.guard.badge': 'बैज {badge}',
  'inv.guard.openVisit': 'विज़िट खोलें',
  'inv.guard.link': 'किसी का इंतज़ार है? अपेक्षित सूची देखें',
  'inv.guard.live': 'यह सूची अपने आप अपडेट होती है।',

  // Guard: check-in of an invited person
  'inv.arrive.loading': 'इनवाइट लोड हो रहा है…',
  'inv.arrive.gone': 'यह व्यक्ति अब अपेक्षित सूची में नहीं है। सूची देखकर फिर कोशिश करें।',
  'inv.arrive.cannot': 'यह इनवाइट अभी इस्तेमाल नहीं हो सकता।',
  'inv.arrive.backToList': 'अपेक्षित सूची पर वापस',
  'inv.arrive.prefilled': 'पहले से बुलाए गए: जानकारी भरी हुई है। फ़ोटो लें और पक्का करें।',
  'inv.arrive.hostFixed': 'होस्ट इनवाइट से तय है: {name}',
  'inv.arrive.blocked': 'इस विज़िटर को अंदर नहीं आने दिया जा सकता। अपने सुरक्षा सुपरवाइज़र को बुलाएँ।',

  // Guard: check-in refusals (409) with the invite's own details
  'inv.err.mismatch.hostEmployeeId':
    'यह इनवाइट किसी और होस्ट के लिए है। वापस जाकर बुलाए गए होस्ट को ही रखें।',
  'inv.err.mismatch.visitorTypeId':
    'यह इनवाइट किसी और विज़िटर प्रकार के लिए है। वापस जाकर बुलाया गया प्रकार ही रखें।',
  'inv.err.mismatch.default': 'यह जानकारी इनवाइट से मेल नहीं खाती। वापस जाकर जाँच लें।',
  'inv.err.notArrivable.TOO_EARLY':
    'अभी जल्दी है। यह इनवाइट {time} से इस्तेमाल हो सकता है। आप विज़िटर को वॉक-इन की तरह चेक-इन कर सकते हैं।',
  'inv.err.notArrivable.MISSED':
    'इनवाइट का समय निकल गया ({time} पर बंद हुआ)। आप विज़िटर को वॉक-इन की तरह चेक-इन कर सकते हैं।',
  'inv.err.notArrivable.default':
    'यह इनवाइट अभी इस्तेमाल नहीं हो सकता। आप विज़िटर को वॉक-इन की तरह चेक-इन कर सकते हैं।',

  // Arrival window and state tags
  'inv.arrival.TOO_EARLY': 'बहुत जल्दी',
  'inv.arrival.EARLY': 'जल्दी',
  'inv.arrival.ON_TIME': 'समय पर',
  'inv.arrival.LATE': 'देर से',
  'inv.arrival.MISSED': 'छूट गया',
  'inv.state.INVITED': 'बुलाया गया',
  'inv.state.ARRIVED': 'आ गए',
  'inv.state.CANCELLED': 'हटाया गया',
  'inv.state.NO_SHOW': 'नहीं आए',
  'inv.status.ACTIVE': 'आगामी',
  'inv.status.COMPLETED': 'पूरा हुआ',
  'inv.status.EXPIRED': 'समाप्त',
  'inv.status.CANCELLED': 'रद्द',

  // Invite form (host and admin)
  'inv.new.title': 'विज़िटर को बुलाएँ',
  'inv.new.subtitle': 'गेट को बताएँ कि कौन आ रहा है। गार्ड को जानकारी दिखेगी और वह उन्हें अंदर आने देगा।',
  'inv.new.onBehalf': 'किसी होस्ट की ओर से इनवाइट करें',
  'inv.form.when': 'वे कब आ रहे हैं?',
  'inv.form.date': 'तारीख़',
  'inv.form.today': 'आज',
  'inv.form.tomorrow': 'कल',
  'inv.form.from': 'से',
  'inv.form.to': 'तक',
  'inv.form.where': 'कहाँ',
  'inv.form.site': 'साइट',
  'inv.form.gate': 'गेट (वैकल्पिक)',
  'inv.form.gate.any': 'कोई भी गेट',
  'inv.form.host': 'होस्ट',
  'inv.form.host.search': 'होस्ट को नाम या कोड से खोजें',
  'inv.form.host.none': 'कोई होस्ट नहीं मिला।',
  'inv.form.type': 'विज़िटर का प्रकार',
  'inv.form.purpose': 'वे क्यों आ रहे हैं?',
  'inv.form.note': 'गार्ड के लिए नोट (वैकल्पिक)',
  'inv.form.note.placeholder': 'जैसे: मीटिंग रूम 3, लैपटॉप पास साथ लाएँ',
  'inv.form.people': 'कौन आ रहा है?',
  'inv.form.person': 'व्यक्ति {n}',
  'inv.form.name': 'पूरा नाम',
  'inv.form.mobile': 'मोबाइल नंबर',
  'inv.form.company': 'कंपनी (वैकल्पिक)',
  'inv.form.email': 'ईमेल (वैकल्पिक)',
  'inv.form.add': 'एक और व्यक्ति जोड़ें',
  'inv.form.remove': 'व्यक्ति {n} हटाएँ',
  'inv.form.maxPeople': 'एक बार में अधिकतम {max} लोगों को बुला सकते हैं।',
  'inv.form.review': 'इनवाइट देखें',
  'inv.form.edit': 'कुछ बदलें',
  'inv.form.save': 'इनवाइट सेव करें',
  'inv.form.summary': 'सेव करने से पहले जाँच लें',
  'inv.form.summary.people': '{count} लोग',
  'inv.form.summary.person': '1 व्यक्ति',
  'inv.form.summary.noApproval': 'गेट पर उन्हें आपकी मंज़ूरी की ज़रूरत नहीं होगी।',
  'inv.form.summary.approval': 'हर आगमन पर आपसे मंज़ूरी माँगी जाएगी।',
  'inv.form.summary.noGuardMsg': 'विज़िटर को कुछ नहीं भेजा जाता। गार्ड को यह अपेक्षित सूची में दिखेगा।',
  'inv.form.done.title': 'इनवाइट सेव हो गया',
  'inv.form.done.text': '{window} के लिए {count} लोग गार्ड की अपेक्षित सूची में हैं।',
  'inv.form.done.textOne': '{window} के लिए 1 व्यक्ति गार्ड की अपेक्षित सूची में है।',
  'inv.form.done.more': 'और लोगों को बुलाएँ',
  'inv.form.done.mine': 'मेरे इनवाइट देखें',
  'inv.form.disabled': 'आपकी साइट पर इनवाइट बंद हैं।',
  'inv.form.noTypes': 'कोई विज़िटर प्रकार उपलब्ध नहीं है। अपने एडमिन से पूछें।',
  'inv.form.fixErrors': 'कृपया चिह्नित खानों को ठीक करें।',

  // Validation (plain language; the shared schema decides what is valid)
  'inv.v.name': 'पूरा नाम लिखें (कम से कम 2 अक्षर)',
  'inv.v.mobile': '10 अंकों का मोबाइल नंबर लिखें',
  'inv.v.email': 'यह ईमेल पता सही नहीं है',
  'inv.v.dup': 'यह मोबाइल नंबर इनवाइट में पहले से है',
  'inv.v.purpose': 'बताएँ कि वे क्यों आ रहे हैं',
  'inv.v.type': 'विज़िटर का प्रकार चुनें',
  'inv.v.host': 'होस्ट चुनें',
  'inv.v.date': 'तारीख़ चुनें',
  'inv.v.past': 'यह समय निकल चुका है',
  'inv.v.end': 'समाप्ति का समय शुरू के समय के बाद होना चाहिए',
  'inv.v.ahead': 'आप अधिकतम {days} दिन आगे तक बुला सकते हैं',

  // My invites (host)
  'inv.mine.title': 'मेरे इनवाइट',
  'inv.mine.new': 'विज़िटर को बुलाएँ',
  'inv.mine.upcoming': 'आगामी',
  'inv.mine.past': 'पहले के',
  'inv.mine.empty': 'कोई आगामी इनवाइट नहीं',
  'inv.mine.empty.hint': 'गार्ड को बताएँ कि कौन आ रहा है, ताकि उन्हें जल्दी अंदर आने मिले।',
  'inv.mine.emptyPast': 'पिछले 30 दिनों में कोई पुराना इनवाइट नहीं।',

  // दिन की इनवाइट सूची PDF में शेयर करें (ADR-055)
  'inv.share.open': 'दिन की सूची शेयर करें',
  'inv.share.title': 'इनवाइट सूची शेयर करें',
  'inv.share.hint':
    'चुने गए दिन कौन आ रहा है, एक PDF में: आपके बुलाए हर व्यक्ति का समय, नाम, मोबाइल और कंपनी। इसे WhatsApp पर शेयर करें या सेव करें।',
  'inv.share.date': 'दिन',
  'inv.share.create': 'PDF बनाएँ',
  'inv.share.ready': '{name} तैयार है।',
  'inv.share.share': 'शेयर करें (WhatsApp, …)',
  'inv.share.download': 'डाउनलोड करें',
  'inv.share.another': 'दूसरा दिन चुनें',
  'inv.share.saved': 'PDF आपके डाउनलोड में सेव हो गया।',
  'inv.share.privacy': 'इसमें व्यक्तिगत जानकारी है। इसे केवल ज़रूरी लोगों के साथ शेयर करें।',

  // Invite card / detail (host and admin)
  'inv.count.person': '1 व्यक्ति',
  'inv.count.people': '{n} लोग',
  'inv.count.arrived': '{n} आ गए',
  'inv.count.waiting': '{n} इंतज़ार में',
  'inv.count.noShow': '{n} नहीं आए',
  'inv.count.removed': '{n} हटाए गए',
  'inv.card.host': 'होस्ट: {name}',
  'inv.card.site': '{site}',
  'inv.card.gate': 'गेट: {gate}',
  'inv.card.note': 'नोट: {note}',
  'inv.card.createdBy': '{name} ने बनाया',
  'inv.card.cancelledWhy': 'रद्द: {reason}',
  'inv.card.edit': 'समय या नोट बदलें',
  'inv.card.cancel': 'इनवाइट रद्द करें',
  'inv.card.removePerson': 'हटाएँ',
  'inv.card.people': 'लोग',
  'inv.card.badge': 'बैज {badge}',

  // Edit
  'inv.edit.title': 'इनवाइट बदलें',
  'inv.edit.save': 'बदलाव सेव करें',
  'inv.edit.saved': 'इनवाइट अपडेट हो गया।',
  'inv.edit.hint': 'जो लोग अभी नहीं आए हैं, वे नए समय पर चले जाएँगे।',

  // Cancel
  'inv.cancel.title': 'यह इनवाइट रद्द करें?',
  'inv.cancel.text': 'जो {n} लोग अभी नहीं आए हैं, वे गार्ड की सूची से हट जाएँगे। जो अंदर हैं, वे अंदर ही रहेंगे।',
  'inv.cancel.reason': 'कारण (वैकल्पिक)',
  'inv.cancel.confirm': 'इनवाइट रद्द करें',
  'inv.cancel.keep': 'रहने दें',
  'inv.cancel.done': 'इनवाइट रद्द हो गया।',
  'inv.cancelPerson.title': '{name} को इस इनवाइट से हटाएँ?',
  'inv.cancelPerson.text': 'गार्ड को अब इस व्यक्ति का इंतज़ार नहीं रहेगा।',
  'inv.cancelPerson.confirm': 'व्यक्ति हटाएँ',
  'inv.cancelPerson.done': 'व्यक्ति हटा दिया गया।',

  // Admin page
  'inv.admin.title': 'इनवाइट',
  'inv.admin.intro': 'हर होस्ट के अपेक्षित विज़िटर। इनवाइट खोलकर बदलें, या होस्ट की ओर से किसी को बुलाएँ।',
  'inv.admin.new': 'नया इनवाइट',
  'inv.admin.from': 'शुरू की तारीख़',
  'inv.admin.to': 'अंत की तारीख़',
  'inv.admin.site': 'साइट',
  'inv.admin.status': 'स्थिति',
  'inv.admin.all': 'सभी',
  'inv.admin.search': 'व्यक्ति, कंपनी या होस्ट खोजें',
  'inv.admin.empty': 'इस अवधि में कोई इनवाइट नहीं',
  'inv.admin.empty.hint': 'तारीख़ें या फ़िल्टर बदलें, या किसी होस्ट की ओर से इनवाइट बनाएँ।',
  'inv.col.when': 'कब',
  'inv.col.host': 'होस्ट',
  'inv.col.people': 'लोग',
  'inv.col.site': 'साइट',
  'inv.col.status': 'स्थिति',
  'inv.col.purpose': 'उद्देश्य',
  'inv.admin.open': 'खोलें',

  // API errors
  'error.INVITE_NOT_FOUND':
    'वह इनवाइट नहीं मिला। हो सकता है हटा दिया गया हो। रिफ़्रेश करके फिर कोशिश करें।',
  'error.INVITE_VISITOR_NOT_FOUND': 'वह व्यक्ति अब इस इनवाइट में नहीं है। रिफ़्रेश करके फिर कोशिश करें।',
  'error.INVITES_DISABLED': 'इस साइट पर इनवाइट बंद हैं।',
  'error.INVITE_WINDOW_INVALID':
    'समय की अवधि सही नहीं है। शुरू का समय बीता हुआ नहीं होना चाहिए और अंत उसके बाद होना चाहिए।',
  'error.INVITE_TOO_FAR_AHEAD': 'यह तारीख़ बहुत आगे की है। पहले की तारीख़ चुनें।',
  'error.INVITE_TOO_MANY_VISITORS': 'इस इनवाइट में बहुत ज़्यादा लोग हैं। कुछ हटाएँ।',
  'error.INVITE_HOST_REQUIRED': 'इस इनवाइट के लिए होस्ट चुनें।',
  'error.INVITE_HOST_NOT_FOUND': 'वह होस्ट नहीं मिला। होस्ट फिर से चुनें।',
  'error.INVITE_SITE_NOT_FOUND': 'वह साइट आपके लिए उपलब्ध नहीं है। कोई और साइट चुनें।',
  'error.INVITE_GATE_NOT_FOUND': 'वह गेट इस साइट पर नहीं है। कोई और गेट चुनें।',
  'error.INVITE_VISITOR_TYPE_NOT_FOUND': 'वह विज़िटर प्रकार उपलब्ध नहीं है। कोई और प्रकार चुनें।',
  'error.INVITE_NOT_ACTIVE': 'यह इनवाइट रद्द हो चुका है या इस्तेमाल हो चुका है। सूची रिफ़्रेश करके फिर देखें।',
  'error.INVITE_NOT_ARRIVABLE': 'यह इनवाइट अभी इस्तेमाल नहीं हो सकता।',
  'error.INVITE_MISMATCH': 'यह जानकारी इनवाइट से मेल नहीं खाती।',
  'error.INVITE_SHARE_DISABLED': 'आपकी संस्था के लिए इनवाइट सूची शेयर करना बंद है।',
  'error.INVITE_DAY_EMPTY': 'इस दिन कोई विज़िटर नहीं है। शेयर करने के लिए कुछ नहीं है।',
};
