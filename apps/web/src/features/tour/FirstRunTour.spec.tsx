/**
 * @file features/tour/FirstRunTour.spec.tsx
 * @module web/features/tour
 *
 * The first-run "Getting started" tour: shown once per user and area on the area's home page,
 * stepped with Next / Got it, remembered when skipped or finished (so it does not return), not
 * shown on other pages or to a user who already saw it, steps for screens the user may not open
 * are left out, and nothing personal is stored (a user id and the value 1).
 */
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { FirstRunTour } from './FirstRunTour';
import { isTourDone } from './tourStore';

const guardUi = <FirstRunTour area="guard" homePaths={['/guard']} />;
const guard = () => userOf('GUARD', MOCK_IDS.guard);

// TourBody is lazy-loaded (React.lazy). Its first import loads and transforms antd's Tour, which
// took longer than findBy's 10 s wait (asyncUtilTimeout, src/test/setup.ts) when the machine was
// busy: the first test failed in about 1 full-suite run in 4 (2026-12-22). Load it once up front,
// so the tests measure the tour and not the module transform; React.lazy then resolves from the
// module cache. The import alone took over 10 s (the default hook limit) with two suites running
// at once, so the hook gets a limit of its own.
beforeAll(async () => {
  await import('./TourBody');
}, 60_000);
beforeEach(() => localStorage.clear());
afterEach(resetTestApi);

describe('FirstRunTour', () => {
  it('walks a guard through the daily screens and remembers that it was finished', async () => {
    renderWithUser(guardUi, guard(), '/guard');
    expect(await screen.findByText('Welcome to Vedra Visit')).toBeInTheDocument();
    expect(screen.getByText('Step 1 of 4')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Check a visitor in')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Who is inside')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(isTourDone(MOCK_IDS.guard, 'guard')).toBe(true);
  });

  it('can be skipped, and then never comes back for that user', async () => {
    const view = renderWithUser(guardUi, guard(), '/guard');
    await userEvent.click(await screen.findByRole('button', { name: 'Skip tour' }));
    expect(isTourDone(MOCK_IDS.guard, 'guard')).toBe(true);
    view.unmount();
    renderWithUser(guardUi, guard(), '/guard');
    expect(screen.queryByText('Welcome to Vedra Visit')).toBeNull();
  });

  it('stores only a flag keyed by the user id, no personal data', async () => {
    renderWithUser(guardUi, guard(), '/guard');
    await userEvent.click(await screen.findByRole('button', { name: 'Skip tour' }));
    const entries = Object.entries(localStorage).filter(([k]) => k.startsWith('eg.tour'));
    expect(entries).toEqual([[`eg.tour.v1.${MOCK_IDS.guard}.guard`, '1']]);
  });

  it('is not shown away from the area home page', () => {
    renderWithUser(guardUi, guard(), '/guard/check-in');
    expect(screen.queryByText('Welcome to Vedra Visit')).toBeNull();
  });

  it('leaves out steps for screens the user may not open', async () => {
    renderWithUser(
      guardUi,
      userOf('GUARD', MOCK_IDS.guard, ['visit.checkin', 'visit.checkout']),
      '/guard',
    );
    expect(await screen.findByText('Step 1 of 3')).toBeInTheDocument();
  });

  it('gives each user their own tour on a shared device', async () => {
    const view = renderWithUser(guardUi, guard(), '/guard');
    await userEvent.click(await screen.findByRole('button', { name: 'Skip tour' }));
    view.unmount();
    renderWithUser(guardUi, userOf('GUARD', '00000000-0000-4000-8000-0000000000ff'), '/guard');
    expect(await screen.findByText('Welcome to Vedra Visit')).toBeInTheDocument();
  });
});
