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
 * TÊTE DU CYCLE — les trois de tête, le classement complet à un clic.
 *
 * ─── POURQUOI REPLIER ────────────────────────────────────────────────────────
 * Le podium occupait ~470 px avant la première ligne de la liste : sur l'écran
 * d'un projet de dix-sept créatrices, on ouvrait « Créateurs » et on ne voyait
 * aucune créatrice. Pire, il rendait DEUX FOIS les mêmes personnes — podium plus
 * rang 4+, puis le tableau juste dessous, dans un autre ordre et un autre
 * langage visuel.
 *
 * Le classement n'est pas supprimé pour autant : la carte montre les trois de
 * tête (l'information qu'on regarde vraiment en passant) en tuiles `.tile`, et
 * la liste complète reste à un clic. Les GAINS, eux, redescendent dans le
 * tableau en tant que colonne — c'est là qu'ils se comparent ligne à ligne.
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
}: {
  data: LeaderboardEntry[] | undefined;
  /** Devise de la PAIE créatrices (dollars). Absente ⇒ montant sans symbole. */
  currency?: string | null;
  /** Photo de profil déjà chargée par l'annuaire (sinon initiales). */
  avatarDe?: (creatorId: string) => string | null;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.creators.CycleLeaderStrip");
  const [ouvert, setOuvert] = useState(false);

  if (data === undefined) {
    return <Skeleton className="h-[150px] w-full rounded-[28px]" />;
  }
  // Aucun classement (personne n'a encore publié) : pas de carte vide. La
  // liste en dessous dit déjà tout ce qu'il y a à dire.
  if (data.length === 0) return null;

  const top = data.slice(0, 3);

  return (
    <section className="card jv-createurs-lead">
      <div className="ch">
        <span className="cti">
          <TrophyIcon className="i" aria-hidden />
          {tr("teteDuCycle")}
        </span>
        <div className="ca">
          <button
            type="button"
            className="ol"
            onClick={() => setOuvert((o) => !o)}
            aria-expanded={ouvert}
          >
            {ouvert ? tr("replier") : tr("classementComplet")}
            <ChevronDownIcon
              aria-hidden
              className={cn("transition-transform", ouvert && "rotate-180")}
            />
          </button>
        </div>
      </div>
      <ul className="tiles">
        {top.map((e) => (
          <li key={e.creatorId} className="tile">
            <span className={cn("jv-createurs-rk", e.rank === 1 && "on")}>
              {e.rank}
            </span>
            <CreatorAvatar
              name={e.name}
              avatarUrl={avatarDe?.(e.creatorId) ?? null}
              jv
            />
            <span className="txm">
              <span className="n">{e.name}</span>
            </span>
            <span className="tv">
              {formatMoney(e.totalDue, e.currency ?? currency, loc)}
            </span>
          </li>
        ))}
      </ul>
      {ouvert && (
        <LeaderboardSection data={data} currency={currency} avatarDe={avatarDe} />
      )}
    </section>
  );
}
