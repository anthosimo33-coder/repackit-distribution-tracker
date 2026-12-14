"use client";

import { useTranslations } from "next-intl";

/**
 * Le HOOK d'une mission entre guillemets (« Il like ses photos à 2 h du
 * matin »), sinon le nom de campagne ou de format.
 *
 * Depuis le retour à l'espace d'avant la refonte (14/12), les écrans nomment
 * une mission par sa campagne (`useMissionName` ci-dessous) ; cette forme ne
 * sert plus qu'à la vidéo en plus, qui n'a pas d'autre nom.
 */
export function useMissionTitle() {
  const t = useTranslations("portal.mission");
  return (a: { hook?: string | null; formatName: string }): string =>
    a.hook ? t("quoted", { hook: a.hook }) : a.formatName;
}

/**
 * LE NOM D'UNE MISSION dans l'espace d'avant la refonte (retour du 14/12) : le
 * nom de campagne ou de format, comme avant. Seule exception, la VIDÉO EN PLUS :
 * ni campagne ni format, son hook est son seul nom (sinon « — »).
 */
export function useMissionName() {
  const title = useMissionTitle();
  return (a: { initiative?: string; hook?: string | null; formatName: string }): string =>
    a.initiative === "creator" ? title(a) : a.formatName;
}
