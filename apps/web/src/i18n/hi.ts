/**
 * @file i18n/hi.ts
 * @module web/i18n
 *
 * Hindi label dictionary for the first-download screens (login, navigation, guard home, PWA,
 * connection, offline queue chip). Complete: every key of `en.ts` has a Hindi text, enforced by
 * the type (`Record<keyof en, string>`) and by `hi.spec.ts` (placeholders must match too). The
 * labels of the lazy screens are in `hiScreens.ts`, registered by `screens.ts`.
 * Style: short, plain Hindi as spoken in Indian offices; common English words that everyone
 * uses (चेक-इन, लॉग इन, ऑफ़लाइन, पिन) stay as they are. The product name stays "Vedra Visit".
 * Native-speaker review is still recommended before client rollout.
 */
import type { en } from './en';

/** Hindi labels for the core dictionary. Same keys and `{placeholders}` as English. */
export const hi: Readonly<Record<keyof typeof en, string>> = {
  // Brand and common
  'app.name': 'Vedra Visit',
  'app.tagline': 'स्मार्ट विज़िट। आसान चेक-इन।',
  'app.by': '{company} की ओर से',
  'common.loading': 'लोड हो रहा है…',
  'common.retry': 'फिर कोशिश करें',
  'common.back': 'वापस',
  'common.cancel': 'रद्द करें',
  'common.close': 'बंद करें',
  'common.logout': 'लॉग आउट',
  'common.switchArea': 'स्क्रीन बदलें',
  'common.comingSoon': 'जल्द आ रहा है',
  'common.comingInStep': 'यह स्क्रीन प्रोजेक्ट के चरण {step} में बनाई जाएगी।',
  'common.skipToContent': 'सीधे मुख्य भाग पर जाएँ',
  'common.notFound.title': 'पेज नहीं मिला',
  'common.notFound.text': 'आप जो पेज ढूँढ रहे हैं वह मौजूद नहीं है।',
  'common.goHome': 'मेरी होम स्क्रीन पर जाएँ',
  'common.forbidden.title': 'आपके पास अनुमति नहीं है',
  'common.forbidden.text': 'आपकी भूमिका यह स्क्रीन नहीं खोल सकती। ज़रूरत हो तो अपने एडमिन से कहें।',
  'common.error.title': 'कुछ गड़बड़ हो गई',
  'common.error.text': 'कृपया फिर कोशिश करें। बार-बार हो तो अपने एडमिन को बताएँ।',

  // Errors
  'error.INVALID_CREDENTIALS': 'ये जानकारी मेल नहीं खाती। जाँचकर फिर कोशिश करें।',
  'error.INVALID_CREDENTIALS.login': 'ईमेल या पासवर्ड सही नहीं है। जाँचकर फिर कोशिश करें।',
  'error.INVALID_CREDENTIALS.pin': 'कर्मचारी कोड या पिन सही नहीं है। जाँचकर फिर कोशिश करें।',
  'error.ACCOUNT_LOCKED':
    'बहुत ज़्यादा गलत कोशिशों के कारण खाता कुछ समय के लिए बंद है। कुछ मिनट रुकें या अपने एडमिन से खाता खुलवाएँ।',
  'error.ACCOUNT_AMBIGUOUS':
    'यह ईमेल एक से अधिक संगठनों में है। नीचे अपना संगठन कोड दर्ज करें और फिर से लॉग इन करें।',
  'error.RATE_LIMITED': 'बहुत ज़्यादा कोशिशें। एक मिनट रुककर फिर कोशिश करें।',
  'error.VALIDATION_FAILED': 'कृपया दर्ज की गई जानकारी जाँच लें।',
  'error.UNAUTHENTICATED': 'आपका सत्र खत्म हो गया है। कृपया फिर से लॉग इन करें।',
  'error.FORBIDDEN': 'आपको यह करने की अनुमति नहीं है।',
  'error.OFFLINE': 'यह डिवाइस ऑफ़लाइन है, इसलिए कुछ भेजा नहीं गया। इंटरनेट से जुड़ें और फिर कोशिश करें।',
  'error.TIMEOUT':
    'सर्वर ने समय पर जवाब नहीं दिया। कनेक्शन जाँचें, फिर दोबारा करने से पहले सूची देख लें, हो सकता है यह सेव हो गया हो।',
  'error.NETWORK_ERROR':
    'सर्वर से कनेक्शन टूट गया। इंटरनेट जाँचें, फिर दोबारा करने से पहले सूची देख लें, हो सकता है यह सेव हो गया हो।',
  'error.SERVICE_UNAVAILABLE': 'सेवा अभी कुछ समय के लिए उपलब्ध नहीं है। थोड़ी देर बाद फिर कोशिश करें।',
  'error.UNKNOWN': 'कुछ गड़बड़ हो गई। कृपया फिर कोशिश करें।',

  // Login
  'login.title': 'स्वागत है',
  'login.subtitle': 'आगे बढ़ने के लिए लॉग इन करें',
  'login.feature.fast': 'गेट पर एक मिनट से कम में विज़िटर चेक-इन करें',
  'login.feature.approve': 'होस्ट अपने फ़ोन से विज़िट मंज़ूर करते हैं',
  'login.feature.audit': 'हर कार्रवाई छेड़छाड़-रोधी लॉग में दर्ज होती है',
  'login.productOf': 'एक उत्पाद',
  'login.tab.staff': 'स्टाफ लॉगिन',
  'login.tab.pin': 'कर्मचारी पिन',
  'login.email': 'ईमेल',
  'login.email.placeholder': 'name@company.com',
  'login.password': 'पासवर्ड',
  'login.submit': 'लॉग इन',
  'login.tenant': 'संगठन कोड',
  'login.tenant.help': 'यह आपके एडमिन से मिलता है। यह डिवाइस इसे याद रखेगा।',
  'login.employeeCode': 'कर्मचारी कोड',
  'login.employeeCode.placeholder': 'जैसे E001',
  'login.pin': 'पिन',
  'login.pin.enter': 'अपना पिन दर्ज करें',
  'login.pin.digits': '{count} अंक दर्ज किए',
  'login.pin.delete': 'आखिरी अंक मिटाएँ',
  'login.pin.clear': 'साफ़ करें',
  'login.pin.key': 'अंक {digit}',
  'login.pin.submit': 'लॉग इन',
  'login.changeOrganisation': 'संगठन बदलें',
  'login.validation.email': 'अपना ईमेल पता दर्ज करें, जैसे name@company.com',
  'login.validation.password': 'अपना पासवर्ड दर्ज करें',
  'login.validation.tenant': 'संगठन कोड दर्ज करें',
  'login.validation.code': 'अपना कर्मचारी कोड दर्ज करें',

  // Roles / navigation
  'role.guard': 'गेट',
  'role.host': 'होस्ट',
  'role.admin': 'एडमिनिस्ट्रेशन',
  'role.auditor': 'ऑडिट',
  'nav.guard.checkIn': 'चेक-इन',
  'nav.guard.checkOut': 'चेक-आउट',
  'nav.guard.inside': 'अभी अंदर',
  'nav.guard.log': 'आज का लॉग',
  'nav.guard.home': 'गेट होम',
  'nav.guard.admin': 'एडमिन क्षेत्र',
  'nav.host.visitors': 'मेरे आगंतुक',
  'nav.host.approvals': 'मंज़ूरियाँ',
  'nav.host.settings': 'सेटिंग्स',
  'nav.admin.dashboard': 'डैशबोर्ड',
  'nav.admin.config': 'कॉन्फ़िग स्टूडियो',
  'nav.admin.users': 'उपयोगकर्ता और होस्ट',
  'nav.admin.sites': 'साइट और गेट',
  'nav.admin.reports': 'रिपोर्ट',
  'nav.admin.audit': 'ऑडिट',
  'nav.admin.watchlist': 'वॉचलिस्ट',
  'nav.admin.group.gate': 'गेट',
  'nav.auditor.log': 'ऑडिट लॉग',
  'nav.auditor.timeline': 'विज़िट टाइमलाइन',
  'nav.main': 'मुख्य मेन्यू',

  // Guard
  'guard.home.title': 'आप क्या करना चाहेंगे?',
  'guard.checkIn.desc': 'आ रहे विज़िटर को दर्ज करें',
  'guard.checkOut.desc': 'बैज स्कैन करके विज़िटर को बाहर करें',
  'guard.inside.desc': 'इस समय इमारत में कौन है',
  'guard.log.desc': 'आज आए सभी लोग',
  'guard.checkIn.title': 'चेक-इन',
  'guard.checkOut.title': 'चेक-आउट',
  'guard.inside.title': 'अभी अंदर',
  'guard.log.title': 'आज का लॉग',

  // Host
  'host.visitors.title': 'मेरे आगंतुक',
  'host.approvals.title': 'मंज़ूरियाँ',
  'host.settings.title': 'सेटिंग्स',
  'host.settings.account': '{name} के रूप में लॉग इन',

  // Admin
  'admin.dashboard.title': 'डैशबोर्ड',
  'admin.config.title': 'कॉन्फ़िग स्टूडियो',
  'admin.users.title': 'उपयोगकर्ता और होस्ट',
  'admin.sites.title': 'साइट और गेट',
  'admin.reports.title': 'रिपोर्ट',
  'admin.audit.title': 'ऑडिट',
  'admin.palette.title': 'यहाँ जाएँ…',
  'admin.palette.placeholder': 'स्क्रीन ढूँढने के लिए लिखें',
  'admin.palette.empty': 'कुछ नहीं मिला',
  'admin.palette.hint': 'इसे कभी भी खोलने के लिए Ctrl+K दबाएँ',
  'admin.palette.open': 'तेज़ खोज (Ctrl+K)',
  'admin.nav.menu': 'मेन्यू',

  // Auditor
  'auditor.log.title': 'ऑडिट लॉग',
  'auditor.timeline.title': 'विज़िट टाइमलाइन',

  // Preferences
  'prefs.theme': 'डिस्प्ले',
  'prefs.theme.light': 'हल्का',
  'prefs.theme.dark': 'गहरा (रात की शिफ्ट)',
  'prefs.theme.contrast': 'ज़्यादा कंट्रास्ट (धूप में)',
  'prefs.language': 'भाषा',
  'prefs.language.en': 'English',
  'prefs.language.hi': 'हिन्दी',
  'prefs.open': 'डिस्प्ले और भाषा',

  // PWA
  'pwa.install': 'ऐप इंस्टॉल करें',
  'pwa.install.done': 'ऐप इंस्टॉल हो गया',
  'pwa.ios.title': 'Vedra Visit को अपनी होम स्क्रीन पर जोड़ें',
  'pwa.ios.step1': 'Safari में नीचे दिए Share बटन पर टैप करें।',
  'pwa.ios.step2': 'नीचे स्क्रॉल करें और "Add to Home Screen" पर टैप करें।',
  'pwa.ios.step3': '"Add" पर टैप करें। फिर होम स्क्रीन से Vedra Visit खोलें।',
  'pwa.ios.note': 'iPhone पर सूचनाएँ तभी काम करती हैं जब ऐप होम स्क्रीन पर जोड़ा गया हो।',
  'pwa.update.text': 'नया संस्करण उपलब्ध है।',
  'pwa.update.reload': 'रीलोड करें',
  'pwa.update.later': 'बाद में',
  'pwa.update.busy': 'पहले अपना काम पूरा करें, फिर रीलोड करें।',
  'pwa.offline': 'आप ऑफ़लाइन हैं। कनेक्शन वापस आने तक कुछ भी सेव या भेजा नहीं जा सकता।',
  'pwa.online': 'फिर से ऑनलाइन। आप आगे बढ़ सकते हैं।',
  'connection.title.offline': 'आप ऑफ़लाइन हैं',
  'connection.title.server': 'सर्वर से संपर्क नहीं हो पा रहा',
  'connection.text':
    'इंटरनेट कनेक्शन जाँचें। आपका सत्र सुरक्षित है, इसलिए दोबारा लॉग इन नहीं करना होगा। कनेक्शन वापस आते ही यह पेज अपने-आप आगे बढ़ेगा।',
  'connection.openEvacuation': 'सेव की गई आपातकालीन सूची खोलें ({time})',
  'guard.gate': 'गेट',
  'guard.gate.closed': 'आप जिस गेट पर थे वह बंद हो गया है। अब आप {name} पर हैं।',

  // Offline check-out queue
  'offline.pending': '{count} भेजना बाकी',
  'offline.failed': '{count} स्वीकार नहीं हुए',
  'offline.syncing': 'भेजा जा रहा है…',
  'offline.result.sent': 'सेव किए गए {count} चेक-आउट भेज दिए गए',
  'offline.result.already': '{count} पहले ही बाहर थे',
  'offline.result.serverTime': '{count} में भेजे जाने का समय दर्ज हुआ। विवरण के लिए टैप करें।',

  // Notification bell in the headers (the inbox itself is in hiLive).
  'notify.bell': 'सूचनाएँ',
  'notify.bell.unread': 'सूचनाएँ, {count} अपठित',
  'offline.logout.warn':
    '{count} चेक-आउट सिर्फ़ इस डिवाइस पर सेव हैं और अभी भेजे नहीं गए हैं। अभी लॉग आउट करने पर वे खो जाएँगे। फिर भी लॉग आउट करें?',
};
