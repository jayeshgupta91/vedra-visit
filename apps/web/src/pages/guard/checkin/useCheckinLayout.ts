/**
 * @file pages/guard/checkin/useCheckinLayout.ts
 * @module web/pages/guard/checkin
 *
 * Breakpoints and size constants of the guard check-in layout, shared by the FlowRunner, the steps,
 * the photo capture and the summary card. Kept apart from the components so Fast Refresh works.
 * Breakpoints reuse `lib/useMediaQuery` (app-wide 768 / 992 px) and the antd xl 1200 px, no new system.
 */
import { useIsCompact, useIsMobile, useMediaQuery } from '@/lib/useMediaQuery';

/** Content cap on large monitors: past this the lines are too long to scan at a gate desk. */
export const CHECKIN_MAX_WIDTH = 1240;

/** Width of the summary card in the side pane. */
export const SUMMARY_WIDTH = 320;

/** What {@link useCheckinLayout} reports. */
export interface CheckinLayout {
  /** Phone: keep the original single-column layout. */
  mobile: boolean;
  /** Tablet / desktop (>= 768 px): forms use two columns, steps use the extra width. */
  wide: boolean;
  /** >= 992 px (landscape tablet, desktop): side-by-side panes inside a step. */
  landscape: boolean;
  /** >= 1200 px: room for the summary card beside the step content (a strip above it below that). */
  sidePane: boolean;
}

/** Ant Design `xl` (1200 px). */
const SIDE_PANE_QUERY = '(min-width: 1200px)';

/**
 * The check-in breakpoints. Why 768 / 992 / 1200: the app-wide antd `md` / `lg` / `xl` breakpoints.
 * A 10-inch tablet is 768 px in portrait (one wide column) and 1024 px in landscape, where the
 * step itself is split in two (host | purpose, camera | buttons). The summary card needs a third
 * column, which only fits comfortably from 1200 px; between 768 and 1199 px it is a slim strip.
 */
export function useCheckinLayout(): CheckinLayout {
  const mobile = useIsMobile();
  const compact = useIsCompact();
  const sidePane = useMediaQuery(SIDE_PANE_QUERY);
  return { mobile, wide: !mobile, landscape: !compact, sidePane };
}
