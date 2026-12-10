"use client";

import { useState } from "react";
import { ChevronDownIcon, TrophyIcon } from "lucide-react";
import {
  LeaderboardSection,
  type LeaderboardEntry,
} from "@/components/admin/leaderboard/CreatorLeaderboard";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { formatMoney } from "@/lib/format-rate";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * TÊTE DU CYCLE — le podium des trois premiers, le classement complet à un clic.
 *
 * ─── LE PODIUM (maquette du 10/12) ───────────────────────────────────────────
 * Trois marches côte à côte, la première plus large et teintée : le visage
 * (56 px) et sa médaille de rang, le nom, ses posts, puis les gains du cycle en
 * gros — c'est LE chiffre de la carte. La carte partage sa rangée avec
 * « L'équipe en un coup d'œil ».
 *
 * Les vues de la maquette (« 412 posts · 4,7 M vues ») ne sont pas servies par
 * `payments.leaderboard` : on montre les posts, déjà chargés par l'annuaire.
 *
 * ─── LE CLASSEMENT COMPLET ───────────────────────────────────────────────────
 * Il s'ouvre dans sa PROPRE carte, pleine largeur, sous la rangée : dans la
 * carte du podium (7/12 de la largeur), ses deux colonnes n'auraient pas la
 * place. Le composant rend donc deux cartes sœurs, posées dans le `.row` de
 * l'appelant — `flex-basis: 100%` fait passer la seconde à la ligne.
 *
 * ─── UNE SEULE LECTURE POUR DEUX USAGES ──────────────────────────────────────
 * `data` est fournie par l'appelant (`CreatorsDirectory`), qui s'en sert aussi
 * pour la colonne « Gains du cycle ». Refaire `useProjectQuery` ici lancerait la
 * même query deux fois sur le même écran.
 */
export function CycleLeaderStrip({
  data,
  currency,
  avatarDe,
  postsDe,
}: {
  data: LeaderboardEntry[] | undefined;
  /** Devise de la PAIE créatrices (dollars). Absente ⇒ montant sans symbole. */
  currency?: string | null;
  /** Photo de profil déjà chargée par l'annuaire (sinon initiales). */
  avatarDe?: (creatorId: string) => string | null;
  /** Nombre de posts publiés, déjà chargé par l'annuaire (`null` = inconnu). */
  postsDe?: (creatorId: string) => number | null;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.creators.CycleLeaderStrip");
  const [ouvert, setOuvert] = useState(false);

  if (data === undefined) {
    return <Skeleton className="jv-createurs-tete h-[305px] rounded-[28px]" />;
  }
  // Aucun classement (personne n'a encore publié) : pas de carte vide. La
  // carte « équipe » prend alors toute la rangée.
  if (data.length === 0) return null;

  const top = data.slice(0, 3);

  return (
    <>
      <section className="card jv-createurs-tete">
        <div className="ch">
          <span className="cti">
            <TrophyIcon className="i l" aria-hidden />
            {tr("teteDuCycle")}
          </span>
          <div className="ca">
            <button
              type="button"
              className="dd jv-createurs-ddb"
              onClick={() => setOuvert((o) => !o)}
              aria-expanded={ouvert}
            >
              {ouvert ? tr("replier") : tr("classementComplet")}
              <ChevronDownIcon
                aria-hidden
                className={cn("i s transition-transform", ouvert && "rotate-180")}
              />
            </button>
          </div>
        </div>
        <ol className="jv-createurs-podium">
          {top.map((e) => {
            const posts = postsDe?.(e.creatorId) ?? null;
            return (
              <li
                key={e.creatorId}
                className={cn("jv-createurs-marche", e.rank === 1 && "first")}
              >
                <span className="jv-createurs-visage">
                  <CreatorAvatar
                    name={e.name}
                    avatarUrl={avatarDe?.(e.creatorId) ?? null}
                    jv
                  />
                  <span className="jv-createurs-rang">{e.rank}</span>
                </span>
                <span className="t">
                  <b>{e.name}</b>
                  {posts !== null && <span>{tr("posts", { count: posts })}</span>}
                </span>
                <span className="g">
                  {formatMoney(e.totalDue, e.currency ?? currency, loc)}
                </span>
              </li>
            );
          })}
        </ol>
      </section>
      {ouvert && (
        <section className="card jv-createurs-classement">
          <LeaderboardSection data={data} currency={currency} avatarDe={avatarDe} />
        </section>
      )}
    </>
  );
}
