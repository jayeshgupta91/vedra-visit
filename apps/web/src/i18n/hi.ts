/**
 * @file i18n/hi.ts
 * @module web/i18n
 *
 * Hindi label dictionary (skeleton). Only a starter set is translated; any key missing here
 * falls back to English (`en.ts`), so the app is always fully usable. Translations need review
 * by a native speaker before the demo (SYSTEM_DESIGN §9.1 "Localised").
 * TODO(step-6): complete this dictionary and manage translations in "Labels & languages".
 */
import type { LabelDictionary } from './en';

/** Hindi labels. Partial on purpose: missing keys fall back to English. */
export const hi: LabelDictionary = {
  'common.loading': 'लोड हो रहा है…',
  'common.retry': 'फिर कोशिश करें',
  'common.back': 'वापस',
  'common.cancel': 'रद्द करें',
  'common.close': 'बंद करें',
  'common.logout': 'लॉग आउट',
  'error.INVALID_CREDENTIALS.login': 'ईमेल या पासवर्ड सही नहीं है। जाँचकर फिर कोशिश करें।',
  'error.INVALID_CREDENTIALS.pin': 'कर्मचारी कोड या पिन सही नहीं है। जाँचकर फिर कोशिश करें।',
  'error.ACCOUNT_LOCKED':
    'बहुत ज़्यादा गलत कोशिशों के कारण खाता कुछ समय के लिए बंद है। कुछ मिनट रुकें या अपने एडमिन से संपर्क करें।',
  'error.ACCOUNT_AMBIGUOUS':
    'यह ईमेल एक से अधिक संगठनों में है। नीचे अपना संगठन कोड दर्ज करें और फिर से लॉग इन करें।',
  'error.RATE_LIMITED': 'बहुत ज़्यादा कोशिशें। एक मिनट रुककर फिर कोशिश करें।',
  'error.NETWORK_ERROR': 'सर्वर से संपर्क नहीं हो पा रहा। अपना इंटरनेट जाँचें और फिर कोशिश करें।',
  'login.title': 'स्वागत है',
  'login.subtitle': 'आगे बढ़ने के लिए लॉग इन करें',
  'login.tab.staff': 'स्टाफ लॉगिन',
  'login.tab.pin': 'कर्मचारी पिन',
  'login.email': 'ईमेल',
  'login.password': 'पासवर्ड',
  'login.submit': 'लॉग इन',
  'login.tenant': 'संगठन कोड',
  'login.employeeCode': 'कर्मचारी कोड',
  'login.pin': 'पिन',
  'login.pin.enter': 'अपना पिन दर्ज करें',
  'login.pin.submit': 'लॉग इन',
  'nav.guard.checkIn': 'चेक-इन',
  'nav.guard.checkOut': 'चेक-आउट',
  'nav.guard.inside': 'अभी अंदर',
  'nav.guard.log': 'आज का लॉग',
  'nav.host.visitors': 'मेरे आगंतुक',
  'nav.host.approvals': 'अनुमोदन',
  'nav.host.settings': 'सेटिंग्स',
  'nav.admin.dashboard': 'डैशबोर्ड',
  'nav.admin.users': 'उपयोगकर्ता',
  'nav.admin.reports': 'रिपोर्ट',
  'nav.admin.audit': 'ऑडिट',
  'guard.home.title': 'आप क्या करना चाहेंगे?',
  'prefs.theme': 'डिस्प्ले',
  'prefs.language': 'भाषा',
  'pwa.install': 'ऐप इंस्टॉल करें',
  'pwa.update.text': 'नया संस्करण उपलब्ध है।',
  'pwa.update.reload': 'रीलोड',
  'pwa.offline': 'आप ऑफ़लाइन हैं। कनेक्शन वापस आने तक कुछ चीज़ें काम नहीं करेंगी।',
};
