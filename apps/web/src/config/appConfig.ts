/**
 * @file config/appConfig.ts
 * @module web/config
 *
 * Static default of the tenant configuration snapshot the UI reads through `useConfig()`.
 * TODO(step-2): `ConfigProvider` replaces this with the real snapshot from `GET /config/snapshot`
 * (live-updated through SSE `config.changed`); the keys below are the ones step 1 needs and
 * will be defined in the shared config registry.
 */
import { createContext, useContext } from 'react';

/** The subset of tenant configuration used by the step-1 screens. */
export interface AppConfig {
  /** Shortest accepted employee PIN (the tenant PIN length is a setting, `auth.pinLength`). */
  pinMinLength: number;
  /** Longest accepted employee PIN. */
  pinMaxLength: number;
}

/** Defaults, equal to the registry defaults the API uses. */
export const DEFAULT_APP_CONFIG: AppConfig = {
  pinMinLength: 4,
  pinMaxLength: 8,
};

const ConfigContext = createContext<AppConfig>(DEFAULT_APP_CONFIG);

/** Context provider for the config snapshot (used by tests and by the step-2 provider). */
export const AppConfigProvider = ConfigContext.Provider;

/** Reads behaviour flags and limits from the config snapshot. Never hard-code them. */
export function useConfig(): AppConfig {
  return useContext(ConfigContext);
}
