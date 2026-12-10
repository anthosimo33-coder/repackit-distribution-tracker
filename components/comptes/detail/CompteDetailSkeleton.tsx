import { Skeleton } from "@/components/ui/skeleton";

/**
 * Skeleton plein écran de la vue détail compte, affiché pendant que
 * listComptes résout le compte (page.tsx). Header + 4 stats + calendrier +
 * liste.
 */
export function CompteDetailSkeleton() {
  return (
    <div className="main jv-createurs">
      <div className="flex flex-col gap-3 px-1.5 pt-3">
        <Skeleton className="h-5 w-24 rounded-full" />
        <Skeleton className="h-10 w-64 rounded-full" />
      </div>
      <Skeleton className="h-40 w-full rounded-[28px]" />
      <Skeleton className="h-[28rem] w-full rounded-[28px]" />
      <Skeleton className="h-64 w-full rounded-[28px]" />
    </div>
  );
}
