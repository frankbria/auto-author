'use client';

import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
  return (
    <div
      className="container mx-auto flex-1 p-6 min-h-screen"
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-testid="dashboard-route-skeleton"
    >
      <span className="sr-only">Loading your dashboard...</span>
      {/* Same frame as the dashboard page (h-10 header row, a screen tall), so the
          swap to the page moves neither the footer nor the grid. */}
      <div className="flex justify-between items-center mb-8 h-10">
        <Skeleton className="h-9 w-48" />
        <Skeleton className="h-10 w-40" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-48 w-full rounded-lg" />
        ))}
      </div>
    </div>
  );
}
