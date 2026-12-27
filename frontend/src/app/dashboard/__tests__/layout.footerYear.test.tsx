/**
 * The dashboard footer's copyright line matches the public footer's: the year follows
 * the clock (it said "© 2025" in every year after it was written), and it names the
 * business as the site does (it said "dba Auto Author" until 27 Dec 2026).
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import DashboardLayout from '../layout';

jest.mock('next/navigation', () => ({ usePathname: () => '/dashboard' }));
jest.mock('@/components/auth/ProtectedRoute', () => ({
  ProtectedRoute: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/components/ui/user-button', () => ({ UserButton: () => null }));

beforeEach(() => {
  window.matchMedia = jest.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as never;
});

afterEach(() => {
  jest.useRealTimers();
});

function footerText(): string {
  render(
    <DashboardLayout>
      <p>The page</p>
    </DashboardLayout>
  );
  return screen.getByRole('contentinfo').textContent ?? '';
}

describe('the dashboard footer copyright line', () => {
  it.each([2026, 2031])('shows %i when the clock says it is %i', year => {
    jest.useFakeTimers({ now: new Date(`${year}-06-15T12:00:00Z`) });

    expect(footerText()).toContain(`© ${year} Noatak Enterprises, LLC, dba Bria Strategy Group`);
  });
});
