/**
 * @file i18n/hiRegistry.ts
 * @module web/i18n
 *
 * Hindi names of the configuration registry keys shown on the generated settings page of Config
 * Studio (`config.<key>.label`, the `labelKey` of each registry entry). The English names and the
 * longer help texts live in the registry itself (packages/shared); a tenant can rename any of them
 * through the label overrides. Loaded together with the other Hindi dictionaries by
 * `loadLanguage('hi')`, so it never reaches the guard route's first download.
 */
export const hiRegistry: Readonly<Record<string, string>> = {
  'config.visit.requiresApproval.label': 'होस्ट की मंज़ूरी ज़रूरी',
  'config.visit.photoRequired.label': 'विज़िटर की फ़ोटो ज़रूरी',
  'config.visit.maxDurationMinutes.label': 'विज़िट की अधिकतम अवधि',
  'config.visit.overstayGraceMinutes.label': 'ज़्यादा रुकने की छूट',
  'config.visit.hostConfirmsMeeting.label': 'होस्ट मुलाक़ात की पुष्टि करें ("होस्ट से मिले")',
  'config.visit.checkoutUndoSeconds.label': 'चेक-आउट वापस करने का समय',
  'config.visit.expirePendingAtDayEnd.label': 'दिन के अंत में अनुत्तरित अनुरोध बंद करें',
  'config.visit.offlineCheckoutMaxHours.label': 'ऑफ़लाइन चेक-आउट कितने घंटे तक मान्य',
  'config.visitor.identifier.label': 'विज़िटर पहचान',
  'config.approval.callHostAfterSeconds.label': '"होस्ट को कॉल करें" कब दिखे',
  'config.approval.policyId.label': 'मंज़ूरी नीति',
  'config.approval.fallbackApprover.label': 'वैकल्पिक मंज़ूरीकर्ता',
  'config.approval.defaultTimeoutMinutes.label': 'होस्ट के जवाब का समय (नीति के बिना)',
  'config.badge.numberFormat.label': 'बैज नंबर का फ़ॉर्मैट',
  'config.badge.mobileDisplay.label': 'विज़िटर पास पर मोबाइल नंबर',
  'config.badge.instructionsEnabled.label': 'पास के साथ सुरक्षा निर्देश',
  'config.badge.instructions.label': 'सुरक्षा निर्देशों का टेक्स्ट',
  'config.live.sseEnabled.label': 'स्क्रीन का तुरंत अपडेट',
  'config.live.pollSeconds.label': 'रिफ़्रेश अंतराल',
  'config.auth.lockout.maxAttempts.label': 'कितने गलत पासवर्ड के बाद साइन-इन धीमा हो',
  'config.auth.lockout.maxDelayMinutes.label': 'दो कोशिशों के बीच सबसे लंबा इंतज़ार',
  'config.auth.sessionDays.label': 'साइन-इन कितने दिन रहे',
  'config.auth.sessionMaxDays.label': 'ज़्यादा से ज़्यादा कितने दिन बाद फिर साइन-इन',
  'config.auth.password.minLength.label': 'पासवर्ड की न्यूनतम लंबाई',
  'config.retention.imageDays.label': 'विज़िटर फ़ोटो कितने दिन रखें',
  'config.retention.visitAnonymiseDays.label': 'विज़िट कितने दिन बाद गुमनाम करें',
  'config.audit.retentionDays.label': 'ऑडिट रिकॉर्ड कितने दिन रखें',
  'config.notify.retentionDays.label': 'ऐप नोटिफ़िकेशन कितने दिन रखें',
  'config.branding.appName.label': 'ऐप का नाम',
  'config.branding.logoUrl.label': 'लोगो',
  'config.branding.primaryColor.label': 'ब्रांड का रंग',
  'config.branding.shortName.label': 'ऐप का छोटा नाम',
  'config.branding.backgroundColor.label': 'ऐप शुरू होने की स्क्रीन का रंग',
  'config.i18n.defaultLocale.label': 'डिफ़ॉल्ट भाषा',
  'config.i18n.enabledLocales.label': 'उपलब्ध भाषाएँ',
  'config.i18n.timeFormat.label': 'समय का फ़ॉर्मैट',
  'config.pwa.guardAutoUpdateIdleMinutes.label': 'निष्क्रिय होने पर ऐप का ऑटो-अपडेट',
  'config.maintenance.nightlyHour.label': 'रात के रखरखाव का समय',
  'config.integrations.webhookSigningSecret.label': 'वेबहुक साइनिंग सीक्रेट',
};
