/**
 * @file components/VisitorMobile.spec.tsx
 * @module web/components
 *
 * ADR-049 display rule: the full number (a `tel:` link) when the API sent `mobile`, otherwise the
 * masked number as plain text (guards never receive `mobile`).
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { visitorMobileText } from '@/lib/visitorMobile';
import { VisitorMobile } from './VisitorMobile';

describe('VisitorMobile', () => {
  it('shows the full number as a tel: link when the API sent it', () => {
    render(<VisitorMobile visitor={{ mobile: '9876543210', mobileMasked: '98xxxxxx10' }} />);
    const link = screen.getByRole('link', { name: '9876543210' });
    expect(link).toHaveAttribute('href', 'tel:9876543210');
    expect(screen.queryByText('98xxxxxx10')).not.toBeInTheDocument();
  });

  it('falls back to the masked number, not a link, without the full one', () => {
    render(<VisitorMobile visitor={{ mobileMasked: '98xxxxxx10' }} />);
    expect(screen.getByText('98xxxxxx10')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('picks the text to show', () => {
    expect(visitorMobileText({ mobile: '9876543210', mobileMasked: '98xxxxxx10' })).toBe(
      '9876543210',
    );
    expect(visitorMobileText({ mobileMasked: '98xxxxxx10' })).toBe('98xxxxxx10');
  });
});
