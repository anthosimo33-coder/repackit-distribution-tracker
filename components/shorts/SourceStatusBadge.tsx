"use client";

import { Fragment } from "react";
import { useQuery } from "convex/react";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { formatDate } from "@/lib/format";
import { InfoIcon, TriangleAlertIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { PlatformLabel } from "@/components/PlatformLogo";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * SourceStatusBadge — indicateur informatif du statut multi-plateforme d'un
 * sourceId (étape Hook du modal nouveau Short). Lit getSourceStatus.
 *
 * - source inédite (exists=false) → message neutre "toutes plateformes dispo".
 * - source existante → liste des publications par plateforme + plateformes
 *   encore disponibles. Style amber (avertissement) : un repost cross-plateforme
 *   est légitime mais doit être conscient (anti-shadowban).
 */
export function SourceStatusBadge({ sourceId }: { sourceId: string }) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.common.SourceStatusBadge");
  const trimmed = sourceId.trim();
  const status = useProjectQuery(
    api.publications.getSourceStatus,
    trimmed ? { sourceId } : "skip",
  );

  if (!trimmed) return null;
  if (status === undefined) {
    return (
      <div className="rounded-[14px] border border-[var(--jv-line)] bg-[var(--jv-sub)] px-3 py-2 text-xs text-[var(--jv-tx3)]">
        {tr("verificationDeLaSource")}
      </div>
    );
  }

  if (!status.exists) {
    return (
      <div
        className={cn(
          "flex items-start gap-2 rounded-[14px] border px-3 py-2 text-xs",
          "border-[var(--jv-line)] bg-[var(--jv-sub)] text-[var(--jv-tx2)]",
        )}
      >
        <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--jv-tx3)]" />
        <span>
          {tr("sourceInediteToutesLesPlateformes")}
        </span>
      </div>
    );
  }

  const posted = status.publications.map((p, i) => (
    <Fragment key={i}>
      {i > 0 && " + "}
      <PlatformLabel plateforme={p.plateforme} />
      {` (${p.carouselId} ${p.compte} ${formatDate(p.datePubli, loc)})`}
    </Fragment>
  ));

  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-[14px] border px-3 py-2 text-xs",
        "border-transparent bg-[var(--jv-warn-bg)] text-[var(--jv-warn)]",
      )}
    >
      <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0 text-[var(--jv-warn)]" />
      <div className="space-y-0.5">
        <div>
          <span className="font-medium">{tr("dejaPosteSur")}</span> {posted}.
        </div>
        {status.availablePlatforms.length > 0 ? (
          <div>
            <span className="font-medium">{tr("disponible")}</span>{" "}
            {status.availablePlatforms.map((p, i) => (
              <Fragment key={p}>
                {i > 0 && ", "}
                <PlatformLabel plateforme={p} />
              </Fragment>
            ))}
            .
          </div>
        ) : (
          <div className="font-medium">
            {tr("couvertureCompleteTiktokInstagramYoutube")}
          </div>
        )}
      </div>
    </div>
  );
}
