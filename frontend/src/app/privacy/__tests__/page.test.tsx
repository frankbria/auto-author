import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '@/lib/constants/contact';
import { BUSINESS_NAME, BUSINESS_POSTAL_ADDRESS } from '@/lib/constants/legal';
import { SUBPROCESSORS } from '@/lib/constants/subprocessors';
import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import PrivacyPage from '@/app/privacy/page';

describe('Privacy Policy page', () => {
  it('renders the Privacy Policy heading', () => {
    render(<PrivacyPage />);
    expect(
      screen.getByRole('heading', { level: 1, name: /privacy policy/i })
    ).toBeInTheDocument();
  });

  it('documents the account-deletion / cascade-delete path (#179) via the profile page', () => {
    render(<PrivacyPage />);
    // Must tell users how to delete their data and that it cascades to books.
    expect(screen.getByText(/delete your account at any time/i)).toBeInTheDocument();
    const profileLink = screen.getByRole('link', { name: /profile/i });
    expect(profileLink).toHaveAttribute('href', '/profile');
  });

  it('names the business as the footers do (owner\'s decision, 27 Dec 2026)', () => {
    const { container } = render(<PrivacyPage />);
    const text = (container.textContent ?? '').replace(/\s+/g, ' ');
    expect(text).toContain(`operated by ${BUSINESS_NAME}.`);
    expect(text).not.toMatch(/bria strategy/i);
  });

  it('gives a contact address for data requests', () => {
    render(<PrivacyPage />);
    expect(
      screen.getByRole('link', { name: SUPPORT_EMAIL })
    ).toHaveAttribute('href', SUPPORT_MAILTO);
  });

  // Owner's request, 2 Jan 2027: section 13 gives the postal address as a mailing option.
  it('gives the business postal address in section 13, line for line', () => {
    render(<PrivacyPage />);
    const section = screen
      .getByRole('heading', { level: 2, name: /13\. contact/i })
      .closest('section')!;
    const address = section.querySelector('address');
    expect(address).not.toBeNull();
    expect(Array.from(address!.children, (line) => line.textContent)).toEqual([
      ...BUSINESS_POSTAL_ADDRESS,
    ]);
    expect(section).toHaveTextContent(/or write to us at:/i);
  });

  it('no longer carries the pending-legal-review notice (#791: counsel signed off)', () => {
    render(<PrivacyPage />);
    expect(screen.queryByText(/legal review/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('provides the #main-content landmark (skip-link target)', () => {
    const { container } = render(<PrivacyPage />);
    expect(container.querySelector('main#main-content')).toBeInTheDocument();
  });

  it('states the 90-day audit log retention and the renewal-consent exception (#787)', () => {
    render(<PrivacyPage />);
    expect(screen.getByText(/audit log.*90 days/i)).toBeInTheDocument();
    expect(screen.getByText(/automatic-renewal terms/i)).toBeInTheDocument();
  });

  it('names every subprocessor in a table row with its purpose and data (#788)', () => {
    render(<PrivacyPage />);
    const table = screen.getByRole('table', { name: /subprocessors/i });
    expect(within(table).getAllByRole('row')).toHaveLength(SUBPROCESSORS.length + 1);
    for (const s of SUBPROCESSORS) {
      const row = within(table).getByRole('rowheader', { name: s.name }).closest('tr')!;
      expect(within(row).getByText(s.purpose)).toBeInTheDocument();
      expect(within(row).getByText(s.data)).toBeInTheDocument();
    }
  });

  it.each([
    /lawful bas/i,
    /international transfers/i,
    /training/i,
    /cookies and local storage/i,
    /children/i,
    /your rights/i,
  ])('has a section headed %s (#788)', (name) => {
    render(<PrivacyPage />);
    expect(screen.getByRole('heading', { level: 2, name })).toBeInTheDocument();
  });

  it('lists the objection, restriction and complaint rights (#788)', () => {
    render(<PrivacyPage />);
    const rights = screen.getByRole('list', { name: /your rights/i });
    for (const right of [/access/i, /correct/i, /delete/i, /restrict/i, /object/i, /complain/i]) {
      expect(within(rights).getByText(right)).toBeInTheDocument();
    }
  });

  const section = (name: RegExp) =>
    screen.getByRole('heading', { level: 2, name }).closest('section');

  it('says deletion deactivates the account and keeps its record for 18 months (#954)', () => {
    render(<PrivacyPage />);
    const retention = section(/data retention and deletion/i);
    expect(retention).toHaveTextContent(/deactivated/i);
    expect(retention).toHaveTextContent(/for 18 months/i);
    expect(retention).toHaveTextContent(/erased automatically/i);
    expect(retention).toHaveTextContent(/internal account identifier/i);
    expect(retention).toHaveTextContent(/dates the account was created and deleted/i);
    expect(retention).toHaveTextContent(
      /which version of our Terms of Service you accepted and when/i
    );
    expect(retention).toHaveTextContent(/erase it sooner/i);
    expect(retention).not.toHaveTextContent(/permanent|cannot be undone/i);
    expect(section(/lawful bas/i)).toHaveTextContent(/complaints and payment disputes/i);
    expect(section(/your rights/i)).toHaveTextContent(/erased sooner/i);
  });

  it('states the renewal-consent period and that the record holds the IP and user-agent (#948)', () => {
    render(<PrivacyPage />);
    const retention = section(/data retention and deletion/i);
    expect(retention).toHaveTextContent(
      /record of your agreement to the automatic-renewal terms[^.]*IP address and browser user-agent/i
    );
    expect(retention).toHaveTextContent(/until four years after your subscription ends/i);
    expect(retention).toHaveTextContent(/even after your account is deleted/i);
    expect(retention).not.toHaveTextContent(/as long as we need to demonstrate/i);
  });

  it('says a copy of the account data can be downloaded from the profile page (#790)', () => {
    render(<PrivacyPage />);
    const rights = section(/your rights/i);
    expect(rights).toHaveTextContent(/download a copy of your profile, your books/i);
    expect(rights).toHaveTextContent(/does not include/i);
  });

  it('says the download holds the activity records and what stays on request (#965)', () => {
    render(<PrivacyPage />);
    const rights = section(/your rights/i);
    expect(rights).toHaveTextContent(
      /download also holds your account.s activity records[^.]*security log[^.]*can include the IP address[^.]*chapter edits, status changes, exports and open tabs[^.]*usage counters \(AI generations and request rate limits\)/i
    );
    expect(rights).toHaveTextContent(
      /does not include uploaded image files[^.]*or payment records held by our payment processor/i
    );
    expect(rights).toHaveTextContent(/someone else acted on your account[^.]*not who or from where/i);
    expect(rights).not.toHaveTextContent(/activity and security logs, or payment records/i);
  });

  it('carries the owner-approved progress milestones wording, word for word (#1385)', () => {
    render(<PrivacyPage />);
    expect(section(/information we collect/i)).toHaveTextContent(
      'Progress milestones — the dates on which you first created a book, saw and used an AI draft, reached a limit of the free trial (and which one), and started a checkout, if these happen in your first 30 days.'
    );
    expect(section(/data retention and deletion/i)).toHaveTextContent(
      'Progress milestones are deleted 180 days after you sign up, or at once if you delete your account.'
    );
  });

  it('carries the owner-approved website analytics wording, word for word (HeyCatch)', () => {
    render(<PrivacyPage />);
    expect(section(/information we collect/i)).toHaveTextContent(
      'Website analytics — on our public pages only (such as the home, pricing, blog, sign-in and sign-up pages, and not once you are signed in to your account), the pages you view and the links and buttons you click, the page you came from, your browser and device type, your approximate location (worked out from your IP address), and a random identifier stored in your browser so that repeat visits can be counted.'
    );
    expect(section(/lawful bas/i)).toHaveTextContent(
      'count how many people reach each step from sign-up to payment, and understand how visitors use our public pages, so that we can improve the Service.'
    );
    expect(section(/cookies and local storage/i)).toHaveTextContent(
      'On our public pages, our analytics provider HeyCatch keeps a random identifier in your browser’s local storage so that repeat visits can be counted. It is not used once you are signed in to your account, and it is not used for advertising. If your browser sends a Global Privacy Control or Do Not Track signal, we do not send these analytics. You can also remove the identifier by clearing this site’s data in your browser.'
    );
    expect(section(/cookies and local storage/i)).toHaveTextContent('We do not use advertising or analytics cookies.');
    const table = screen.getByRole('table', { name: /subprocessors/i });
    expect(within(table).getByRole('row', { name: /^HeyCatch/ })).toHaveTextContent(
      'Website analytics on our public pages (not inside your account)'
    );
    expect(screen.getByText('Last updated: January 2, 2027')).toBeInTheDocument();
  });

  it('says which plan records we keep ourselves (#1449)', () => {
    render(<PrivacyPage />);
    expect(screen.getByText(/we do not store full card numbers\./)).toHaveTextContent(
      'We keep a record of your plan, your customer and subscription references with that processor and, if you cancel, when your plan ends and whether a payment is overdue.'
    );
  });

  it('says billing records stay with the payment processor after deletion (#784)', () => {
    render(<PrivacyPage />);
    expect(screen.getByText(/records of past payments.*stay with our payment processor/i)).toBeInTheDocument();
  });

  it('says the accepted Terms version and its time are recorded (#789)', () => {
    render(<PrivacyPage />);
    expect(section(/information we collect/i)).toHaveTextContent(
      /version of our Terms of Service you accepted and when/i
    );
  });

  it('says content is not used to train AI models (#788)', () => {
    render(<PrivacyPage />);
    expect(screen.getByText(/do not use your content to train/i)).toBeInTheDocument();
  });
});
