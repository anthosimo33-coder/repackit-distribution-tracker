"use client";

import type { FunctionReturnType } from "convex/server";
import { SendIcon, TrophyIcon } from "lucide-react";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { useProject } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { Skeleton } from "@/components/ui/skeleton";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/lib/format-rate";
import { formatCycleRange } from "@/lib/pay-cycle";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useTranslations } from "next-intl";

/**
 * Leaderboard des créateurs d'un projet, classés sur les gains (`totalDue`) du
 * cycle J+30 EN COURS de chaque créateur.
 *
 * `LeaderboardSection` est PRÉSENTATIONNEL (prend `data`) → utilisé par la vue
 * admin (`CreatorLeaderboard`, source `api.payments.leaderboard`, et le bandeau
 * « Tête du cycle » de l'annuaire). Le portail créateur ne l'utilise plus : la
 * créatrice ne reçoit que le top 5 et sa ligne (cf convex/leaderboardView). Le
 * `rank` et le `isMe` viennent du serveur.
 *
 * Refonte admin (décembre 2026) : le podium à piédestaux or/argent/bronze
 * devient la liste `.lst` de la maquette — rang en pastille, rond teinté, nom,
 * fenêtre du cycle, montant à droite. Mêmes données, mêmes lignes, dans le
 * langage du reste de l'app interne (classes actives sous `.jv` seulement).
 */

export type LeaderboardEntry = FunctionReturnType<
  typeof api.payments.leaderboard
>[number];

/** Pastille « Toi » pour repérer sa propre ligne. */
function MePill() {
  const tlb = useTranslations("leaderboard");
  return <span className="tg v">{tlb("me")}</span>;
}

export function LeaderboardSection({
  data,
  title,
  subtitle,
  selfInvite = false,
  currency,
  avatarDe,
}: {
  data: LeaderboardEntry[] | undefined;
  title?: string;
  subtitle?: string;
  /** Portail : affiche une invitation si l'appelant n'est pas (encore) classé. */
  selfInvite?: boolean;
  /** Devise de la PAIE créatrices (dollars) — admin: payCurrency, portail:
   *  current.payCurrency. Threadée dans la liste. */
  currency?: string | null;
  /** Photo de profil d'un créateur, quand l'écran appelant l'a déjà chargée
   *  (l'annuaire) ; sinon les initiales. */
  avatarDe?: (creatorId: string) => string | null;
}) {
  const tlb = useTranslations("leaderboard");
  // Les défauts ne peuvent pas vivre dans la signature : `tlb` est un hook.
  const heading = title ?? tlb("cycleTitle");
  const subheading = subtitle ?? tlb("cycleSubtitle");
  const meRanked = data?.some((e) => e.isMe) ?? false;
  const showInvite =
    selfInvite && data !== undefined && data.length > 0 && !meRanked;

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">
          {heading}
        </h2>
        <p className="text-sm text-[var(--jv-tx3)]">{subheading}</p>
      </div>
      {showInvite && <SelfInviteBanner />}
      {data === undefined ? (
        <LeaderboardSkeleton />
      ) : data.length === 0 ? (
        <EmptyLeaderboard />
      ) : (
        <LeaderboardBody entries={data} currency={currency} avatarDe={avatarDe} />
      )}
    </section>
  );
}

/** Vue admin — self-contained (source api.payments.leaderboard, scopé projet). */
export function CreatorLeaderboard() {
  const data = useProjectQuery(api.payments.leaderboard, {});
  // Devise de la PAIE créatrices (dollars) — source admin (ProjectProvider).
  const payCurrency = useProject().project.payCurrency;
  return <LeaderboardSection data={data} currency={payCurrency} />;
}

function LeaderboardBody({
  entries,
  currency,
  avatarDe,
}: {
  entries: LeaderboardEntry[];
  /** Devise de la PAIE créatrices (dollars), threadée depuis LeaderboardSection. */
  currency?: string | null;
  avatarDe?: (creatorId: string) => string | null;
}) {
  // `entries` déjà triées + rankées côté serveur. Deux colonnes sur écran
  // large : la liste se lit de haut en bas, colonne par colonne.
  const moitie = Math.ceil(entries.length / 2);
  const colonnes = [entries.slice(0, moitie), entries.slice(moitie)].filter(
    (c) => c.length > 0,
  );
  return (
    <div className="jv-createurs-board">
      {colonnes.map((col, i) => (
        <ul key={i} className="lst">
          {col.map((e) => (
            <ListRow
              key={e.creatorId}
              entry={e}
              currency={currency}
              avatarUrl={avatarDe?.(e.creatorId) ?? null}
            />
          ))}
        </ul>
      ))}
    </div>
  );
}

function ListRow({
  entry,
  currency,
  avatarUrl,
}: {
  entry: LeaderboardEntry;
  currency?: string | null;
  avatarUrl: string | null;
}) {
  const loc = useIntlLocale();
  return (
    <li className="tx">
      <span className={cn("jv-createurs-rk", entry.rank <= 3 && "on")}>
        {entry.rank}
      </span>
      <CreatorAvatar name={entry.name} avatarUrl={avatarUrl} jv />
      <div className="txm">
        <span className={cn("n", entry.isMe && "jv-createurs-me")}>
          {entry.name} {entry.isMe && <MePill />}
        </span>
        <span className="s">
          {formatCycleRange(entry.cycleStart, entry.cycleEnd, loc)}
        </span>
      </div>
      <span className="m">
        {formatMoney(entry.totalDue, entry.currency ?? currency, loc)}
      </span>
    </li>
  );
}

function SelfInviteBanner() {
  const tlb = useTranslations("leaderboard");
  return (
    <div className="flex items-center gap-3 rounded-[18px] bg-[var(--jv-v-bg)] px-4 py-3 text-sm text-[var(--jv-v-tx)]">
      <SendIcon className="size-5 shrink-0" />
      <p>{tlb("publishFirst")}</p>
    </div>
  );
}

function EmptyLeaderboard() {
  const tlb = useTranslations("leaderboard");
  return (
    <div className="jv-createurs-empty">
      <TrophyIcon aria-hidden />
      <p>{tlb("noneYet")}</p>
    </div>
  );
}

function LeaderboardSkeleton() {
  return (
    <div className="flex flex-col gap-3">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex items-center gap-3">
          <Skeleton className="size-6 rounded-full" />
          <Skeleton className="size-9 rounded-full" />
          <Skeleton className="h-4 flex-1" />
          <Skeleton className="h-4 w-16" />
        </div>
      ))}
    </div>
  );
}
