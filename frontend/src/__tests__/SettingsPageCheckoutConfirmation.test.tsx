import { act, fireEvent, render, screen } from '@testing-library/react';
import SettingsPage from '@/app/dashboard/settings/page';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '@/lib/constants/contact';
import { toast } from '@/lib/toast';

// Coming back from Stripe is a redirect anyone can type, so the page must not
// call it a payment. It re-reads the plan, for a limited time, until the webhook
// has changed it. Fake timers: the window is a minute long.

jest.mock('@/lib/auth-client', () => ({
  useSession: () => ({ data: { user: { email: 'a@b.com' } } }),
  authClient: {},
}));
jest.mock('next-themes', () => ({ useTheme: () => ({ setTheme: jest.fn(), theme: 'dark' }) }));
jest.mock('@/lib/toast', () => ({ toast: jest.fn() }));
const mockToast = toast as unknown as jest.Mock;

const mockAuthFetch = jest.fn();
jest.mock('@/hooks/useAuthFetch', () => ({ useAuthFetch: () => ({ authFetch: mockAuthFetch }) }));

type Profile = { plan: string; stripe_customer_id: string | null; preferences: object };
let readProfile: () => Promise<Profile>;
const profile = (plan: string): Profile => ({
  plan,
  stripe_customer_id: 'cus_1',
  preferences: { auto_save_interval: 7 },
});

const profileReads = () => mockAuthFetch.mock.calls.filter(([path]) => path === '/users/me').length;
const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const open = async (search: string) => {
  window.history.pushState({}, '', `/dashboard/settings${search}`);
  const view = render(<SettingsPage />);
  await advance(0);
  return view;
};
const upgradeButton = () => screen.queryByRole('button', { name: /upgrade to pro/i });

beforeEach(() => {
  jest.useFakeTimers();
  mockToast.mockClear();
  mockAuthFetch.mockReset();
  readProfile = () => Promise.resolve(profile('free'));
  mockAuthFetch.mockImplementation((path: string) => {
    if (path === '/users/me') return readProfile();
    if (path === '/billing/disclosure') {
      return Promise.resolve({ version: '1', text: 'Renewal terms', sha256: 'x', price_id: 'p' });
    }
    const quota = { daily: 50, monthly: 500 };
    return Promise.resolve({ free: quota, pro: quota });
  });
});
afterEach(() => {
  jest.useRealTimers();
});

describe('returning from Stripe checkout', () => {
  it('says it is confirming, claims no payment, and offers no second upgrade', async () => {
    await open('?checkout=success');

    expect(screen.getByRole('status')).toHaveTextContent(/confirming your subscription/i);
    expect(upgradeButton()).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: /i agree/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Free trial')).not.toBeInTheDocument();
    expect(mockToast).not.toHaveBeenCalled();
    expect(document.body).not.toHaveTextContent(/payment received/i);
    expect(window.location.search).toBe('');
  });

  it('shows Pro without a reload once the webhook has changed the plan, then stops reading', async () => {
    await open('?checkout=success');
    readProfile = () => Promise.resolve(profile('pro'));
    await advance(5_000);

    expect(screen.getByText(/you're on the pro plan/i)).toBeInTheDocument();
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: "You're on Pro" }));

    const reads = profileReads();
    await advance(120_000);
    expect(profileReads()).toBe(reads);
  });

  it('gives up after a minute, within the 20 reads a minute the API allows, and says so', async () => {
    await open('?checkout=success');
    await advance(60_000);

    expect(screen.getByRole('status')).toHaveTextContent(/haven't received confirmation/i);
    expect(upgradeButton()).not.toBeInTheDocument();
    const reads = profileReads();
    expect(reads).toBeGreaterThan(5);
    expect(reads).toBeLessThan(16);

    await advance(120_000);
    expect(profileReads()).toBe(reads);
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('gives someone still unconfirmed a way to reach support, and only them', async () => {
    const supportLink = () => screen.queryByRole('link', { name: SUPPORT_EMAIL });
    await open('?checkout=success');
    expect(supportLink()).not.toBeInTheDocument();

    await advance(60_000);
    expect(supportLink()).toHaveAttribute('href', SUPPORT_MAILTO);
    // Inside the status, so a screen reader hears it with the news.
    const status = screen.getByRole('status');
    expect(status).toContainElement(supportLink());
    // We don't know whether they paid, so it must not say that the payment failed.
    expect(status).toHaveTextContent(/please don't pay again/i);
    expect(status).not.toHaveTextContent(/fail|declin|unsuccessful|try again/i);

    fireEvent.click(screen.getByRole('button', { name: /check again/i }));
    expect(supportLink()).not.toBeInTheDocument();
  });

  it('checks again when asked', async () => {
    await open('?checkout=success');
    await advance(60_000);
    readProfile = () => Promise.resolve(profile('pro'));

    fireEvent.click(screen.getByRole('button', { name: /check again/i }));
    await advance(0);

    expect(screen.getByText(/you're on the pro plan/i)).toBeInTheDocument();
  });

  it('keeps checking after a failed read', async () => {
    await open('?checkout=success');
    readProfile = () => Promise.reject(new Error('offline'));
    await advance(5_000);
    expect(screen.getByRole('status')).toHaveTextContent(/confirming your subscription/i);

    readProfile = () => Promise.resolve(profile('pro'));
    await advance(5_000);
    expect(screen.getByText(/you're on the pro plan/i)).toBeInTheDocument();
  });

  it('gives up on time even when a read never answers, and ignores its late answer', async () => {
    let answer: (p: Profile) => void = () => undefined;
    await open('?checkout=success');
    readProfile = () => new Promise((resolve) => (answer = resolve));
    await advance(60_000);
    expect(screen.getByRole('status')).toHaveTextContent(/haven't received confirmation/i);

    await act(async () => answer(profile('pro')));
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('stops when the page is left', async () => {
    const { unmount } = await open('?checkout=success');
    unmount();
    const reads = profileReads();
    await advance(120_000);
    expect(profileReads()).toBe(reads);
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('leaves unsaved preferences alone while it checks', async () => {
    await open('?checkout=success');
    fireEvent.mouseDown(screen.getByRole('tab', { name: /writing/i }));
    const interval = screen.getByLabelText(/auto-save interval/i);
    fireEvent.change(interval, { target: { value: '12' } });
    await advance(10_000);
    expect(screen.getByLabelText(/auto-save interval/i)).toHaveValue(12);
  });

  it.each(['?checkout=cancel', '?tab=billing'])('does not check on %s, and still offers the upgrade', async (search) => {
    await open(search);
    await advance(60_000);
    expect(profileReads()).toBe(1);
    expect(upgradeButton()).toBeInTheDocument();
  });
});
