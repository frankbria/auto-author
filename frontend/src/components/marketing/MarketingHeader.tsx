'use client';

import Link from 'next/link';
import { useSession } from '@/lib/auth-client';
import { signOutOrNotify } from '@/lib/sign-out';
import LogoMark from '@/components/brand/LogoMark';

// The public pages' header: the name, Pricing, and the way in. A signed-in
// visitor gets "Go to dashboard" and Sign out instead of the sign-up call to action. Until
// the session is known it shows the signed-out links, so a visitor never waits
// on a spinner to read the page (#584's loader is gone with the old home page).
// `trialLink={false}` is for the sign-up page, where that button would lead to
// the page the visitor is already on. `showBlogLink` is worked out on the server
// by the page (src/lib/blog/next.ts hasBlogArticles): the Blog link stays hidden
// while /blog has nothing to list.
export default function MarketingHeader({
  trialLink = true,
  showBlogLink = false,
}: {
  trialLink?: boolean;
  showBlogLink?: boolean;
}) {
  const { data: session } = useSession();
  const signedIn = Boolean(session?.user);

  return (
    <header className="w-full border-b border-border bg-paper">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-4">
        <Link href="/" className="flex shrink-0 items-center gap-2 whitespace-nowrap max-md:min-h-11 text-base font-extrabold sm:text-lg text-ink">
          <LogoMark className="h-8 w-8 shrink-0 sm:h-9 sm:w-9" />
          Auto Author
        </Link>
        <nav aria-label="Main" className="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 whitespace-nowrap text-sm sm:gap-x-4">
          <Link href="/pricing" className="inline-flex items-center font-semibold text-muted-ink hover:text-ink hover:underline max-md:min-h-11 max-md:min-w-11 max-md:justify-center">
            Pricing
          </Link>
          {showBlogLink && (
            <Link href="/blog" className="inline-flex items-center font-semibold text-muted-ink hover:text-ink hover:underline max-md:min-h-11 max-md:min-w-11 max-md:justify-center">
              Blog
            </Link>
          )}
          {signedIn ? (
            <>
              <button
                type="button"
                onClick={() => void signOutOrNotify()}
                className="inline-flex items-center font-semibold text-muted-ink hover:text-ink hover:underline max-md:min-h-11 max-md:min-w-11 max-md:justify-center"
              >
                Sign out
              </button>
              <Link
                href="/dashboard"
                className="inline-flex items-center rounded-full bg-cta px-3 py-2 font-semibold sm:px-4 text-white hover:bg-cta-deep max-md:min-h-11"
              >
                Go to dashboard
              </Link>
            </>
          ) : (
            <>
              <Link href="/auth/sign-in" className="inline-flex items-center font-semibold text-muted-ink hover:text-ink hover:underline max-md:min-h-11 max-md:min-w-11 max-md:justify-center">
                Sign in
              </Link>
              {trialLink && (
                <Link
                  href="/auth/sign-up"
                  data-goatcounter-click="cta-header-trial"
                  className="inline-flex items-center rounded-full bg-cta px-3 py-2 font-semibold sm:px-4 text-white hover:bg-cta-deep max-md:min-h-11"
                >
                  Start free trial
                </Link>
              )}
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
