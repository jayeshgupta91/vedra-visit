/**
 * @file i18n/screens.ts
 * @module web/i18n
 *
 * Registers the lazy "screens" label dictionaries (enScreens.ts) with the label resolver; the Hindi counterpart is loaded on demand by `loadLanguage`. This is a
 * side-effect module: importing it once is enough. `app/routes.tsx` imports it dynamically before
 * a lazy page renders (so it is a separate chunk, outside the guard home route's budget) and the
 * test setup imports it so component tests resolve the same labels.
 */
import { enScreens } from './enScreens';
import { registerLabels } from './labels';

registerLabels('en', enScreens);
