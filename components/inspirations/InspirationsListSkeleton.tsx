"use client";

import { Skeleton } from "@/components/ui/skeleton";
import { useTranslations } from "next-intl";

/**
 * Batch H — skeleton pour la vue list. Mêmes colonnes que InspirationsList
 * pour cohérence visuelle pendant le fetch.
 */
export function InspirationsListSkeleton({ count = 6 }: { count?: number }) {
  const tr = useTranslations("admin.library.InspirationsListSkeleton");
  const bar = "rounded-full bg-[var(--jv-sub)]";
  return (
    <div className="tw">
      <table className="tb">
        <thead>
          <tr>
            <th scope="col">{tr("titre")}</th>
            <th scope="col">{tr("type")}</th>
            <th scope="col">{tr("plateforme")}</th>
            <th scope="col">{tr("dossier")}</th>
            <th scope="col">{tr("stats")}</th>
            <th scope="col">{tr("date")}</th>
            <th scope="col" />
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: count }).map((_, i) => (
            <tr key={i}>
              <td>
                <span className="who">
                  <Skeleton className="size-10 rounded-[12px] bg-[var(--jv-sub)]" />
                  <Skeleton className={`h-4 w-40 ${bar}`} />
                </span>
              </td>
              <td>
                <Skeleton className={`h-4 w-14 ${bar}`} />
              </td>
              <td>
                <Skeleton className={`h-4 w-16 ${bar}`} />
              </td>
              <td>
                <Skeleton className={`h-4 w-20 ${bar}`} />
              </td>
              <td>
                <Skeleton className={`h-4 w-24 ${bar}`} />
              </td>
              <td>
                <Skeleton className={`h-4 w-14 ${bar}`} />
              </td>
              <td>
                <Skeleton className="ml-auto size-[38px] rounded-full bg-[var(--jv-sub)]" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
