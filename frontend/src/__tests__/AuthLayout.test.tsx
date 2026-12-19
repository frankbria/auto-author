import { render, screen, within } from '@testing-library/react';
import { useSelectedLayoutSegment } from 'next/navigation';
import AuthLayout from '@/app/auth/layout';

// #1386: sign-up is where every "Start free trial" button lands, so it wears the
// landing page's header and colours. The other auth pages keep the app's look.

jest.mock('next/navigation', () => ({ useSelectedLayoutSegment: jest.fn() }));

jest.mock('@/lib/auth-client', () => ({
  useSession: jest.fn().mockReturnValue({ data: null, isPending: false, error: null }),
  authClient: { signOut: jest.fn() },
}));

function renderAt(segment: string) {
  (useSelectedLayoutSegment as jest.Mock).mockReturnValue(segment);
  return render(<AuthLayout><p>form</p></AuthLayout>);
}

describe('auth layout', () => {
  it('gives sign-up the brand and a way back to home and pricing', () => {
    const { container } = renderAt('sign-up');
    const header = screen.getByRole('banner');
    expect(within(header).getByRole('link', { name: 'Auto Author' })).toHaveAttribute('href', '/');
    expect(within(header).getByRole('link', { name: 'Pricing' })).toHaveAttribute('href', '/pricing');
    expect(within(header).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/auth/sign-in');
    expect(container.firstElementChild).toHaveClass('marketing');
  });

  it('does not offer sign-up a button to the page it is already on', () => {
    renderAt('sign-up');
    expect(screen.queryByRole('link', { name: 'Start free trial' })).not.toBeInTheDocument();
  });

  it('leaves the other auth pages as they were', () => {
    const { container } = renderAt('sign-in');
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(container.querySelector('.marketing')).toBeNull();
  });

  it.each(['sign-up', 'sign-in'])('keeps one main landmark for the skip link on %s', (segment) => {
    renderAt(segment);
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main-content');
    expect(main).toHaveTextContent('form');
    expect(within(main).queryByRole('banner')).not.toBeInTheDocument();
  });
});
