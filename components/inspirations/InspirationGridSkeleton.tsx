"use client";

import { Skeleton } from "@/components/ui/skeleton";

/**
 * Batch H — skeleton extracted pour réutilisation page.tsx + futurs callers.
 * Garde le même grid CSS que InspirationGrid pour zero CLS au swap.
 */
export function InspirationGridSkeleton({ count = 10 }: { count?: number }) {
  return (
    <div className="jv-bibliotheque-grid">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="jv-bibliotheque-vig">
          <div className="jv-bibliotheque-th">
            <Skeleton className="absolute inset-0 rounded-none bg-[var(--jv-ctl)]" />
          </div>
          <div className="jv-bibliotheque-vm">
            <Skeleton className="h-4 w-3/4 rounded-full bg-[var(--jv-ctl)]" />
            <Skeleton className="h-3 w-1/2 rounded-full bg-[var(--jv-ctl)]" />
          </div>
        </div>
      ))}
    </div>
  );
}
