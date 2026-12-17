"use client";

import { useMemo, useState } from "react";
import { api } from "@/convex/_generated/api";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { classeDrapeau } from "@/components/analytics/hub/marketVerdictUi";
import { countryFlag } from "@/lib/countries";
import { PlatformLogo } from "@/components/PlatformLogo";
import { cn } from "@/lib/utils";

/**
 * PHOTOS DE PROFIL DES COMPTES — `compteId` → URL, pour l'écran Comptes.
 *
 * Une seule query pour toute la page (Convex partage l'abonnement entre les
 * lignes, la carte des chauffes et la file de validation). La query ne rend
 * que les comptes AVEC photo : les autres gardent leur initiale. Même garde
 * (`accounts.manage`) que `listComptes`, qui porte l'écran : si l'une passe,
 * l'autre aussi.
 */
export function usePhotosComptes(): ReadonlyMap<string, string> {
  const photos = useProjectQuery(api.comptes.listPhotosComptes, {});
  return useMemo(
    () => new Map((photos ?? []).map((p) => [p.compteId as string, p.avatarUrl])),
    [photos],
  );
}

/** Huit teintes sourdes pour les initiales — une par handle, stable. */
const TEINTES = 8;

/** Teinte stable d'un nom (hachage FNV-1a). */
export function teinteDe(nom: string): string {
  let h = 2166136261;
  for (let i = 0; i < nom.length; i++) h = Math.imul(h ^ nom.charCodeAt(i), 16777619);
  return `t${(h >>> 0) % TEINTES}`;
}

/** Première lettre ou chiffre d'un handle ou d'un nom (« @ines.vlog » → « I »). */
export function initialeDe(nom: string): string {
  const m = nom.match(/[\p{L}\p{N}]/u);
  return m ? m[0].toUpperCase() : "?";
}

/**
 * La photo ronde d'un COMPTE, avec le logo de sa plateforme en pastille.
 *
 * Sans photo — ou quand l'URL casse (lien CDN expiré) — l'initiale du handle
 * sur une teinte stable : même mécanique de repli que `VisageAv`. Décorative
 * (`aria-hidden`) : le handle et la plateforme sont toujours écrits à côté.
 */
export function PdpCompte({
  handle,
  plateforme,
  url,
  taille = 44,
}: {
  handle: string;
  plateforme: string;
  url: string | null | undefined;
  /** 44 dans la table, 40 dans les listes (carte des chauffes, file de validation). */
  taille?: 40 | 44;
}) {
  const [casse, setCasse] = useState<string | null>(null);
  const photo = url != null && casse !== url;
  return (
    <span className="pdpw" aria-hidden="true">
      <span
        data-avatar={photo ? "photo" : "initiale"}
        className={cn("pdp", taille === 44 && "s44", !photo && ["ini", teinteDe(handle)])}
      >
        {photo ? (
          // Un rond de 40 à 44 px servi à la bonne taille : pas d'optimiseur
          // d'images (idiome de VisageAv).
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={url}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setCasse(url)}
          />
        ) : (
          initialeDe(handle)
        )}
      </span>
      <PlatformLogo plateforme={plateforme} size={18} className="pb" />
    </span>
  );
}

/**
 * Drapeau d'un pays : le drapeau DESSINÉ de la maquette quand il existe
 * (`.fl.f-xx`), sinon l'emoji. Rien quand le pays est absent.
 */
export function Drapeau({ code }: { code: string | null | undefined }) {
  const classe = classeDrapeau(code);
  if (classe !== null) return <span className={cn(classe, "drp")} aria-hidden="true" />;
  const emoji = countryFlag(code);
  return emoji === null ? null : (
    <span className="drp-e" aria-hidden="true">
      {emoji}
    </span>
  );
}
