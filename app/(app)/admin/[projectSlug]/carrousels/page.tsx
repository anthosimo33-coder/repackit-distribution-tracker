"use client";

import { Suspense } from "react";
import { TrackerListSection } from "@/components/tracker/TrackerListSection";
import { Skeleton } from "@/components/ui/skeleton";
import { NewFormatButton } from "@/components/nouveau/NewFormatButton";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";

/**
 * Page Carrousels (Batch B).
 *
 * Wrapper mince autour de TrackerListSection avec mediaType implicite.
 * Le bouton "Nouveau Carrousel" déclenche le modal NouveauModal pré-
 * sélectionné carousel (Batch C — via ?nouveau=open&format=carousel).
 */
export default function CarrouselsPage() {
  return (
    <div className="main">
      <AdminPageHeader
        title="Carrousels"
        actions={<NewFormatButton format="carousel" />}
      />
      <Suspense fallback={<Skeleton className="h-96 w-full rounded-[28px]" />}>
        <TrackerListSection mediaType="carousel" />
      </Suspense>
    </div>
  );
}
