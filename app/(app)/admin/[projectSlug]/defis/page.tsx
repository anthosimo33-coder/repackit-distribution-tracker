"use client";

import { useState } from "react";
import Link from "next/link";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { useProject, useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { Skeleton } from "@/components/ui/skeleton";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { CalendarIcon, PlusIcon, TrophyIcon, UsersIcon } from "lucide-react";
import { formatDateFr } from "@/convex/dateFr";
import type { WinnerRule } from "@/convex/challengeScore";
import { CreateChallengeDialog } from "@/components/challenges/CreateChallengeDialog";
import {
  formatViews,
  statusTone,
} from "@/components/challenges/challenge-format";
import { usePermissions } from "@/components/project/use-permissions";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useChallengeLabels } from "@/components/challenges/use-challenge-labels";

export default function ChallengesPage() {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.challenges.ChallengesPage");
  const L = useChallengeLabels();
  const droitsNav = usePermissions();
  const challenges = useProjectQuery(api.challenges.listChallenges, {});
  const projectPath = useProjectPath();
  const payCurrency = useProject().project.payCurrency;
  const [createOpen, setCreateOpen] = useState(false);
  // Ancre temporelle stable au montage : `Date.now()` au render est impur.
  const [now] = useState(() => Date.now());

  // Refonte : une carte par défi (grille), comme les cartes de la maquette —
  // l'objectif en vues est le chiffre dominant ; la récompense en étiquette,
  // la règle de victoire en gris ; les places prises en barre `.pg` ; le pied
  // porte participants et échéance. La même carte sert sur mobile (elle
  // remplace la table de sept colonnes qui n'y tenait pas).
  return (
    <div className="main">
      <AdminPageHeader
        title={tr("defis")}
        subtitle={tr("operationsExceptionnellesLimiteesDansLe")}
        actions={
          <button
            type="button"
            className="wp pp h-11 px-5"
            onClick={() => setCreateOpen(true)}
          >
            <PlusIcon className="size-[18px]" />
            {tr("nouveauDefi")}
          </button>
        }
      />

      {challenges === undefined ? (
        <div className="jv-bibliotheque-cgrid">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton
              key={i}
              className="h-[300px] rounded-[28px] bg-[var(--jv-card-solid)]"
            />
          ))}
        </div>
      ) : challenges.length === 0 ? (
        <section className="card">
          <div className="jv-bibliotheque-empty">
            <span className="jv-bibliotheque-eic">
              <TrophyIcon />
            </span>
            <p>{tr("aucunDefiCreeLePremier")}</p>
          </div>
        </section>
      ) : (
        <div className="jv-bibliotheque-cgrid">
          {challenges.map((c) => {
            const slotsFinite = Number.isFinite(c.slots);
            const pct = slotsFinite && c.slots > 0
              ? Math.min(100, (c.winCount / c.slots) * 100)
              : 0;
            return (
              <article key={c._id} className="card">
                <div className="ch">
                  <Link
                    href={projectPath(`/defis/${c._id}`)}
                    prefetch={false}
                    className="cti jv-bibliotheque-cname"
                    title={c.name}
                  >
                    {c.name}
                  </Link>
                  <div className="ca">
                    <span className={statusTone(c.status)}>
                      {c.status === "active" && <i />}
                      {L.status(c.status)}
                    </span>
                  </div>
                </div>

                <div className="kl">
                  <span className="big m">
                    {tr("vues", { count: formatViews(c.targetViews, loc) })}
                  </span>
                  <span className="mut">
                    {tr("objectif")} · {L.mode(c.mode)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <span className="tg v whitespace-normal">
                    {L.reward(
                      c.reward,
                      c.winnerRule as WinnerRule,
                      c.currency ?? payCurrency,
                    )}
                  </span>
                  <span className="mut text-sm">
                    {L.winnerRule(c.winnerRule as WinnerRule)}
                  </span>
                </div>

                <div>
                  <div className="pg">
                    <i style={{ width: `${pct}%` }} />
                  </div>
                  <div className="pgl">
                    <span>{tr("gagnantes")}</span>
                    <span>
                      <b>{c.winCount}</b>
                      {slotsFinite ? ` / ${c.slots}` : " / ∞"}
                    </span>
                  </div>
                </div>

                <div className="foot">
                  <span className="inline-flex items-center gap-2">
                    <UsersIcon className="size-4" />
                    {tr("participantes")}{" "}
                    <b className="font-semibold text-[var(--jv-tx)]">
                      {c.participantCount}
                    </b>
                  </span>
                  <span className="inline-flex items-center gap-2">
                    <CalendarIcon className="size-4" />
                    {formatDateFr(c.deadline, loc)} · {L.deadline(c.deadline, now)}
                  </span>
                  {c.over && c.status === "active" && (
                    <span
                      className="st w"
                      title={tr("deadlinePasseeOuToutesLes")}
                    >
                      {tr("termineDeFait")}
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Créer un défi, c'est fixer son BUDGET et son barème
          (`challenges.money`). Animer un défi existant reste dans
          `challenges.run`, que le manager a. */}
      {droitsNav.has("challenges.money") && (
        <CreateChallengeDialog open={createOpen} onOpenChange={setCreateOpen} />
      )}
    </div>
  );
}
