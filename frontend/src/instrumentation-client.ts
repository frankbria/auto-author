// Client Sentry initialization (#334). Next.js auto-loads this on the client
// (15.3+). Inert unless NEXT_PUBLIC_SENTRY_DSN is set; when set, Sentry installs
// global handlers so client errors reach the service instead of the console.
import * as Sentry from '@sentry/nextjs';
import { beforeBreadcrumb, beforeSend, dataCollection } from '@/lib/sentry-scrub';
import { startAnalytics } from '@/lib/heycatch-client';

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.NEXT_PUBLIC_ENVIRONMENT ?? process.env.NODE_ENV,
    tracesSampleRate: 0,
    dataCollection,
    beforeSend,
    beforeBreadcrumb,
  });
}

// HeyCatch page analytics: public pages on staging and live only, started at
// module scope as HeyCatch's guide requires (rules in lib/heycatch-analytics.ts).
const heycatch = startAnalytics();

// Next.js calls this on every client-side navigation (15.3+), before the new
// page renders: capture stops before a signed-in page's first event and starts
// again on the way back to a public page.
export function onRouterTransitionStart(url: string): void {
  heycatch.navigate(url);
}
