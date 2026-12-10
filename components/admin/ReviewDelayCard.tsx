"use client";

import { useTranslations } from "next-intl";
import { ClockIcon, TimerIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { Skeleton } from "@/components/ui/skeleton";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useIsMobile } from "@/components/layout/use-is-mobile";
import { decoupeDuree, type Fenetre } from "@/convex/reviewDelay";
import { cn } from "@/lib/utils";
import { VisageAv } from "@/components/creators/VisageAv";

/**
 * Une durée lisible (« 45 min », « 3 h 05 », « 2 j 4 h ») dans la langue de
 * l'écran — le découpage est la règle pure de convex/reviewDelay.
 */
export function useFormatDuree(): (ms: number) => string {
  const tr = useTranslations("admin.validation.duree");
  return (ms) => {
    const d = decoupeDuree(ms);
    if (d.unite === "minutes") return tr("minutes", { m: d.m });
    if (d.unite === "heures") {
      return d.m === 0
        ? tr("heuresRondes", { h: d.h })
        : tr("heures", { h: d.h, m: String(d.m).padStart(2, "0") });
    }
    return d.h === 0 ? tr("joursRonds", { j: d.j }) : tr("jours", { j: d.j, h: d.h });
  };
}

/**
 * Les teintes des avatars de la maquette (Dashboard, Analytics, Paiements) :
 * des tons sourds, lisibles sous un texte blanc dans les deux thèmes.
 */
const AVATAR_TEINTES = [
  "#7C5CBF",
  "#4E5D7A",
  "#3F7468",
  "#8A5A78",
  "#2F6D8C",
  "#8C6A3E",
  "#5B4E9E",
  "#6E6E7A",
  "#6B5FA8",
];

/**
 * Avatar rond à initiales (`.av` de la maquette) — les écrans du groupe
 * Validation (file, envois ratés, publiées, bonus, rushes, vidéos supprimées)
 * n'ont pas la photo du créateur : ses initiales, sur une teinte stable tirée
 * de son nom (le même nom garde la même couleur d'un écran à l'autre).
 *
 * Une initiale pour un nom d'un mot (« Alice » → A), deux sinon (« Marie Da
 * Silva » → MS), comme la maquette. `aria-hidden` : le nom est écrit à côté.
 */
export function InitialAvatar({ name, className }: { name: string; className?: string }) {
  const mots = name.trim().split(/[\s/]+/).filter(Boolean);
  const premiere = (mot: string) => Array.from(mot)[0] ?? "";
  const initiales =
    mots.length === 0
      ? "?"
      : mots.length === 1
        ? premiere(mots[0])
        : premiere(mots[0]) + premiere(mots[mots.length - 1]);
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <VisageAv
      nom={name}
      className={cn("av", className)}
      style={{ background: AVATAR_TEINTES[h % AVATAR_TEINTES.length] }}
    >
      {initiales.toUpperCase()}
    </VisageAv>
  );
}

type Ligne = { cle: string; label: string; f: Fenetre };

const JOUR_MS = 86_400_000;

/**
 * TEMPS DE RÉPONSE de la Validation — de l'envoi d'une vidéo à « Valider » ou
 * « Refuser ». Trois fenêtres (7 derniers jours, les 7 d'avant pour comparer,
 * 30 jours), la plus longue attente de la file en cours, et le détail par
 * personne dès que plusieurs décident.
 *
 * Carte de la refonte : un tableau `.tb` (la moyenne, colonne dominante, en
 * gras), les personnes en second groupe du même tableau, l'attente en cours en
 * pastille dans l'en-tête, les deux phrases de méthode en pied de carte.
 *
 * Même bloc que la file (`review.manage`) : la carte ne peut pas faire tomber
 * l'écran pour quelqu'un qui voit la file.
 */
export function ReviewDelayCard({
  plusLongueAttente,
}: {
  /** La vidéo de la file qui attend depuis le plus longtemps (heure d'entrée connue). */
  plusLongueAttente: { ms: number; createatrice: string } | null;
}) {
  const tr = useTranslations("admin.validation.ReviewDelayCard");
  const loc = useIntlLocale();
  const duree = useFormatDuree();
  const isMobile = useIsMobile();
  const data = useProjectQuery(api.videoReviews.getReviewDelay, {});

  if (data === undefined) return <Skeleton className="h-72 w-full rounded-[28px]" />;

  const cellule = (ms: number | null) => (ms === null ? "—" : duree(ms));
  const part = (p: number | null) => (p === null ? "—" : tr("pourcent", { p: Math.round(p * 100) }));
  const periodes: Ligne[] = [
    { cle: "review-delay-7j", label: tr("septJours"), f: data.septJours },
    { cle: "review-delay-7j-avant", label: tr("septJoursAvant"), f: data.septJoursAvant },
    { cle: "review-delay-30j", label: tr("trenteJours"), f: data.trenteJours },
  ];
  // Par personne : seulement quand plusieurs décident — seule, la ligne
  // répéterait celle des 30 jours.
  const personnes: Ligne[] =
    data.parPersonne.length > 1
      ? data.parPersonne.map((p) => ({ cle: `review-delay-personne-${p.userId ?? "?"}`, label: p.nom ?? tr("sansNom"), f: p }))
      : [];

  // Téléphone : une rangée par période, les chiffres en dessous — un tableau à
  // six colonnes y défilerait de côté et cacherait « Plus long ».
  const listeMobile = (lignes: Ligne[], avatar: boolean) => (
    <ul className="jv-validation-mlist">
      {lignes.map(({ cle, label, f }) => (
        <li key={cle} data-testid={cle}>
          <div className="l1">
            <span className="who">
              {avatar && <InitialAvatar name={label} />}
              <span>{label}</span>
            </span>
            <span className="v" data-testid={`${cle}-moyenne`}>
              {cellule(f.moyenneMs)}
            </span>
          </div>
          <dl>
            <div><dt>{tr("videos")}</dt><dd data-testid={`${cle}-videos`}>{f.videos}</dd></div>
            <div><dt>{tr("mediane")}</dt><dd>{cellule(f.medianeMs)}</dd></div>
            <div><dt>{tr("rapide")}</dt><dd>{part(f.partRapide)}</dd></div>
            <div><dt>{tr("plusLong")}</dt><dd data-testid={`${cle}-plus-long`}>{cellule(f.plusLongMs)}</dd></div>
          </dl>
        </li>
      ))}
    </ul>
  );
  const rangee = ({ cle, label, f }: Ligne, avatar: boolean) => (
    <tr key={cle} data-testid={cle}>
      <th>
        {avatar ? (
          <span className="who">
            <InitialAvatar name={label} />
            {label}
          </span>
        ) : (
          label
        )}
      </th>
      <td className="nu" data-testid={`${cle}-videos`}>
        {f.videos}
      </td>
      <td className="nu b" data-testid={`${cle}-moyenne`}>
        {cellule(f.moyenneMs)}
      </td>
      <td className="nu m2">{cellule(f.medianeMs)}</td>
      <td className="nu m2">{part(f.partRapide)}</td>
      <td className="nu m2" data-testid={`${cle}-plus-long`}>
        {cellule(f.plusLongMs)}
      </td>
    </tr>
  );

  return (
    <section className="card" data-testid="review-delay">
      <div className="ch">
        <h2 className="cti">
          <TimerIcon aria-hidden />
          {tr("titre")}
        </h2>
        {plusLongueAttente !== null && (
          <div className="ca">
            {/* Au-delà d'un jour, en ambre : un créateur attend. */}
            <span
              data-testid="review-delay-attente"
              className={cn("jv-validation-chip", plusLongueAttente.ms > JOUR_MS && "w")}
            >
              <ClockIcon aria-hidden />
              {tr("attenteEnCours", {
                duree: duree(plusLongueAttente.ms),
                createatrice: plusLongueAttente.createatrice,
              })}
            </span>
          </div>
        )}
      </div>

      {data.mesureDepuis === null ? (
        <p className="jv-validation-text" data-testid="review-delay-empty">
          {tr("aucuneMesure")}
        </p>
      ) : isMobile ? (
        <div>
          {listeMobile(periodes, false)}
          {personnes.length > 0 && (
            <div data-testid="review-delay-personnes">
              <p className="jv-validation-mgrp">{tr("parPersonne")}</p>
              {listeMobile(personnes, true)}
            </div>
          )}
        </div>
      ) : (
        <div className="tw">
          <table className="tb">
            <thead>
              <tr>
                <th>{tr("periode")}</th>
                <th className="nu">{tr("videos")}</th>
                <th className="nu on">{tr("moyenne")}</th>
                <th className="nu">{tr("mediane")}</th>
                <th className="nu">{tr("rapide")}</th>
                <th className="nu">{tr("plusLong")}</th>
              </tr>
            </thead>
            <tbody>{periodes.map((l) => rangee(l, false))}</tbody>
            {personnes.length > 0 && (
              <tbody data-testid="review-delay-personnes">
                <tr className="grp">
                  <th colSpan={6}>
                    {tr("parPersonne")}
                  </th>
                </tr>
                {personnes.map((l) => rangee(l, true))}
              </tbody>
            )}
          </table>
        </div>
      )}

      <div className="jv-validation-notes">
        <p>{tr("explication")}</p>
        {data.mesureDepuis !== null && (
          <p>
            {tr("mesureDepuis", {
              date: new Date(data.mesureDepuis).toLocaleDateString(loc),
            })}
          </p>
        )}
      </div>
    </section>
  );
}
