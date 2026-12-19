import { AddChaptersYourself, AddChaptersYourselfButton } from '@/components/books/AddChaptersYourself';
import { isQuotaCapMessage } from '@/lib/api/aiErrorHandler';

interface ErrorDisplayProps {
  bookId: string;
  error: string;
  onRetry: () => void;
  /** HTTP status of the failure — 402 renders the upgrade panel instead of retry (issue #247). */
  statusCode?: number;
  /** AI is down until we fix it: no retry, and no tips the user could act on (#1407). */
  isOutage?: boolean;
}

export default function ErrorDisplay({ bookId, error, onRetry, statusCode, isOutage }: ErrorDisplayProps) {
  const isEntitlementError = statusCode === 402;

  // Plan quota cap (#766): the message states the cap and reset time. Retrying
  // can't help and "contact support" is the wrong answer, so show the cap and
  // point at the billing tab.
  if (statusCode === 429 && isQuotaCapMessage(error)) {
    return (
      <div className="bg-muted border border-border rounded-lg p-8">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-foreground mb-3">
            AI usage limit reached
          </h2>
          <p className="text-muted-foreground mb-6 max-w-md mx-auto">{error}</p>
          <a
            href="/dashboard/settings?tab=billing"
            className="px-6 py-3 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-md transition-colors inline-flex items-center"
          >
            View plan limits
          </a>
          <AddChaptersYourself bookId={bookId} />
        </div>
      </div>
    );
  }

  if (isOutage) {
    return (
      <div className="bg-muted border border-border rounded-lg p-8">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-foreground mb-3">
            AI Service Unavailable
          </h2>
          <p className="text-muted-foreground max-w-md mx-auto">{error}</p>
          <AddChaptersYourselfButton bookId={bookId} />
        </div>
      </div>
    );
  }

  if (isEntitlementError) {
    return (
      <div className="bg-muted border border-border rounded-lg p-8">
        <div className="text-center">
          <div className="w-16 h-16 bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-300 dark:border-indigo-700 rounded-full flex items-center justify-center mx-auto mb-6">
            <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-indigo-700 dark:text-indigo-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
            </svg>
          </div>

          <h2 className="text-xl font-semibold text-foreground mb-3">
            Upgrade Required
          </h2>

          <p className="text-muted-foreground mb-6 max-w-md mx-auto">
            {error}
          </p>

          <a
            href="/dashboard/settings?tab=billing"
            className="px-6 py-3 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-md transition-colors inline-flex items-center"
          >
            Upgrade Plan
          </a>
          <AddChaptersYourself bookId={bookId} />

          <p className="text-muted-foreground text-sm mt-6 max-w-md mx-auto">
            Contact support if you believe this is a mistake.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-muted border border-border rounded-lg p-8">
      <div className="text-center">
        <div className="w-16 h-16 bg-red-50 dark:bg-red-900/20 border border-red-300 dark:border-red-700 rounded-full flex items-center justify-center mx-auto mb-6">
          <svg xmlns="http://www.w3.org/2000/svg" className="h-8 w-8 text-red-700 dark:text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
        </div>

        <h2 className="text-xl font-semibold text-foreground mb-3">
          Something Went Wrong
        </h2>

        <p className="text-muted-foreground mb-6 max-w-md mx-auto">
          {error}
        </p>

        <button
          onClick={onRetry}
          className="px-6 py-3 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-md transition-colors flex items-center mx-auto"
        >
          <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 mr-2" viewBox="0 0 20 20" fill="currentColor">
            <path fillRule="evenodd" d="M4 2a1 1 0 011 1v2.101a7.002 7.002 0 0111.601 2.566 1 1 0 11-1.885.666A5.002 5.002 0 005.999 7H9a1 1 0 010 2H4a1 1 0 01-1-1V3a1 1 0 011-1zm.008 9.057a1 1 0 011.276.61A5.002 5.002 0 0014.001 13H11a1 1 0 110-2h5a1 1 0 011 1v5a1 1 0 11-2 0v-2.101a7.002 7.002 0 01-11.601-2.566 1 1 0 01.61-1.276z" clipRule="evenodd" />
          </svg>
          Try Again
        </button>
        <AddChaptersYourself bookId={bookId} />

        <div className="mt-8 bg-muted/50 border border-border rounded-lg p-4 max-w-md mx-auto">
          <h4 className="text-muted-foreground font-medium mb-2">Possible solutions:</h4>
          <ul className="text-muted-foreground text-sm list-disc list-inside space-y-1">
            <li>Check your internet connection</li>
            <li>Wait a moment and try again</li>
            <li>Refresh the page if the problem persists</li>
            <li>Contact support if issues continue</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
