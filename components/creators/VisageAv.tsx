"use client";

import { useMemo, useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";
import { api } from "@/convex/_generated/api";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { usePermissions } from "@/components/project/use-permissions";
import { cn } from "@/lib/utils";
import { CreatorAvatar } from "./CreatorAvatar";

/** Nom comparable : accents, casse et espaces ne séparent pas deux écritures d'un même nom. */
function cleDeNom(nom: string): string {
  return nom.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Nom → photo de profil, pour les ronds qui ne connaissent que le nom.
 *
 * Une seule query pour toute la page (Convex partage l'abonnement entre les
 * ronds). Lue SEULEMENT quand on sait que le bloc Créateurs est accordé : une
 * query gardée qui lève ferait tomber l'écran entier. Un nom porté par deux
 * créatrices n'a pas de photo — mieux vaut des initiales qu'un mauvais visage.
 */
export function useVisage(nom: string): string | null {
  const droits = usePermissions();
  const visages = useProjectQuery(
    api.creators.listVisages,
    droits.chargement || !droits.has("creators.read") ? "skip" : {},
  );
  const parNom = useMemo(() => {
    const m = new Map<string, string | null>();
    for (const v of visages ?? []) {
      const cle = cleDeNom(v.nom);
      m.set(cle, m.has(cle) ? null : v.avatarUrl);
    }
    return m;
  }, [visages]);
  return parNom.get(cleDeNom(nom)) ?? null;
}

/**
 * Créatrice CONNUE (son id, pas seulement son nom) → sa photo. Même lecture
 * partagée que `useVisage`, sans l'ambiguïté des homonymes.
 */
export function useVisageDe(creatorId: string): string | null {
  const droits = usePermissions();
  const visages = useProjectQuery(
    api.creators.listVisages,
    droits.chargement || !droits.has("creators.read") ? "skip" : {},
  );
  return useMemo(
    () => visages?.find((v) => v.creatorId === creatorId)?.avatarUrl ?? null,
    [visages, creatorId],
  );
}

/**
 * `CreatorAvatar` pour un écran dont les lignes ne portent pas la photo (fiche
 * mission, liste Assignments sur téléphone) : la photo vient de `useVisageDe`,
 * les initiales restent le repli. Avant le 11/12, ces deux endroits passaient
 * `avatarUrl={null}` en dur — d'où « JC » au lieu du visage de la créatrice.
 */
export function CreatorAvatarDe({
  creatorId,
  ...props
}: { creatorId: string } & Omit<ComponentProps<typeof CreatorAvatar>, "avatarUrl">) {
  const avatarUrl = useVisageDe(creatorId);
  return <CreatorAvatar {...props} avatarUrl={avatarUrl} />;
}

/**
 * Le rond `.av` d'une créatrice : sa photo quand on l'a, sinon le contenu
 * donné (ses initiales, sur la teinte de l'appelant). `aria-hidden` : le nom
 * est toujours écrit à côté.
 */
export function VisageAv({
  nom,
  className,
  style,
  children,
}: {
  nom: string;
  className?: string;
  style?: CSSProperties;
  /** Ce qu'on montre sans photo : les initiales. */
  children: ReactNode;
}) {
  const url = useVisage(nom);
  const [casse, setCasse] = useState<string | null>(null);
  const photo = url !== null && casse !== url;
  return (
    <span
      aria-hidden="true"
      data-avatar={photo ? "photo" : "initiales"}
      className={cn(className, photo && "overflow-hidden")}
      style={style}
    >
      {photo ? (
        // Un rond de 28 à 48 px, servi à la bonne taille : pas d'optimiseur
        // d'images (idiome de CreatorAvatar).
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setCasse(url)}
          className="size-full rounded-[inherit] object-cover"
        />
      ) : (
        children
      )}
    </span>
  );
}
