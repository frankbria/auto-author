import Link from 'next/link';
import SiteFooter from '@/components/SiteFooter';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '@/lib/constants/contact';
import {
  BUSINESS_POSTAL_ADDRESS,
  TERMS_LAST_UPDATED as LAST_UPDATED,
} from '@/lib/constants/legal';

export const metadata = {
  title: 'Terms of Service · Auto Author',
  description: 'The terms governing your use of Auto Author.',
};

// Counsel signed off on this copy (#791); section 9 changed by owner decision
// on #961. The postal address in section 10 was added on 2 Jan 2027 by the
// owner's request (from BUSINESS_POSTAL_ADDRESS); it is not a terms change, so
// TERMS_VERSION stays and nobody is asked to accept again. Static server component; owns its own
// <main id="main-content"> so the layout skip-link resolves here.

export default function TermsPage() {
  return (
    <>
      <main
        id="main-content"
        tabIndex={-1}
        className="container mx-auto max-w-4xl px-4 py-10"
      >
        <div className="mb-6">
          <Link
            href="/"
            className="text-sm text-primary underline-offset-4 hover:underline"
          >
            ← Back to Auto Author
          </Link>
        </div>

        <h1 className="mb-2 text-3xl font-bold">Terms of Service</h1>
        <p className="mb-6 text-sm text-muted-foreground">
          Last updated: {LAST_UPDATED}
        </p>

        <div className="space-y-6 text-muted-foreground">
          <section>
            <h2 className="mb-2 text-xl font-semibold text-foreground">
              1. Acceptance of Terms
            </h2>
            <p>
              By creating an account or using Auto Author (the &ldquo;Service&rdquo;),
              you agree to be bound by these Terms of Service. If you do not agree,
              do not use the Service. The Service is operated by Noatak
              Enterprises, LLC, dba Auto Author (&ldquo;we&rdquo;,
              &ldquo;us&rdquo;).
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-semibold text-foreground">
              2. Description of the Service
            </h2>
            <p>
              Auto Author is an AI-assisted platform that helps you draft
              nonfiction books through guided interviews, table-of-contents
              generation, and AI draft generation. Features may change, and we
              may add or remove functionality over time.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-semibold text-foreground">
              3. Accounts and Eligibility
            </h2>
            <p>
              You must provide accurate registration information and are
              responsible for maintaining the confidentiality of your
              credentials and for all activity under your account. You must be of
              legal age to form a binding contract to use the Service.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-semibold text-foreground">
              4. Acceptable Use
            </h2>
            <p>
              You agree not to misuse the Service, including by attempting to
              disrupt it, access it without authorization, or use it to generate
              unlawful, infringing, or harmful content. We may suspend or
              terminate accounts that violate these terms.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-semibold text-foreground">
              5. Your Content and AI Output
            </h2>
            <p>
              You retain ownership of the content you submit and, as between you
              and us, of the drafts the Service generates from your inputs. You
              are responsible for reviewing AI-generated output for accuracy and
              suitability before relying on or publishing it. The Service is
              provided as a writing aid, not as professional advice.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-semibold text-foreground">
              6. Payment and Subscriptions
            </h2>
            <p>
              Paid plans, where offered, are billed through our payment processor.
              The price and billing period are shown next to the subscribe button,
              and you must agree to them before checkout. Except where required by
              law, fees are non-refundable.
            </p>
            <p className="mt-2">
              Prices exclude tax. Where we are required to collect sales tax, VAT
              or GST, it is calculated based on your billing address (and any tax
              ID you provide) and shown at checkout before you pay. Each renewal
              is charged at the price plus the tax that applies at that time.
            </p>
            <p className="mt-2">
              Subscriptions renew automatically at the end of each billing period,
              and your payment method is charged the subscription price, until you
              cancel. You can cancel at any time, online, under Settings → Billing →
              Manage billing. Cancelling stops future renewals; it takes effect at
              the end of the current billing period, and you keep paid access until
              then.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-semibold text-foreground">
              7. Termination
            </h2>
            <p>
              You may stop using the Service and delete your account at any time
              from your{' '}
              <Link
                href="/profile"
                className="text-primary underline-offset-4 hover:underline"
              >
                profile page
              </Link>
              . Deleting your account deletes your books and deactivates the
              account; we keep the account and billing record for 18 months, as
              our{' '}
              <Link
                href="/privacy"
                className="text-primary underline-offset-4 hover:underline"
              >
                Privacy Policy
              </Link>{' '}
              describes. Deleting your account cancels a paid subscription
              immediately; you do not keep paid access for the rest of the
              billing period. We may suspend or terminate access for violations
              of these terms.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-semibold text-foreground">
              8. Disclaimers and Limitation of Liability
            </h2>
            <p>
              The Service is provided &ldquo;as is&rdquo; without warranties of
              any kind. To the maximum extent permitted by law, we are not liable
              for indirect, incidental, or consequential damages arising from your
              use of the Service.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-semibold text-foreground">
              9. Changes to These Terms
            </h2>
            <p>
              We may update these terms from time to time. When we do, we change
              the &ldquo;Last updated&rdquo; date above and ask you to accept the
              revised terms the next time you sign in, before you can keep using
              the Service. We record the version you accept and when. If you do
              not accept them, you can still cancel a subscription, download your
              data or delete your account, and you may stop using the Service.
            </p>
          </section>

          <section>
            <h2 className="mb-2 text-xl font-semibold text-foreground">
              10. Contact
            </h2>
            <p>
              Questions about these terms? Contact us at{' '}
              <a
                href={SUPPORT_MAILTO}
                className="text-primary underline-offset-4 hover:underline"
              >
                {SUPPORT_EMAIL}
              </a>
              . See also our{' '}
              <Link
                href="/privacy"
                className="text-primary underline-offset-4 hover:underline"
              >
                Privacy Policy
              </Link>
              .
            </p>
            <p className="mt-2">Or write to us at:</p>
            <address className="not-italic">
              {BUSINESS_POSTAL_ADDRESS.map((line) => (
                <span key={line} className="block">
                  {line}
                </span>
              ))}
            </address>
          </section>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
