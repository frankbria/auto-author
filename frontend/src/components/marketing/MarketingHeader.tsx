'use client';

import Link from 'next/link';
import { useSession } from '@/lib/auth-client';
import { signOutOrNotify } from '@/lib/sign-out';
import LogoMark from '@/components/brand/LogoMark';

// The public pages' header: the name, Pricing, and the way in. A signed-in
// visitor gets "Go to dashboard" and Sign out instead of the sign-up call to action. Until
// the session is known it shows the signed-out links, so a visitor never waits
// on a spinner to read the page (#584's loader is gone with the old home page).
export default function MarketingHeader() {
  const { data: session } = useSession();
  const signedIn = Boolean(session?.user);

  return (
    <header className="w-full border-b border-border bg-paper">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-4">
        <Link href="/" className="flex shrink-0 items-center gap-2 whitespace-nowrap text-base font-extrabold sm:text-lg text-ink">
          <LogoMark className="h-8 w-8 shrink-0 sm:h-9 sm:w-9" />
          Auto Author
        </Link>
        <nav aria-label="Main" className="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 whitespace-nowrap text-sm sm:gap-x-4">
          <Link href="/pricing" className="font-semibold text-muted-ink hover:text-ink hover:underline">
            Pricing
          </Link>
          {signedIn ? (
            <>
              <button
                type="button"
                onClick={() => void signOutOrNotify()}
                className="font-semibold text-muted-ink hover:text-ink hover:underline"
              >
                Sign out
              </button>
              <Link
                href="/dashboard"
                className="rounded-full bg-cta px-3 py-2 font-semibold sm:px-4 text-white hover:bg-cta-deep"
              >
                Go to dashboard
              </Link>
            </>
          ) : (
            <>
              <Link href="/auth/sign-in" className="font-semibold text-muted-ink hover:text-ink hover:underline">
                Sign in
              </Link>
              <Link
                href="/auth/sign-up"
                data-goatcounter-click="cta-header-trial"
                className="rounded-full bg-cta px-3 py-2 font-semibold sm:px-4 text-white hover:bg-cta-deep"
              >
                Start free trial
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
