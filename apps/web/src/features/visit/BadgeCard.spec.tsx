/**
 * @file features/visit/BadgeCard.spec.tsx
 * @module web/features/visit
 *
 * The printed visitor pass shows the check-in time, and blank signature lines for the visitor
 * and the employee when `badge.signatureLines` is on (the default); an admin can turn them off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import type { BadgeBlock, VisitSummary } from '@entrygate/shared';
import '@/i18n/screens';
import { formatTime } from '@/lib/format';
import { AppConfigProvider, DEFAULT_APP_CONFIG } from '@/config/appConfig';
import { MOCK_IDS, renderWithUser, resetTestApi, userOf } from '@/test/renderWithUser';
import { BadgeCard, type BadgeCardProps } from './BadgeCard';
import { FALLBACK_TEMPLATE } from './passLayout';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const VISIT: VisitSummary = {
  id: id(1),
  status: 'CHECKED_IN',
  badgeNo: 'HQ-261219-0007',
  qrToken: 'token',
  visitor: { id: id(2), fullName: 'Asha Verma', mobileMasked: '98•••••210', photoFileId: null },
  visitorType: { id: id(3), code: 'VISITOR', name: 'Visitor', color: '#1d4ed8' },
  host: { id: id(4), name: 'Rohan Mehta', department: 'Engineering' },
  purpose: 'Meeting',
  gateIn: null,
  gateOut: null,
  createdAt: '2026-12-19T09:00:00.000Z',
  checkInAt: '2026-12-19T09:00:00.000Z',
  checkOutAt: null,
  expectedOutAt: '2026-12-19T17:00:00.000Z',
  overstay: false,
  approvalRequestedAt: null,
};

function renderBadge(
  signatureLines: boolean,
  visit: BadgeCardProps['visit'] = VISIT,
  template: BadgeCardProps['template'] = FALLBACK_TEMPLATE,
) {
  return renderWithUser(
    <AppConfigProvider value={{ ...DEFAULT_APP_CONFIG, badgeSignatureLines: signatureLines }}>
      <BadgeCard visit={visit} orgName="Demo Corp" template={template} />
    </AppConfigProvider>,
    userOf('GUARD', MOCK_IDS.guard),
  );
}

afterEach(() => resetTestApi());

describe('BadgeCard safety instructions (ADR-073)', () => {
  it('prints them with every copy, and leaves the pass alone when there are none', () => {
    const { container, unmount } = renderBadge(false);
    expect(container.querySelector('.eg-instructions, .eg-sheet-pass')).toBeNull();
    unmount();
    const on = renderWithUser(
      <AppConfigProvider value={{ ...DEFAULT_APP_CONFIG, passInstructions: ['No smoking'] }}>
        <BadgeCard
          visit={VISIT}
          orgName="Demo Corp"
          template={{ ...FALLBACK_TEMPLATE, copies: 2 }}
        />
      </AppConfigProvider>,
      userOf('GUARD', MOCK_IDS.guard),
    );
    expect(on.container.querySelectorAll('.eg-instructions')).toHaveLength(2);
    expect(on.container.querySelector('.eg-instructions')).toHaveTextContent(
      'Safety instructionsNo smoking',
    );
  });

  it('keeps the text of every rule, with a sign or its number', () => {
    const rules = ['No smoking', 'Wear a helmet', 'Phones are allowed in the lobby'];
    const { container } = renderWithUser(
      <AppConfigProvider value={{ ...DEFAULT_APP_CONFIG, passInstructions: rules }}>
        <BadgeCard visit={VISIT} orgName="Demo Corp" template={FALLBACK_TEMPLATE} />
      </AppConfigProvider>,
      userOf('GUARD', MOCK_IDS.guard),
    );
    const items = [...container.querySelectorAll('.eg-instructions li')];
    expect(items.map((li) => li.querySelector('span')?.textContent)).toEqual(rules);
    expect(items.map((li) => li.querySelector('svg')?.getAttribute('data-sign'))).toEqual([
      'prohibited smoking',
      'required helmet',
      'number',
    ]);
    expect(items[2]?.querySelector('svg')).toHaveTextContent('3');
  });
});

describe('BadgeCard mobile number (ADR-072)', () => {
  it('is masked unless the server sends another text, and can be left out', () => {
    const { unmount } = renderBadge(false);
    expect(screen.getByText('98•••••210')).toBeInTheDocument();
    unmount();
    const full = renderBadge(false, { ...VISIT, passMobile: '9876543210' });
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    expect(screen.queryByText('98•••••210')).toBeNull();
    full.unmount();
    renderBadge(false, { ...VISIT, passMobile: null });
    expect(screen.queryByText(/^98/)).toBeNull();
    expect(screen.getByText('Asha Verma')).toBeInTheDocument();
  });
});

describe('BadgeCard template (ADR-066)', () => {
  const design = (
    blocks: BadgeBlock[],
    rest: Partial<BadgeCardProps['template']> = {},
  ): BadgeCardProps['template'] => ({
    ...FALLBACK_TEMPLATE,
    ...rest,
    definition: { blocks },
  });

  it('shows only the designed blocks, in their order, with the visitor’s company', () => {
    const visit = { ...VISIT, customData: { firm: 'Acme Ltd' } };
    renderBadge(
      false,
      visit,
      design([
        { type: 'TEXT', text: 'Escort needed' },
        { type: 'NAME', size: 'L' },
        { type: 'COMPANY', field: 'firm' },
      ]),
    );
    const pass = screen.getByRole('article');
    expect(pass).toHaveTextContent(/^Escort needed.*Asha Verma.*Acme Ltd$/);
    expect(screen.getByText('Asha Verma')).toHaveStyle({ fontSize: '32.5px' });
    expect(screen.queryByText('Rohan Mehta')).toBeNull();
    expect(screen.queryByText('Valid until')).toBeNull();
  });

  it('uses the colours, paper and copies of the template', () => {
    const { container } = renderBadge(false, VISIT, {
      paper: 'THERMAL_58',
      copies: 3,
      definition: {
        blocks: [{ type: 'TYPE_BAND' }, { type: 'NAME' }],
        colors: { background: '#fff7e6', accent: '#00aa55' },
      },
    });
    expect(container.querySelectorAll('article')).toHaveLength(3);
    expect(container.querySelectorAll('.eg-pass--copy')).toHaveLength(2);
    expect(container.querySelector('style')?.textContent).toContain('size: 58mm');
    expect(container.querySelector('article')).toHaveStyle({ background: '#fff7e6' });
    expect(container.querySelector('header')).toHaveStyle({ background: '#00aa55' });
  });
});

describe('BadgeCard identity', () => {
  it('leaves "Valid until" out for a visit without a maximum stay', () => {
    renderBadge(true, { ...VISIT, expectedOutAt: null });
    expect(screen.queryByText('Valid until')).toBeNull();
    expect(screen.queryByText('No time limit')).toBeNull();
    expect(screen.getByText('HQ-261219-0007')).toBeInTheDocument();
  });

  it('shows the visitor, host, badge number and valid-until', () => {
    renderBadge(true);
    expect(screen.getByText('Asha Verma')).toBeInTheDocument();
    expect(screen.getByText('Rohan Mehta')).toBeInTheDocument();
    expect(screen.getByText('Engineering')).toBeInTheDocument();
    expect(screen.getByText('HQ-261219-0007')).toBeInTheDocument();
    expect(screen.getByText('Valid until')).toBeInTheDocument();
    expect(screen.getByText('Visitor')).toBeInTheDocument();
  });
});

describe('BadgeCard in time', () => {
  it('prints the check-in time', () => {
    renderBadge(true);
    expect(screen.getByText('In time')).toBeInTheDocument();
    expect(screen.getByText(formatTime(VISIT.checkInAt))).toBeInTheDocument();
  });
});

describe('BadgeCard signature lines', () => {
  it('prints visitor and employee signature lines by default', () => {
    renderBadge(true);
    expect(screen.getByTestId('badge-signatures')).toBeInTheDocument();
    expect(screen.getByText("Visitor's signature")).toBeInTheDocument();
    expect(screen.getByText("Employee's signature")).toBeInTheDocument();
  });

  it('leaves them out when the setting is off', () => {
    renderBadge(false);
    expect(screen.queryByTestId('badge-signatures')).toBeNull();
  });
});
