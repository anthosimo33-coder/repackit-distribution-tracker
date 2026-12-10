"use client";

import { BookmarkIcon } from "lucide-react";
import { useTranslations } from "next-intl";

export function InspirationsEmptyState({
  onCreate,
}: {
  onCreate: () => void;
}) {
  const tr = useTranslations("admin.library.InspirationsEmptyState");
  return (
    <div className="jv-bibliotheque-empty">
      <span className="jv-bibliotheque-eic">
        <BookmarkIcon />
      </span>
      <h2>{tr("aucuneInspiration")}</h2>
      <p>{tr("captureUneVideoOuUn")}</p>
      <button type="button" className="wp pp mt-1 h-11 px-5" onClick={onCreate}>
        {tr("nouvelleInspiration")}
      </button>
    </div>
  );
}
