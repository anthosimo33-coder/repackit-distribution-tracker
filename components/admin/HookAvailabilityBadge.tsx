"use client";

import { formatDateFr } from "@/convex/dateFr";
import type { HookAvailability } from "@/convex/hookAvailability";
import { PlatformLogo } from "@/components/PlatformLogo";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Pastille de disponibilité d'un hook POUR UNE CRÉATRICE.
 *
 * ⚠️ Le libellé dit « fait PAR [créatrice] SUR [plateforme] », jamais « sur
 * [compte] ». Le compte n'est pas le grain de la règle : « déjà fait » porte
 * sur (créatrice, plateforme) et sur le combo entier. Nommer le compte
 * laisserait croire à une contrainte qui n'existe pas.
 *
 * « Déjà fait » est une INFORMATION depuis le 11/11/2026 (le hook reste
 * assignable, cf convex/hookAvailability) ; seul le cooldown est en orange.
 */
export function HookAvailabilityBadge({
  availability,
}: {
  availability: HookAvailability;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.scripts.HookAvailabilityBadge");
  if (availability.kind === "free") {
    return (
      <span className="tg g jv-scripts-tgs shrink-0">{tr("libre")}</span>
    );
  }
  if (availability.kind === "cooldown") {
    return (
      <span
        className="tg a jv-scripts-tgs shrink-0"
        title={tr("fenetreDeCooldownAL")}
      >
        {tr("cooldown", { date: formatDateFr(availability.until, loc) })}
      </span>
    );
  }
  return (
    <span
      className="tg jv-scripts-tg0 jv-scripts-tgs shrink-0"
      title={tr("dejaFaitParCetteCreatrice")}
    >
      {availability.creatorName} ·{" "}
      <PlatformLogo plateforme={availability.platform} className="mr-[0.4em]" />
      {availability.platform}
      {availability.at !== null ? ` · ${formatDateFr(availability.at, loc)}` : ""}
    </span>
  );
}
