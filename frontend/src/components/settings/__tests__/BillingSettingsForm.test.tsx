import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import BillingSettingsForm from '../BillingSettingsForm';
import { toast } from '@/lib/toast';

// jsdom 26 (jest 30) defines window.location as non-configurable and gives
// Location no `href` setter, so the old Object.defineProperty(window,'location')
// stub throws "Cannot redefine property: location". Navigation now goes through
// @/lib/navigation, which is mockable. Same assertions, real seam.
jest.mock('@/lib/navigation', () => ({
  navigateTo: jest.fn(),
  reloadPage: jest.fn(),
}));

import { navigateTo } from '@/lib/navigation';
const mockNavigateTo = navigateTo as jest.MockedFunction<typeof navigateTo>;

jest.mock('@/lib/toast', () => ({
  toast: Object.assign(jest.fn(), {
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    info: jest.fn(),
  }),
}));
const mockToast = toast as unknown as jest.Mock;

const mockStartCheckout = jest.fn();
const mockOpenBillingPortal = jest.fn();
const mockGetPlanQuotas = jest.fn();
const mockGetRenewalDisclosure = jest.fn();
jest.mock('@/hooks/useBillingApi', () => ({
  useBillingApi: () => ({
    startCheckout: mockStartCheckout,
    openBillingPortal: mockOpenBillingPortal,
    getPlanQuotas: mockGetPlanQuotas,
    getRenewalDisclosure: mockGetRenewalDisclosure,
  }),
}));

const DISCLOSURE = {
  version: '2026-10-02',
  text:
    'Auto Author Pro is $12.00 per month, charged to your payment method today and again at the ' +
    'start of each billing period. Your subscription renews automatically until you cancel. ' +
    'Cancel anytime in Auto Author under Settings → Billing → Manage billing.',
  sha256: 'sha-current',
  price_id: 'price_pro',
};

/** Tick the auto-renewal consent box once the disclosure has loaded. */
const agree = async () => fireEvent.click(await screen.findByRole('checkbox', { name: /i agree/i }));

const QUOTAS = {
  free: { daily: null, monthly: null, total: 30, draft_chapters: 1, export: false },
  pro: { daily: 50, monthly: 500, total: null, draft_chapters: null, export: true },
};

describe('BillingSettingsForm', () => {
  beforeEach(() => {
    mockToast.mockClear();
    mockStartCheckout.mockReset();
    mockOpenBillingPortal.mockReset();
    mockGetPlanQuotas.mockReset();
    mockGetPlanQuotas.mockResolvedValue(QUOTAS);
    mockGetRenewalDisclosure.mockReset();
    mockGetRenewalDisclosure.mockResolvedValue(DISCLOSURE);
  });

  // --- What the card statement shows (owner's decision, 27 Dec 2026) ---
  it('says what the card statement shows next to the Upgrade button, outside the terms', async () => {
    mockGetRenewalDisclosure.mockResolvedValue({ ...DISCLOSURE, card_statement: 'LINK.COM* AUTO AUTHOR' });
    render(<BillingSettingsForm plan="free" />);

    const line = await screen.findByText('Appears on your card statement as LINK.COM* AUTO AUTHOR.');
    expect(screen.getByRole('button', { name: /upgrade to pro/i }).parentElement).toContainElement(line);
    // Not part of the hashed terms the checkbox describes.
    expect(screen.getByText(/\$12\.00 per month/)).not.toHaveTextContent('LINK.COM');
  });

  it('shows a changed statement line after a failed checkout, keeping the consent', async () => {
    render(<BillingSettingsForm plan="free" />);
    await agree();
    mockStartCheckout.mockRejectedValueOnce(new Error('try again'));
    mockGetRenewalDisclosure.mockResolvedValue({ ...DISCLOSURE, card_statement: 'LINK.COM* AUTO AUTHOR' });
    fireEvent.click(screen.getByRole('button', { name: /upgrade to pro/i }));

    expect(
      await screen.findByText('Appears on your card statement as LINK.COM* AUTO AUTHOR.')
    ).toBeInTheDocument();
    // The terms' hash didn't change, so the agreement still holds.
    expect(screen.getByRole('checkbox', { name: /i agree/i })).toBeChecked();
  });

  it('shows no statement line when the backend sends none', async () => {
    render(<BillingSettingsForm plan="free" />);
    await screen.findByText(/\$12\.00 per month/);
    expect(screen.queryByText(/appears on your card statement/i)).not.toBeInTheDocument();
  });

  // --- Auto-renewal disclosure + consent (issue #770, CA ARL / ROSCA) ---
  it('shows price, interval, auto-renewal and the cancel path next to the Upgrade button', async () => {
    render(<BillingSettingsForm plan="free" />);

    const disclosure = await screen.findByText(/\$12\.00 per month/);
    expect(disclosure).toHaveTextContent(/renews automatically until you cancel/i);
    expect(disclosure).toHaveTextContent(/settings → billing → manage billing/i);
    // Next to the subscribe action: same container as the button, and the
    // checkbox is described by the disclosure for screen readers.
    const button = screen.getByRole('button', { name: /upgrade to pro/i });
    expect(button.parentElement).toContainElement(disclosure);
    expect(screen.getByRole('checkbox', { name: /i agree/i })).toHaveAccessibleDescription(
      DISCLOSURE.text
    );
  });

  it('keeps Upgrade disabled until the consent box is ticked (unchecked by default)', async () => {
    render(<BillingSettingsForm plan="free" />);

    const box = await screen.findByRole('checkbox', { name: /i agree/i });
    expect(box).not.toBeChecked();
    expect(screen.getByRole('button', { name: /upgrade to pro/i })).toBeDisabled();

    fireEvent.click(box);
    expect(screen.getByRole('button', { name: /upgrade to pro/i })).toBeEnabled();
  });

  it('links the consent label to the Terms of Service', async () => {
    render(<BillingSettingsForm plan="free" />);
    expect(await screen.findByRole('link', { name: /terms of service/i })).toHaveAttribute(
      'href',
      '/terms'
    );
  });

  it('pauses upgrading when the renewal terms cannot be loaded', async () => {
    mockGetRenewalDisclosure.mockRejectedValue(new Error('Payment provider error'));
    render(<BillingSettingsForm plan="free" />);

    expect(await screen.findByText(/subscription terms are unavailable/i)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /upgrade to pro/i })).toBeDisabled();
  });

  it('lets the user retry loading the renewal terms after a failure', async () => {
    mockGetRenewalDisclosure.mockRejectedValueOnce(new Error('Payment provider error'));
    render(<BillingSettingsForm plan="free" />);

    fireEvent.click(await screen.findByRole('button', { name: /try again/i }));

    expect(await screen.findByRole('checkbox', { name: /i agree/i })).not.toBeChecked();
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
    expect(mockGetRenewalDisclosure).toHaveBeenCalledTimes(2);
  });

  it('reloads changed terms and clears the agreement when checkout reports them stale', async () => {
    mockStartCheckout.mockRejectedValue(new Error('The subscription terms have changed'));
    render(<BillingSettingsForm plan="free" />);
    await agree();

    const changed = { ...DISCLOSURE, text: 'Auto Author Pro is $15.00 per month.', sha256: 'sha-new' };
    mockGetRenewalDisclosure.mockResolvedValue(changed);
    fireEvent.click(screen.getByRole('button', { name: /upgrade to pro/i }));

    expect(await screen.findByText(/\$15\.00 per month/)).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /i agree/i })).not.toBeChecked();
    expect(screen.getByRole('button', { name: /upgrade to pro/i })).toBeDisabled();
  });

  it('does not load renewal terms for a Pro user', async () => {
    render(<BillingSettingsForm plan="pro" />);
    await waitFor(() => expect(mockGetPlanQuotas).toHaveBeenCalled());
    expect(mockGetRenewalDisclosure).not.toHaveBeenCalled();
  });

  it('positions Free as a one-chapter trial, with the limits read from the API', async () => {
    render(<BillingSettingsForm plan="free" />);

    expect(await screen.findByText(/free trial is for testing auto author/i)).toBeInTheDocument();
    const copy = screen.getByText(/free trial is for testing auto author/i).textContent ?? '';
    expect(copy).toMatch(/30 AI generations in total, which don't reset/);
    expect(copy).toMatch(/an AI draft of one chapter/);
    expect(copy).toMatch(/exporting your book is part of pro/i);
    expect(copy).toMatch(
      /pro includes 50 AI generations per day \(500 per month\), AI drafts for every chapter and export to PDF, DOCX, EPUB and Markdown/i
    );
    expect(screen.getByText('Free trial')).toBeInTheDocument();
  });

  it('leaves out a trial limit the backend reports as off (null)', async () => {
    mockGetPlanQuotas.mockResolvedValue({
      free: { daily: null, monthly: null, total: null, draft_chapters: 2, export: true },
      pro: { daily: null, monthly: 500, total: null, draft_chapters: null, export: true },
    });
    render(<BillingSettingsForm plan="free" />);

    const copy = (await screen.findByText(/free trial is for testing/i)).textContent ?? '';
    expect(copy).toMatch(/It includes an AI draft of 2 chapters\./);
    expect(copy).not.toMatch(/in total/);
    expect(copy).not.toMatch(/exporting your book is part of pro/i);
    expect(copy).toMatch(/pro includes 500 AI generations per month/i);
  });

  it('says "unlimited" when Pro has no AI window at all, instead of 0', async () => {
    mockGetPlanQuotas.mockResolvedValue({
      free: { daily: null, monthly: null, total: 30, draft_chapters: 1, export: false },
      pro: { daily: null, monthly: null, total: null, draft_chapters: null, export: true },
    });
    render(<BillingSettingsForm plan="free" />);

    expect(await screen.findByText(/pro includes unlimited AI generations/i)).toBeInTheDocument();
  });

  it('tells a Pro user what their plan includes', async () => {
    render(<BillingSettingsForm plan="pro" />);

    expect(
      await screen.findByText(
        /50 AI generations per day \(500 per month\), AI drafts for every chapter and export/i
      )
    ).toBeInTheDocument();
  });

  it('still renders the plan and upgrade button if the limits cannot be loaded', async () => {
    mockGetPlanQuotas.mockRejectedValue(new Error('boom'));
    render(<BillingSettingsForm plan="free" />);

    expect(screen.getByRole('button', { name: /upgrade to pro/i })).toBeInTheDocument();
    await waitFor(() => expect(mockGetPlanQuotas).toHaveBeenCalled());
  });

  it('shows an Upgrade button for a free plan', () => {
    render(<BillingSettingsForm plan="free" />);

    expect(screen.getByText('Free trial')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /upgrade to pro/i })).toBeInTheDocument();
  });


  it('starts checkout and redirects to the returned url on click', async () => {
    mockNavigateTo.mockClear();
    mockStartCheckout.mockResolvedValue({ url: 'https://checkout.stripe.com/session/xyz' });

    render(<BillingSettingsForm plan="free" />);
    await agree();
    fireEvent.click(screen.getByRole('button', { name: /upgrade to pro/i }));

    expect(screen.getByRole('button', { name: /redirecting/i })).toBeDisabled();

    await waitFor(() => expect(mockStartCheckout).toHaveBeenCalledWith('pro', 'sha-current'));
    await waitFor(() =>
      expect(mockNavigateTo).toHaveBeenCalledWith('https://checkout.stripe.com/session/xyz')
    );
  });

  it('shows a destructive toast and re-enables the button on error', async () => {
    mockStartCheckout.mockRejectedValue(new Error('You are already on this plan.'));

    render(<BillingSettingsForm plan="free" />);
    await agree();
    fireEvent.click(screen.getByRole('button', { name: /upgrade to pro/i }));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'destructive',
          description: 'You are already on this plan.',
        })
      )
    );
    expect(screen.getByRole('button', { name: /upgrade to pro/i })).toBeEnabled();
  });

  it('shows a pro-plan state with no Upgrade button', () => {
    render(<BillingSettingsForm plan="pro" />);

    expect(screen.getByText(/pro plan/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /upgrade to pro/i })).not.toBeInTheDocument();
  });

  // --- Billing portal (issue #222) ---
  it('opens the billing portal and redirects for a pro user', async () => {
    mockNavigateTo.mockClear();
    mockOpenBillingPortal.mockResolvedValue({
      url: 'https://billing.stripe.com/p/session/xyz',
    });

    render(<BillingSettingsForm plan="pro" hasBillingAccount />);
    fireEvent.click(screen.getByRole('button', { name: /manage billing/i }));

    expect(screen.getByRole('button', { name: /redirecting/i })).toBeDisabled();

    await waitFor(() => expect(mockOpenBillingPortal).toHaveBeenCalled());
    await waitFor(() =>
      expect(mockNavigateTo).toHaveBeenCalledWith('https://billing.stripe.com/p/session/xyz')
    );
  });

  it('shows a destructive toast and re-enables Manage billing on portal error', async () => {
    mockOpenBillingPortal.mockRejectedValue(new Error('Payment provider error'));

    render(<BillingSettingsForm plan="pro" hasBillingAccount />);
    fireEvent.click(screen.getByRole('button', { name: /manage billing/i }));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'destructive',
          description: 'Payment provider error',
        })
      )
    );
    expect(screen.getByRole('button', { name: /manage billing/i })).toBeEnabled();
  });

  it('does not show Manage billing for a free user with no billing account', () => {
    render(<BillingSettingsForm plan="free" />);
    expect(screen.queryByRole('button', { name: /manage billing/i })).not.toBeInTheDocument();
  });

  it('shows BOTH Manage billing and Upgrade for a lapsed (restricted) user', () => {
    // A lapsed subscriber must be able to fix their payment method (portal)
    // or start a fresh checkout — the backend allows both deliberately.
    render(<BillingSettingsForm plan="restricted" hasBillingAccount />);

    expect(screen.getByRole('button', { name: /manage billing/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /upgrade to pro/i })).toBeInTheDocument();
    // The heading must not mislabel a lapsed subscriber as on the free trial.
    expect(screen.getByText(/subscription is inactive/i)).toBeInTheDocument();
    expect(screen.queryByText('Free trial')).not.toBeInTheDocument();
  });
});

describe('BillingSettingsForm for a cancelled Pro plan (#1449)', () => {
  const ENDS = '2027-01-21T12:00:00Z'; // January 22 already in Auckland
  beforeEach(() => {
    mockGetPlanQuotas.mockResolvedValue(QUOTAS);
    mockGetRenewalDisclosure.mockResolvedValue(DISCLOSURE);
  });

  it.each([
    ['America/Phoenix', 'January 20, 2027 at 9:55 PM MST'],
    ['Asia/Tokyo', 'January 21, 2027 at 1:55 PM GMT+9'],
  ])("gives the moment it ends on the reader's own clock, in %s (#1457)", async (timeZone, moment) => {
    const original = Date.prototype.toLocaleString;
    const spy = jest.spyOn(Date.prototype, 'toLocaleString').mockImplementation(function (this: Date, locale, options) {
      return original.call(this, locale, { timeZone, ...options });
    });
    const plan = { plan: 'pro', hasBillingAccount: true, proEndsAt: '2027-01-21T04:55:00Z' };
    const { rerender } = render(<BillingSettingsForm {...plan} />);
    expect(
      await screen.findByText(`You can use Pro until ${moment}, and you won't be charged again.`)
    ).toBeInTheDocument();
    rerender(<BillingSettingsForm {...plan} paymentOverdue />);
    expect(
      screen.getByText(`It ends on ${moment}. Your last payment didn't go through, and Stripe may try it again.`)
    ).toBeInTheDocument();
    spy.mockRestore();
  });

  it('says it is cancelled, until when Pro works, and that nothing more is charged', async () => {
    render(<BillingSettingsForm plan="pro" hasBillingAccount proEndsAt={ENDS} />);
    expect(await screen.findByText('Your Pro plan is cancelled')).toBeInTheDocument();
    expect(
      screen.getByText(/You can use Pro until January 2[12], 2027 at .+, and you won't be charged again\./)
    ).toBeInTheDocument();
    expect(screen.queryByText(/you're on the pro plan|thanks for supporting/i)).not.toBeInTheDocument();
    // Where it can be reactivated.
    expect(screen.getByText(/change your mind/i)).toHaveTextContent(/Manage billing/);
    expect(screen.getByRole('button', { name: 'Manage billing' })).toBeEnabled();
    expect(screen.getByText(/view invoices, or reactivate in the Stripe billing portal/)).toBeInTheDocument();
    expect(screen.queryByText(/or cancel in the Stripe/)).not.toBeInTheDocument();
  });

  it('does not promise no more charges while a failed payment is being retried', async () => {
    render(
      <BillingSettingsForm plan="pro" hasBillingAccount proEndsAt={ENDS} paymentOverdue />
    );
    expect(await screen.findByText('Your Pro plan is cancelled')).toBeInTheDocument();
    expect(screen.getByText(/ends on January 2[12], 2027 at /)).toHaveTextContent(/may try it again/);
    expect(document.body).not.toHaveTextContent(/won't be charged again/);
  });

  it.each([
    ['pro', null],
    ['free', ENDS],
  ])('says nothing about a cancellation on %s with end date %s', async (plan, proEndsAt) => {
    render(<BillingSettingsForm plan={plan} proEndsAt={proEndsAt} />);
    await screen.findByText(plan === 'pro' ? /you're on the pro plan/i : 'Free trial');
    expect(document.body).not.toHaveTextContent(/cancelled/i);
  });
});
