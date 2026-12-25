/**
 * @file i18n/hiLive.ts
 * @module web/i18n
 *
 * Hindi labels of the live host/guard/PWA features (the counterpart of `enLive.ts`, ADR-036):
 * approval chain, "call the host" prompt, check-out undo, notification inbox, push setup and the
 * offline check-out time notes. Spread into `hiScreens`; complete by type (same keys as English)
 * and checked for matching `{placeholders}` by `hi.spec.ts`. Style: short, plain Hindi; everyday
 * English words (app, QR, badge, check-in) stay as they are.
 */
import type { enLive } from './enLive';

/** Hindi texts of the live features. */
export const hiLive: Readonly<Record<keyof typeof enLive, string>> = {
  'chain.title': 'कौन मंज़ूरी देगा',
  'chain.step': 'चरण {n}',
  'chain.or': ' या ',
  'chain.type.HOST': 'होस्ट: {name}',
  'chain.type.HOST_MANAGER': 'होस्ट के मैनेजर: {name}',
  'chain.policy': 'नियम: {name}',
  'chain.empty': 'इस विज़िट के लिए मंज़ूरी की ज़रूरत नहीं थी।',
  'chain.mine': 'आप जवाब दे सकते हैं',
  'chain.show': 'कौन मंज़ूरी देगा',
  'chain.hide': 'मंज़ूरी के चरण छिपाएँ',
  'chain.outcome.PENDING': 'इंतज़ार में',
  'chain.outcome.APPROVED': 'मंज़ूर',
  'chain.outcome.REJECTED': 'अस्वीकार',
  'chain.outcome.TIMED_OUT': 'समय पर जवाब नहीं',
  'chain.outcome.SKIPPED': 'छोड़ा गया',
  'chain.outcome.CANCELLED': 'रद्द',
  'chain.due.in': 'जवाब का समय: {time} बाकी',
  'chain.due.passed': 'समय सीमा {time} पर खत्म हुई',
  'chain.noTimer': 'कोई समय सीमा नहीं',
  'chain.decidedBy': '{name}, {time} पर',
  'chain.timedOut.hint': 'किसी ने जवाब नहीं दिया, इसलिए अनुरोध आगे बढ़ा।',
  'approval.SKIPPED': 'छोड़ा गया',
  'approval.TIMED_OUT': 'समय पर जवाब नहीं',
  'approval.CANCELLED': 'रद्द',

  'approval.sentToNext': 'मंज़ूर किया। अब यह अगले अप्रूवर के पास गया है।',
  'approval.sentToNext.short': 'अगले अप्रूवर के पास',
  'host.approvals.linkedGone':
    'यह अनुरोध अब आपके जवाब का इंतज़ार नहीं कर रहा। किसी और ने जवाब दे दिया, या समय निकल गया।',

  'pending.guardMayAdmit': 'किसी ने समय पर जवाब नहीं दिया',
  'pending.guardMayAdmit.hint':
    'आप इस विज़िटर को खुद अंदर आने दे सकते हैं। कारण लिखें: वह आपके नाम के साथ दर्ज होता है।',
  'pending.waitingFor.elapsed': 'जवाब का इंतज़ार है। यह स्क्रीन अपने आप अपडेट होती है।',
  'callHost.prompt': '{host} ने {visitor} के लिए जवाब नहीं दिया। कृपया होस्ट को फ़ोन करें।',
  'callHost.prompt.generic': 'एक विज़िटर अब भी मंज़ूरी का इंतज़ार कर रहा है। कृपया होस्ट को फ़ोन करें।',
  'callHost.call': 'होस्ट को फ़ोन करें',
  'callHost.open': 'खोलें',
  'callHost.dismiss': 'बंद करें',

  'undo.button.timer': 'चेक-आउट वापस लें ({time} बाकी)',
  'undo.title': 'यह चेक-आउट वापस लें',
  'undo.text':
    'इसे सिर्फ़ तब इस्तेमाल करें जब {name} का चेक-आउट गलती से हुआ हो। विज़िटर फिर से अंदर माना जाएगा, बैज फिर से चलेगा और आपका कारण दर्ज होगा।',
  'undo.reason': 'कारण (5 से 300 अक्षर)',
  'undo.confirm': 'चेक-आउट वापस लें',
  'undo.tooShort': 'कम से कम 5 अक्षर लिखें।',
  'undo.done': 'चेक-आउट वापस लिया गया। {name} फिर से अंदर हैं और बैज चलेगा।',

  'offline.result.serverTime.title': 'कुछ चेक-आउट में भेजे जाने का समय दर्ज हुआ',
  'offline.result.serverTime.tooOld':
    '{count} सेव किए गए चेक-आउट {hours} घंटे से पुराने थे, इसलिए उनके भेजे जाने का समय दर्ज हुआ।',
  'offline.result.serverTime.beforeCheckIn':
    '{count} सेव किए गए चेक-आउट का समय विज़िटर के चेक-इन से पहले का था (टैबलेट की घड़ी जाँचें), इसलिए उनके भेजे जाने का समय दर्ज हुआ।',
  'offline.result.serverTime.future':
    '{count} सेव किए गए चेक-आउट का समय सर्वर की घड़ी से आगे था (टैबलेट की घड़ी जाँचें), इसलिए उनके भेजे जाने का समय दर्ज हुआ।',

  'notify.title': 'सूचनाएँ',
  'notify.markAll': 'सब पढ़ा हुआ करें',
  'notify.empty': 'अभी कोई सूचना नहीं।',
  'notify.empty.hint': 'आपके अनुरोध और अपडेट यहाँ दिखेंगे।',
  'notify.loadMore': 'पुरानी सूचनाएँ दिखाएँ',
  'notify.unread': 'अपठित',
  'notify.event.VISITOR_ARRIVED': 'विज़िटर आया',
  'notify.event.APPROVAL_REQUESTED': 'विज़िटर मंज़ूरी का इंतज़ार कर रहा है',
  'notify.event.APPROVAL_DECIDED': 'विज़िटर अनुरोध पर फ़ैसला हुआ',
  'notify.event.VISITOR_CHECKED_OUT': 'विज़िटर चला गया',
  'notify.event.OVERSTAY': 'विज़िटर ज़्यादा देर से रुका है',
  'notify.event.WATCHLIST_HIT': 'वॉचलिस्ट अलर्ट',
  'notify.event.APPROVAL_TIMEOUT': 'समय पर जवाब नहीं',
  'notify.event.DAILY_SUMMARY': 'दैनिक सार',
  'notify.event.other': 'नई सूचना',

  'push.title': 'इस डिवाइस पर सूचनाएँ',
  'push.intro': 'जब किसी विज़िटर को आपकी ज़रूरत हो तो इस डिवाइस पर अलर्ट पाएँ, ऐप बंद हो तब भी।',
  'push.status.on': 'इस डिवाइस पर सूचनाएँ चालू हैं।',
  'push.status.off': 'इस डिवाइस पर सूचनाएँ बंद हैं।',
  'push.lastOk': 'आखिरी अलर्ट {time} पर पहुँचा',
  'push.failing': 'पिछले अलर्ट इस डिवाइस तक नहीं पहुँच सके। सूचनाएँ बंद करके फिर चालू करें।',
  'push.turnOn': 'सूचनाएँ चालू करें',
  'push.turnOff': 'बंद करें',
  'push.test': 'टेस्ट अलर्ट भेजें',
  'push.test.sent': 'टेस्ट अलर्ट भेजा गया। यह कुछ सेकंड में पहुँचना चाहिए।',
  'push.test.inboxOnly': 'टेस्ट आपके इनबॉक्स में है, लेकिन आपका कोई डिवाइस अभी अलर्ट के लिए सेट नहीं है।',
  'push.on.done': 'सूचनाएँ चालू हैं। जाँचने के लिए टेस्ट अलर्ट भेजें।',
  'push.off.done': 'इस डिवाइस पर सूचनाएँ बंद हैं।',
  'push.otherDevices': 'सेट किए गए दूसरे डिवाइस: {count}',
  'push.serverOff':
    'इस सर्वर पर फ़ोन के अलर्ट बंद हैं। अपने एडमिन से इन्हें सेट करने को कहें। ऐप में और घंटी के नीचे आपको सब कुछ फिर भी दिखता है।',
  'push.unsupported':
    'यह ब्राउज़र ऐप बंद होने पर अलर्ट नहीं दिखा सकता। ऐप के अंदर घंटी इस्तेमाल करें, या Vedra Visit को Chrome, Edge या Firefox में खोलें।',
  'push.ios':
    'iPhone पर अलर्ट तभी चलते हैं जब आप Vedra Visit को होम स्क्रीन पर जोड़ लें। इसे इंस्टॉल करें, होम स्क्रीन से खोलें, फिर यहाँ सूचनाएँ चालू करें।',
  'push.batterySaver':
    'Android सुझाव: कुछ फ़ोन (Xiaomi, Oppo, Vivo, Realme) में बैटरी सेवर ऐप बंद होने पर अलर्ट रोक देता है। फ़ोन की सेटिंग में Chrome का बैटरी उपयोग "कोई प्रतिबंध नहीं" (Unrestricted) करें और ऑटो-स्टार्ट की अनुमति दें, ताकि विज़िटर के अनुरोध कॉल की तरह बजें।',
  'push.denied':
    'इस साइट के लिए सूचनाएँ ब्लॉक हैं। ब्राउज़र या फ़ोन की सेटिंग में इन्हें अनुमति दें, फिर लौटकर "चालू करें" दबाएँ।',
  'push.err.PERMISSION_DENIED':
    'सूचनाएँ ब्लॉक हैं। ब्राउज़र या फ़ोन की सेटिंग में अनुमति दें, फिर दोबारा कोशिश करें।',
  'push.err.PERMISSION_DISMISSED': 'आपने सूचनाओं की अनुमति नहीं दी। दोबारा कोशिश के लिए "चालू करें" दबाएँ।',
  'push.err.NO_SERVICE_WORKER':
    'अलर्ट के लिए Vedra Visit का इंस्टॉल किया हुआ ऐप चाहिए। यह बिल्ड उन्हें नहीं पा सकता।',
  'push.err.SUBSCRIBE_FAILED':
    'यह ब्राउज़र अलर्ट सेट नहीं कर सका। दोबारा कोशिश करें, या दूसरा ब्राउज़र इस्तेमाल करें।',
  'push.err.BAD_SUBSCRIPTION':
    'इस ब्राउज़र ने अधूरा जवाब दिया। दोबारा कोशिश करें, या दूसरा ब्राउज़र इस्तेमाल करें।',

  'met.mark': 'मुलाक़ात हो गई',
  'met.markedAt': '{time} पर मुलाक़ात हुई',
  'met.tag': 'होस्ट से मिले · {time}',
  'met.notYet': 'अभी नहीं मिले',
  'met.label': 'होस्ट से मुलाक़ात',
  'met.warning': 'होस्ट ने मुलाक़ात की पुष्टि नहीं की है',
  'met.warning.checkout': 'होस्ट ने मुलाक़ात की पुष्टि नहीं की थी।',
  'met.done': 'मुलाक़ात दर्ज हो गई। गेट पर दिख रहा है।',

  'error.UNDO_WINDOW_PASSED':
    'इस चेक-आउट को वापस लेने में बहुत देर हो गई। इसके बजाय विज़िटर को फिर से चेक-इन करें।',
  'error.PUSH_ENDPOINT_NOT_ALLOWED':
    'यह ब्राउज़र ऐसी पुश सेवा इस्तेमाल करता है जिसे सर्वर नहीं मानता। Chrome, Edge, Firefox या Safari आज़माएँ।',
  'error.PUSH_NOT_CONFIGURED': 'इस सर्वर पर अलर्ट सेट नहीं हैं, इसलिए फ़ोन पर कोई अलर्ट नहीं भेजा जा सका।',
  'error.PUSH_SUBSCRIPTION_NOT_FOUND': 'यह डिवाइस अलर्ट के लिए सेट नहीं था।',
  'error.NOTIFICATION_NOT_FOUND': 'वह सूचना अब मौजूद नहीं है।',
  'error.APPROVAL_NOT_YOURS':
    'यह अनुरोध अब आपके जवाब का इंतज़ार नहीं कर रहा। हो सकता है किसी और ने जवाब दे दिया हो।',
  'error.NOT_YOUR_VISIT': 'मुलाक़ात की पुष्टि सिर्फ़ वही होस्ट कर सकते हैं जिनसे विज़िटर मिलने आया है।',
  'error.HOST_MEET_DISABLED': 'इस साइट पर मुलाक़ात की पुष्टि बंद है।',
  'error.BADGE_SHARE_DISABLED': 'इस साइट पर विज़िटर पास शेयर करना बंद है।',
};
