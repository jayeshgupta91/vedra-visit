/**
 * @file features/tour/TourBody.tsx
 * @module web/features/tour
 *
 * The tour itself (Ant Design `Tour`, already part of antd, no new dependency): a short, dismissible
 * "Getting started" walk through the three or four places a user of that area needs first.
 *   - guard: Check in, Check out, Inside now;
 *   - host: Approvals and "turn on notifications later" (Settings);
 *   - admin: Config Studio, Users, Reports.
 * Each step points at the real navigation link (found in the page by its `href`); when it is not
 * on screen (e.g. the admin menu is a closed drawer on a phone) the step is simply shown centred.
 * Steps for screens the user may not open are skipped. Finishing, "Skip tour" and the close button
 * all remember the dismissal (tourStore.ts). Text via `useLabels` (English and Hindi).
 * This is a default-export lazy chunk, loaded by `FirstRunTour` only when a tour is due.
 */
import { useEffect, useState } from 'react';
import { Button, Tour, type TourStepProps } from 'antd';
import type { Permission } from '@entrygate/shared';
import { hasPermission, useAuth } from '@/auth/authContext';
import type { LabelKey } from '@/i18n/en';
import { useLabels } from '@/i18n/labels';
import { markTourDone, type TourArea } from './tourStore';
// The tour texts live in the lazy screens dictionary, which the guard home route does not load.
import '@/i18n/screens';

/** One step: which link it points at, its text, and the permission needed to see that screen. */
interface StepDef {
  /** The path of the navigation link to highlight; omit for a centred welcome card. */
  href?: string;
  title: LabelKey;
  text: LabelKey;
  permission?: Permission;
}

const STEPS: Record<TourArea, readonly StepDef[]> = {
  guard: [
    { title: 'tour.guard.welcome.title', text: 'tour.guard.welcome.text' },
    {
      href: '/guard/check-in',
      title: 'tour.guard.checkIn.title',
      text: 'tour.guard.checkIn.text',
      permission: 'visit.checkin',
    },
    {
      href: '/guard/check-out',
      title: 'tour.guard.checkOut.title',
      text: 'tour.guard.checkOut.text',
      permission: 'visit.checkout',
    },
    {
      href: '/guard/inside',
      title: 'tour.guard.inside.title',
      text: 'tour.guard.inside.text',
      permission: 'visit.view',
    },
  ],
  host: [
    { title: 'tour.host.welcome.title', text: 'tour.host.welcome.text' },
    {
      href: '/host/approvals',
      title: 'tour.host.approvals.title',
      text: 'tour.host.approvals.text',
      permission: 'approval.decide',
    },
    { href: '/host/settings', title: 'tour.host.settings.title', text: 'tour.host.settings.text' },
  ],
  admin: [
    { title: 'tour.admin.welcome.title', text: 'tour.admin.welcome.text' },
    {
      href: '/admin/config',
      title: 'tour.admin.config.title',
      text: 'tour.admin.config.text',
      permission: 'config.manage',
    },
    {
      href: '/admin/users',
      title: 'tour.admin.users.title',
      text: 'tour.admin.users.text',
      permission: 'user.manage',
    },
    {
      href: '/admin/reports',
      title: 'tour.admin.reports.title',
      text: 'tour.admin.reports.text',
      permission: 'report.view',
    },
  ],
};

/** Finds the visible navigation link of a path, or null (the step is then centred). */
function linkTo(href: string): HTMLElement | null {
  const candidates = document.querySelectorAll<HTMLElement>(`a[href="${href}"]`);
  return [...candidates].find((el) => el.offsetParent !== null) ?? null;
}

/** Props of {@link TourBody}. */
export interface TourBodyProps {
  area: TourArea;
  userId: string;
}

/**
 * The open tour of an area. Remembers dismissal on every way out.
 *
 * @param props - See {@link TourBodyProps}.
 */
export default function TourBody({ area, userId }: TourBodyProps) {
  const t = useLabels();
  const { user } = useAuth();
  const [open, setOpen] = useState(true);
  const [current, setCurrent] = useState(0);

  const defs = STEPS[area].filter((s) => !s.permission || hasPermission(user, s.permission));
  // Saved as seen however the tour goes away, not only on Skip/Done/close: leaving the page while
  // it is open (a menu link, logging out, a reload or closing the app) never saved it before, so
  // the tour kept coming back. Unmount covers navigation; `pagehide` covers reload and close.
  useEffect(() => {
    const save = () => markTourDone(userId, area);
    window.addEventListener('pagehide', save);
    return () => {
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [userId, area]);
  const finish = () => {
    markTourDone(userId, area);
    setOpen(false);
  };

  const steps: TourStepProps[] = defs.map((def, index) => {
    const last = index === defs.length - 1;
    return {
      title: t(def.title),
      description: t(def.text),
      target: def.href ? linkTo(def.href) : null,
      nextButtonProps: { children: last ? t('tour.done') : t('tour.next') },
      prevButtonProps: { children: t('tour.prev') },
    };
  });
  if (steps.length === 0) return null;

  return (
    <Tour
      open={open}
      current={current}
      onChange={setCurrent}
      onClose={finish}
      onFinish={finish}
      steps={steps}
      indicatorsRender={(cur, total) => <span>{t('tour.step', { n: cur + 1, total })}</span>}
      actionsRender={(origin) => (
        <>
          <Button style={{ marginInlineEnd: 8 }} onClick={finish}>
            {t('tour.skip')}
          </Button>
          {origin}
        </>
      )}
    />
  );
}
