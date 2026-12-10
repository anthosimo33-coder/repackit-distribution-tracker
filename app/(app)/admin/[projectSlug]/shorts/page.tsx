"use client";

import { Suspense } from "react";
import Link from "next/link";
import { TrackerListSection } from "@/components/tracker/TrackerListSection";
import { Skeleton } from "@/components/ui/skeleton";
import { NewFormatButton } from "@/components/nouveau/NewFormatButton";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { LibraryIcon } from "lucide-react";

/**
 * Page Shorts (Batch B).
 *
 * Calque /carrousels avec mediaType="short". Bouton "Nouveau Short"
 * déclenche le modal NouveauModal pré-sélectionné short. Bouton "Bibliothèque
 * sources" → sous-route /shorts/sources (anti-shadowban : matrice sourceId).
 */
export default function ShortsPage() {
  const projectPath = useProjectPath();
  return (
    <div className="main">
      <AdminPageHeader
        title="Shorts"
        actions={
          <>
            <Link href={projectPath("/shorts/sources")} className="jv-scripts-hb">
              <LibraryIcon />
              Bibliothèque sources
            </Link>
            <NewFormatButton format="short" />
          </>
        }
      />
      <Suspense fallback={<Skeleton className="h-96 w-full rounded-[28px]" />}>
        <TrackerListSection mediaType="short" />
      </Suspense>
    </div>
  );
}
