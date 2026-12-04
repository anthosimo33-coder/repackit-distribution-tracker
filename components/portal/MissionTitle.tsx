"use client";

import { useTranslations } from "next-intl";

/**
 * LE TITRE D'UNE MISSION, partout où la créatrice la croise : son HOOK entre
 * guillemets (« Il like ses photos à 2 h du matin »), sinon le nom de campagne
 * ou de format.
 *
 * POURQUOI. Toutes les missions d'une campagne portaient le même nom : dans
 * « Missions » comme sur l'accueil, on ne savait laquelle était laquelle qu'en
 * l'ouvrant. Le hook est propre à chaque vidéo (cf convex/missionHook). Une
 * seule fonction pour tous les écrans : la ligne de liste et la fiche qu'elle
 * ouvre doivent dire la même chose.
 */
export function useMissionTitle() {
  const t = useTranslations("portal.mission");
  return (a: { hook?: string | null; formatName: string }): string =>
    a.hook ? t("quoted", { hook: a.hook }) : a.formatName;
}
