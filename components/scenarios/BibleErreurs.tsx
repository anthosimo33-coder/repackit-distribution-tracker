"use client";

import { useTranslations } from "next-intl";
import { AlertTriangleIcon, CheckCircle2Icon } from "lucide-react";
import type { ErreurBible } from "@/convex/scenarioBible";

/** Au-delà, la liste noierait l'éditeur : on dit combien il en reste. */
const MAX_AFFICHEES = 12;

/**
 * Les erreurs d'une bible, en clair : le champ fautif (« ecran_choc[2][0] ») et
 * ce qui ne va pas. Les codes viennent de convex/scenarioBible.
 */
export function BibleErreurs({ erreurs }: { erreurs: readonly ErreurBible[] | null }) {
  const t = useTranslations("admin.scripts.ScenarioErreur");
  if (erreurs === null) return null;
  if (erreurs.length === 0) {
    return (
      <p className="flex items-center gap-2 text-sm font-medium text-[var(--jv-pos)]" data-testid="bible-ok">
        <CheckCircle2Icon className="size-4" aria-hidden />
        {t("valide")}
      </p>
    );
  }
  const phrase = (e: ErreurBible): string => {
    const p = e.params ?? {};
    switch (e.code) {
      case "json":
        return p.ligne !== undefined ? t("jsonLigne", { ligne: p.ligne, colonne: p.colonne ?? 1 }) : t("json");
      case "nb_messages":
        return p.n !== undefined ? t("nbEcran", { min: p.min!, max: p.max!, n: p.n }) : t("nbElements");
      case "type":
        return t("type", { valeurs: String(p.valeurs ?? "") });
      case "date":
      case "horodatage":
      case "horodatage_secondes":
        return t(e.code, { valeur: String(p.valeur ?? "") });
      case "ecran_jour":
        return t("ecran_jour", { fin: String(p.fin ?? "") });
      default:
        return t(e.code);
    }
  };
  return (
    // Le rouge de `.st.r` en bloc (coins 18). Classes par jetons seulement : ce bloc
    // s'affiche aussi dans la fenêtre « Importer une bible », rendue hors de `.jv`.
    <div
      className="space-y-2 rounded-[18px] bg-[var(--jv-neg-bg)] px-4 py-3.5 text-sm text-[var(--jv-tx)]"
      data-testid="bible-erreurs"
    >
      <p className="flex items-center gap-2 font-semibold text-[var(--jv-neg)]">
        <AlertTriangleIcon className="size-4" aria-hidden />
        {t("titre", { count: erreurs.length })}
      </p>
      <ul className="space-y-1.5 leading-relaxed">
        {erreurs.slice(0, MAX_AFFICHEES).map((e, i) => (
          <li key={`${e.chemin}-${e.code}-${i}`} data-testid="bible-erreur">
            <code className="rounded-md bg-[var(--jv-card-solid)] px-1.5 py-px font-mono text-xs">
              {e.chemin || t("racine")}
            </code>{" "}
            {phrase(e)}
          </li>
        ))}
      </ul>
      {erreurs.length > MAX_AFFICHEES && (
        <p className="text-[13px] text-[var(--jv-neg)]">{t("autres", { count: erreurs.length - MAX_AFFICHEES })}</p>
      )}
    </div>
  );
}
