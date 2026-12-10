"use client";

import { useTranslations } from "next-intl";
import { countryFlag, countryName } from "@/lib/countries";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Noms de pays pour les mots-clés du warmup : le nom seul (« États-Unis »,
 * « Liste États-Unis »), et le nom AVEC son article quand la phrase le demande
 * (« les comptes qui visent les États-Unis »). Les articles sont ceux de l'écran
 * Scripts (30 pays) ; au-delà, la phrase dit « ce pays » plutôt qu'une faute.
 */
export function usePays() {
  const loc = useIntlLocale();
  const ts = useTranslations("admin.scripts.ScriptsPage");
  return {
    nom: (code: string) => countryName(code, loc) ?? code,
    drapeau: (code: string) => countryFlag(code),
    avecArticle: (code: string) => {
      const cle = `paysAvecArticle.${code}` as "paysAvecArticle.FR";
      return ts.has(cle) ? ts(cle) : ts("cePays");
    },
  };
}
