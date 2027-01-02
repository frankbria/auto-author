import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import TermsPage from '@/app/terms/page';
import { BUSINESS_NAME, BUSINESS_POSTAL_ADDRESS, TERMS_VERSION } from '@/lib/constants/legal';

describe('Terms of Service page', () => {
  it('renders the Terms of Service heading', () => {
    render(<TermsPage />);
    expect(
      screen.getByRole('heading', { level: 1, name: /terms of service/i })
    ).toBeInTheDocument();
  });

  it('names the business as the footers do (owner\'s decision, 27 Dec 2026)', () => {
    const { container } = render(<TermsPage />);
    const text = (container.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain(`operated by ${BUSINESS_NAME} (`);
    expect(text).not.toMatch(/bria strategy/i);
  });

  it('no longer carries the pending-legal-review notice (#791: counsel signed off)', () => {
    render(<TermsPage />);
    expect(screen.queryByText(/legal review/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('section 6 states auto-renewal and how to cancel (#770)', () => {
    render(<TermsPage />);
    const section = screen
      .getByRole('heading', { level: 2, name: /payment and subscriptions/i })
      .closest('section');
    expect(section).toHaveTextContent(/renew automatically .* until you cancel/i);
    expect(section).toHaveTextContent(/settings → billing → manage billing/i);
    expect(section).toHaveTextContent(/end of the current billing period/i);
  });

  it('section 6 states that prices exclude tax and tax is shown before payment (#783)', () => {
    render(<TermsPage />);
    const section = screen
      .getByRole('heading', { level: 2, name: /payment and subscriptions/i })
      .closest('section');
    expect(section).toHaveTextContent(/prices exclude tax/i);
    expect(section).toHaveTextContent(/based on your billing address/i);
    expect(section).toHaveTextContent(/shown at checkout before you pay/i);
  });

  it('section 7 says deleting deactivates the account and keeps its record 18 months (#954)', () => {
    render(<TermsPage />);
    const section = screen
      .getByRole('heading', { level: 2, name: /termination/i })
      .closest('section');
    expect(section).toHaveTextContent(/deletes your books/i);
    expect(section).toHaveTextContent(/deactivates the account/i);
    expect(section).toHaveTextContent(/for 18 months/i);
    expect(section).toHaveTextContent(/cancels a paid subscription immediately/i);
  });

  it('section 9 asks for acceptance at the next sign-in, not by continued use (#961)', () => {
    render(<TermsPage />);
    const section = screen
      .getByRole('heading', { level: 2, name: /changes to these terms/i })
      .closest('section');
    expect(section).toHaveTextContent(/next time you sign in/i);
    expect(section).toHaveTextContent(/record the version you accept and when/i);
    expect(section).not.toHaveTextContent(/continued use/i);
    // Declining still leaves section 7's ways out.
    expect(section).toHaveTextContent(/cancel a subscription, download your data or delete your account/i);
  });

  // #789: sign-up records TERMS_VERSION, so the date shown here must be it.
  it('shows the recorded Terms version as its last-updated date', () => {
    render(<TermsPage />);
    const shown = screen.getByText(/last updated:/i).textContent!.replace(/last updated:\s*/i, '');
    expect(new Date(`${shown} UTC`).toISOString().slice(0, 10)).toBe(TERMS_VERSION);
  });

  // Owner's request, 2 Jan 2027: section 10 gives the postal address as a mailing option.
  it('gives the business postal address in section 10, line for line', () => {
    render(<TermsPage />);
    const section = screen
      .getByRole('heading', { level: 2, name: /10\. contact/i })
      .closest('section')!;
    const address = section.querySelector('address');
    expect(address).not.toBeNull();
    expect(Array.from(address!.children, (line) => line.textContent)).toEqual([
      ...BUSINESS_POSTAL_ADDRESS,
    ]);
    expect(section).toHaveTextContent(/or write to us at:/i);
  });

  it('provides the #main-content landmark (skip-link target)', () => {
    const { container } = render(<TermsPage />);
    expect(container.querySelector('main#main-content')).toBeInTheDocument();
  });
});
