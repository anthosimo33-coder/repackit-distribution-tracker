"use client";

import { Suspense } from "react";
import { TrackerListSection } from "@/components/tracker/TrackerListSection";
import { Skeleton } from "@/components/ui/skeleton";
import { NewFormatButton } from "@/components/nouveau/NewFormatButton";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";

/**
 * Page ScreenRecorders (Batch D).
 *
 * Calque /shorts avec mediaType="screenrecorder". Le tracker affiche en
 * plus la colonne image (thumbnail) et la colonne titre (cf
 * SCREENRECORDER_COLUMNS dans TrackerListSection). Bouton "Nouveau
 * ScreenRecorder" pré-sélectionne le modal Nouveau.
 */
export default function ScreenRecorderPage() {
  return (
    <div className="main">
      <AdminPageHeader
        title="ScreenRecorders"
        actions={<NewFormatButton format="screenrecorder" />}
      />
      <Suspense fallback={<Skeleton className="h-96 w-full rounded-[28px]" />}>
        <TrackerListSection mediaType="screenrecorder" />
      </Suspense>
    </div>
  );
}
