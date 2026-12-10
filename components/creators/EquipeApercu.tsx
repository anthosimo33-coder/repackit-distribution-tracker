"use client";

import { UsersIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { CreatorStatus } from "@/lib/creator-status";

/**
 * « L'ÉQUIPE EN UN COUP D'ŒIL » — la répartition des créateurs par statut.
 *
 * Une barre de pilules (une par statut, longueur = effectif) puis la légende
 * chiffrée, dans les couleurs que reprennent la pilule de statut et l'anneau des
 * visages du tableau (cf `TEINTE_STATUT`). Ordre de LECTURE, pas celui du cycle
 * de vie : ceux qui travaillent d'abord, ceux qui sont sortis en dernier.
 *
 * Compte TOUTE l'équipe visible de l'utilisateur, pas la liste filtrée : la
 * carte décrit l'équipe, les filtres décrivent ce qu'on regarde en dessous.
 */
const ORDRE: { statut: CreatorStatus; cle: Cle; barre: string; point: string }[] = [
  { statut: "active", cle: "actifs", barre: "a", point: "var(--jv-pos)" },
  { statut: "onboarding", cle: "onboarding", barre: "o", point: "var(--jv-createurs-info)" },
  { statut: "invited", cle: "invites", barre: "iv", point: "var(--jv-warn)" },
  { statut: "paused", cle: "enPause", barre: "p", point: "var(--jv-tx3)" },
  { statut: "churned", cle: "partis", barre: "c", point: "var(--jv-neg)" },
];
type Cle = "actifs" | "onboarding" | "invites" | "enPause" | "partis";

export function EquipeApercu({ statuts }: { statuts: CreatorStatus[] }) {
  const tr = useTranslations("admin.creators.EquipeApercu");
  const effectif = new Map<CreatorStatus, number>();
  for (const s of statuts) effectif.set(s, (effectif.get(s) ?? 0) + 1);
  const lignes = ORDRE.map((o) => ({
    ...o,
    n: effectif.get(o.statut) ?? 0,
    libelle: tr(o.cle, { count: effectif.get(o.statut) ?? 0 }),
  }));

  return (
    <section className="card jv-createurs-equipe">
      <div className="ch">
        <span className="cti">
          <UsersIcon className="i l" aria-hidden />
          {tr("titre")}
        </span>
      </div>
      <div
        className="jv-createurs-barre"
        role="img"
        aria-label={lignes.map((l) => `${l.n} ${l.libelle}`).join(", ")}
      >
        {lignes
          .filter((l) => l.n > 0)
          .map((l) => (
            <i key={l.statut} className={l.barre} style={{ flex: l.n }} />
          ))}
      </div>
      <ul className="jv-createurs-leg">
        {lignes.map((l) => (
          <li key={l.statut}>
            <i aria-hidden style={{ background: l.point }} />
            <b>{l.n}</b>
            {l.libelle}
          </li>
        ))}
      </ul>
    </section>
  );
}
