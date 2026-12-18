/**
 * @file config/queryKeys.ts
 * @module web/config
 *
 * TanStack Query key roots of the configuration screens, in one place so the live stream
 * (`live/LiveSync.tsx`) can invalidate them without importing the screens.
 */

/** Root key of the config snapshot query (`config/ConfigSync.tsx`). */
export const SNAPSHOT_QUERY_KEY = ['config', 'snapshot'] as const;

/** Root key of every Config Studio query (`api/configStudio.ts`); an admin edit or a `config.changed` event refreshes them all. */
export const STUDIO_QUERY_KEY = ['studio'] as const;
