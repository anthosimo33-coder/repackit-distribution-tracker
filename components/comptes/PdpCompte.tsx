"use client";

import { useMemo, useState } from "react";
import { api } from "@/convex/_generated/api";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { classeDrapeau } from "@/components/analytics/hub/marketVerdictUi";
import { countryFlag } from "@/lib/countries";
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
 * Logo d'une plateforme au trait, pour la pastille posée sur la photo (`.pb`).
 * Les tracés de la maquette des retouches ; une plateforme inconnue retombe
 * sur « @ ».
 */
export function GlyphePlateforme({ plateforme }: { plateforme: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={TRACES[plateforme] ?? TRACE_AROBASE} />
    </svg>
  );
}

const TRACE_AROBASE =
  "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8";

const TRACES: Record<string, string> = {
  TikTok: "M14 4v10.5a3.5 3.5 0 1 1-3-3.46M14 4c.5 2.5 2.2 4 5 4",
  Instagram:
    "M7 3h10a4 4 0 0 1 4 4v10a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V7a4 4 0 0 1 4-4zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM17.5 6.5h.01",
  Snapchat:
    "M12 3c3 0 5 2.2 5 5v2.5l2 .8-2 1.2c.5 1.5 2 2.5 3 3-1.5.8-3 .5-3.5 1.5S15 19 12 19s-3.5-1-4.5-2-2-.7-3.5-1.5c1-.5 2.5-1.5 3-3l-2-1.2 2-.8V8c0-2.8 2-5 5-5z",
  Facebook:
    "M15 3h-2.5A3.5 3.5 0 0 0 9 6.5V10H6v4h3v7h4v-7h3l1-4h-4V7a1 1 0 0 1 1-1h2z",
  YouTube:
    "M3.5 8.5a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3zM10.5 9.5v5l4-2.5z",
};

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
      <span className="pb">
        <GlyphePlateforme plateforme={plateforme} />
      </span>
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
