'use client';

import { useSelectedLayoutSegment } from 'next/navigation';
import MarketingHeader from '@/components/marketing/MarketingHeader';

// Single <main> landmark + skip-link target for every /auth/* route and all of
// their render/Suspense-fallback states, so the global "Skip to main content"
// link (app/layout.tsx) always resolves here. tabIndex={-1} lets focus move to
// it on activation in browsers that don't focus non-interactive fragment targets.
interface AuthLayoutProps {
  children: React.ReactNode;
}

export default function AuthLayout({ children }: AuthLayoutProps) {
  // Sign-up is where every "Start free trial" button lands, so it keeps the
  // landing page's header and colours (#1386). The header sits outside <main>.
  if (useSelectedLayoutSegment() === 'sign-up') {
    return (
      <div className="marketing flex min-h-screen flex-col bg-background text-foreground">
        <MarketingHeader trialLink={false} />
        <main id="main-content" tabIndex={-1} className="flex flex-1 flex-col">
          {children}
        </main>
      </div>
    );
  }

  return (
    <main id="main-content" tabIndex={-1}>
      {children}
    </main>
  );
}
