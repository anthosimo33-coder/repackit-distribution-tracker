"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { useProject, useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Skeleton } from "@/components/ui/skeleton";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { toast } from "sonner";
import { ArrowLeftIcon, InfoIcon, SnowflakeIcon, TrophyIcon } from "lucide-react";
import { formatDateFr } from "@/convex/dateFr";
import { formatMoney } from "@/lib/format-rate";
import { progressRatio, type WinnerRule } from "@/convex/challengeScore";
import { ChallengeScriptsCard } from "@/components/challenges/ChallengeScriptsCard";
import { SnowCap, Snowballs } from "@/components/challenges/SnowCap";
import { ChallengeDangerActions } from "@/components/challenges/ChallengeDangerActions";
import { ChallengeParticipantsCard } from "@/components/challenges/ChallengeParticipantsCard";
import { ChallengeWinsCard } from "@/components/challenges/ChallengeWinsCard";
import {
  formatViews,
  maxCommitment,
} from "@/components/challenges/challenge-format";
import { usePermissions } from "@/components/project/use-permissions";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useChallengeLabels } from "@/components/challenges/use-challenge-labels";
import { useConvexError } from "@/lib/use-convex-error";

export default function ChallengeDetailPage() {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.challenges.ChallengeDetailPage");
  const L = useChallengeLabels();
  const droitsNav = usePermissions();
  const params = useParams<{ id: string }>();
  const id = params.id as Id<"challenges">;
  const projectPath = useProjectPath();
  // Devise de la prime : celle du BARÈME du défi (`c.currency`, résolue
  // serveur) — les créatrices qui y produisent sont payées dedans. Celle du
  // projet ne sert que de repli. Jamais un symbole en dur (cf challenge-format).
  const payCurrency = useProject().project.payCurrency;
  const data = useProjectQuery(api.challenges.getChallenge, { id });
  const preview = useProjectQuery(api.challenges.previewChallengeWinners, { id });
  const open = useProjectMutation(api.challenges.openChallenge);
  const close = useProjectMutation(api.challenges.closeChallenge);
  const evaluate = useProjectMutation(api.challengeSync.evaluateChallengeNow);
  const setRemoved = useProjectMutation(api.challenges.setChallengeVideoRemoved);
  const update = useProjectMutation(api.challenges.updateChallenge);
  const [busy, setBusy] = useState(false);
  const [now] = useState(() => Date.now());
  const grainId = "jv-bibliotheque-defi-grain";

  if (data === undefined) {
    return (
      <div className="main">
        <Skeleton className="h-[88px] w-full rounded-[28px] bg-[var(--jv-card-solid)]" />
        <div className="row">
          <Skeleton className="h-[300px] flex-[1_1_320px] rounded-[28px] bg-[var(--jv-card-solid)]" />
          <Skeleton className="h-[300px] flex-[2_1_560px] rounded-[28px] bg-[var(--jv-card-solid)]" />
        </div>
      </div>
    );
  }
  if (data === null) {
    return (
      <div className="main">
        <div className="flex">
          <BackLink href={projectPath("/defis")} />
        </div>
        <section className="card">
          <div className="jv-bibliotheque-empty">
            <span className="jv-bibliotheque-eic">
              <TrophyIcon />
            </span>
            <p>{tr("defiIntrouvable")}</p>
          </div>
        </section>
      </div>
    );
  }

  const { challenge: c, ranking, wins, videos, participantIds } = data;
  const rule = c.winnerRule as WinnerRule;
  const liveWins = wins.filter((w) => w.cancelledAt === null);
  const engagement = maxCommitment(c.reward, rule);

  async function act(
    fn: () => Promise<unknown>,
    okMsg: string,
    then?: () => void,
  ) {
    setBusy(true);
    try {
      await fn();
      toast.success(okMsg);
      then?.();
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setBusy(false);
    }
  }

  const slotsLabel =
    rule.kind === "all" ? "∞" : String(rule.kind === "first" ? 1 : rule.n);
  // HABILLAGE — le décor de CE défi seulement : la carte de statut en rouge,
  // la neige accrochée à son bord, un flocon après le titre. Rien d'autre.
  const noel = c.theme === "noel";

  // Refonte : en-tête commun (retour et actions de suppression en pilules),
  // puis la grammaire des 3 maquettes —
  //   rangée 1 : carte `.mesh` (statut, échéance, récompense, actions du
  //              cycle de vie) + carte de l'objectif (chiffre dominant, tuiles) ;
  //   rangée 2 : classement en liste `.lst` + aperçu du prochain relevé et
  //              victoires ;
  //   rangée 3 : script et participants ;
  //   puis les vidéos du défi en `.tw > table.tb`.
  return (
    <div className={noel ? "main jv-defi-noel" : "main"}>
      <AdminPageHeader
        title={
          noel ? (
            <span className="jv-defi-ttl">
              {c.name}
              <SnowflakeIcon aria-hidden="true" />
            </span>
          ) : (
            c.name
          )
        }
        subtitle={tr("vues", {
          count: formatViews(c.targetViews, loc),
          value: L.mode(c.mode),
          value2: L.reward(c.reward, rule, c.currency ?? payCurrency),
          value3: L.winnerRule(rule),
        })}
        actions={
          <>
            <BackLink href={projectPath("/defis")} />
            {/* SUPPRIMER / MASQUER — à TOUS les statuts, parce que c'est ce que le
                défi PORTE qui décide, pas l'étape où il en est. Reste un geste
                `challenges.money` : il défait un budget, ce n'est pas de
                l'animation. */}
            {droitsNav.has("challenges.money") && (
              <ChallengeDangerActions
                id={id}
                hidden={c.hiddenAt !== null}
                redirectTo={projectPath("/defis")}
              />
            )}
          </>
        }
      />

      <section className="row">
        <article
          className={
            noel
              ? "mesh jv-bibliotheque-hero jv-defi-hero-noel flex-[1_1_320px]"
              : "mesh jv-bibliotheque-hero flex-[1_1_320px]"
          }
          data-theme={c.theme ?? undefined}
        >
          {noel ? (
            <>
              <SnowCap />
              <Snowballs />
            </>
          ) : (
            <svg className="grain" aria-hidden="true">
              <filter id={grainId}>
                <feTurbulence
                  type="fractalNoise"
                  baseFrequency=".85"
                  numOctaves={3}
                  stitchTiles="stitch"
                />
                <feColorMatrix type="saturate" values="0" />
              </filter>
              <rect width="100%" height="100%" filter={`url(#${grainId})`} />
            </svg>
          )}
          <div className="mh">
            <span className="mic">
              <TrophyIcon className="size-[22px]" />
            </span>
            <div className="min-w-0">
              <h2>{L.status(c.status)}</h2>
              <p>
                {tr("deadline")} · {formatDateFr(c.deadline, loc)} ·{" "}
                {L.deadline(c.deadline, now)}
              </p>
            </div>
          </div>
          <div className="mb">
            <div className="min-w-0">
              <div className="mbig">
                {L.reward(c.reward, rule, c.currency ?? payCurrency)}
              </div>
              <span className="mchip">{L.winnerRule(rule)}</span>
            </div>
            {c.status === "draft" && (
              <button
                type="button"
                className="wp"
                disabled={busy}
                onClick={() => act(() => open({ id }), tr("defiOuvert"))}
              >
                {tr("ouvrirLeDefi")}
              </button>
            )}
            {c.status === "active" && (
              <div className="jv-bibliotheque-ctas">
                {/* Ne pas attendre 23h30 quand on vient d'ouvrir ou de corriger.
                    Passe par le MÊME chemin que le relevé nocturne — un second
                    chemin d'écriture des victoires divergerait, et ce sont des
                    primes. */}
                <button
                  type="button"
                  className="wp"
                  disabled={busy}
                  data-testid="challenge-evaluate-now"
                  onClick={() =>
                    act(async () => {
                      const r = await evaluate({ id });
                      return r;
                    }, tr("evaluationFaite"))
                  }
                >
                  {tr("evaluerMaintenant")}
                </button>
                <button
                  type="button"
                  className="jv-bibliotheque-glass"
                  disabled={busy}
                  onClick={() => act(() => close({ id }), tr("defiClos"))}
                >
                  {tr("clore")}
                </button>
              </div>
            )}
          </div>
          {droitsNav.has("challenges.money") && (
            <div className="jv-defi-hab">
              <span>{tr("habillage")}</span>
              <div className="seg" role="tablist" aria-label={tr("habillage")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={!noel}
                  disabled={busy}
                  onClick={() =>
                    noel && act(() => update({ id, theme: null }), tr("habillageRetire"))
                  }
                >
                  {tr("habillageAucun")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={noel}
                  disabled={busy}
                  data-testid="challenge-theme-noel"
                  onClick={() =>
                    !noel && act(() => update({ id, theme: "noel" }), tr("habillageNoelPose"))
                  }
                >
                  <SnowflakeIcon aria-hidden="true" />
                  {tr("habillageNoel")}
                </button>
              </div>
            </div>
          )}
        </article>

        <article className="card flex-[2_1_560px]">
          <div className="ch">
            <span className="cti">{tr("objectif")}</span>
          </div>
          <div className="kl">
            <span className="big">
              {tr("vues2", { count: formatViews(c.targetViews, loc) })}
            </span>
            <span className="mut">
              {L.mode(c.mode)} · {L.modeHelp(c.mode)}
            </span>
          </div>
          {c.description && (
            <p className="jv-bibliotheque-desc">{c.description}</p>
          )}
          <div className="tiles">
            <div className="tile">
              <span className="tl">{tr("participantes")}</span>
              <span className="tv">{ranking.length}</span>
            </div>
            <div className="tile">
              <span className="tl">{tr("gagnantesActees")}</span>
              <span className="tv">
                {liveWins.length}
                <span className="jv-bibliotheque-tvx">/ {slotsLabel}</span>
              </span>
            </div>
            <div className="tile">
              <span className="tl">{tr("engagementMax")}</span>
              <span className="tv">
                {engagement !== null
                  ? formatMoney(engagement, c.currency ?? payCurrency, loc)
                  : "—"}
              </span>
              <span className="jv-bibliotheque-note">
                {engagement !== null
                  ? tr("siToutesLesPlacesSont")
                  : rule.kind === "all"
                    ? tr("sansPlafondToutes")
                    : tr("coutReelNonRenseigne")}
              </span>
            </div>
          </div>
        </article>
      </section>

      <ChallengeScriptsCard
        challengeId={id}
        scripts={c.scripts}
        dailyLimit={c.scriptDailyLimit}
        instructions={c.instructions}
        legacy={c.legacy}
        showStats={c.status !== "draft"}
      />

      <section className="row">
        <article className="card flex-[3_1_560px]">
          <div className="ch">
            <span className="cti">{tr("classement")}</span>
          </div>
          <p className="mut -mt-2 text-sm">{tr("leMemeClassementQueCelui")}</p>
          {ranking.length === 0 ? (
            <p className="mut3 text-sm">{tr("aucuneParticipanteAjouteLesCi")}</p>
          ) : (
            <div className="lst jv-bibliotheque-lst">
              {ranking.map((r) => {
                const won = liveWins.find((w) => w.creatorId === r.creatorId);
                return (
                  <div key={r.creatorId} className="tx">
                    <span className="jv-bibliotheque-rk tabular-nums">
                      {r.rank}
                    </span>
                    <CreatorAvatar name={r.name} avatarUrl={null} jv />
                    <span className="txm">
                      <span className="n">{r.name}</span>
                      <span className="s">
                        {tr("nVideos", { count: r.videoCount })}
                      </span>
                    </span>
                    {/* Sous 760 px, la barre s'efface : l'état dit déjà si la
                        barre est franchie. */}
                    <span className="jv-bibliotheque-rpg">
                      <span className="pg block">
                        <i
                          style={{
                            width: `${progressRatio(r.score, c.targetViews) * 100}%`,
                          }}
                        />
                      </span>
                    </span>
                    <span className="m jv-bibliotheque-rsc tabular-nums">
                      {tr("vues2", { count: formatViews(r.score, loc) })}
                    </span>
                    <span className="jv-bibliotheque-rst">
                      {won ? (
                        <span className="tg v">
                          <TrophyIcon />
                          {tr("gagnante")}
                        </span>
                      ) : r.crossed ? (
                        <span className="st ok">
                          <i />
                          {tr("barreFranchie")}
                        </span>
                      ) : (
                        <span className="st n">{tr("enCours")}</span>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </article>

        <div className="flex flex-[2_1_380px] flex-col gap-4">
          {/* Ce que le prochain relevé actera. La question que l'admin se pose
              vraiment (« qui va gagner cette nuit ? ») mérite d'être répondue
              explicitement plutôt que déduite du classement. */}
          {c.status === "active" && preview && (
            <article data-testid="challenge-preview" className="card">
              <div className="ch">
                <span className="cti">{tr("auProchainReleve23h30Paris")}</span>
              </div>
              <p className="mut -mt-2 text-sm">{tr("ceQuiSeraitActeSi")}</p>
              {preview.wouldWin.length === 0 ? (
                <p className="mut3 flex items-start gap-2 text-sm">
                  <InfoIcon className="mt-0.5 size-4 shrink-0" />
                  {tr("aucuneNouvelleGagnantePersonneN")}
                </p>
              ) : (
                <div className="lst jv-bibliotheque-lst">
                  {preview.wouldWin.map((w) => (
                    <div key={w.creatorId} className="tx">
                      <CreatorAvatar name={w.name} avatarUrl={null} jv />
                      <span className="txm">
                        <span className="n">{w.name}</span>
                      </span>
                      <span className="tg v jv-bibliotheque-win">
                        <TrophyIcon />
                        {tr("vues2", { count: formatViews(w.score, loc) })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </article>
          )}
          <ChallengeWinsCard wins={wins} currency={c.currency ?? payCurrency} />
        </div>
      </section>

      <section className="row">
        <ChallengeParticipantsCard
          challengeId={id}
          participantIds={participantIds}
          locked={c.status === "closed"}
          className="flex-[1_1_440px]"
        />
      </section>

      <section className="card">
        <div className="ch">
          <span className="cti">
            {tr("videosDuDefi", { count: videos.length })}
          </span>
        </div>
        <p className="mut -mt-2 text-sm">
          {tr("videosDuDefiAide", { pricing: c.pricingName ?? "—" })}
        </p>
        {videos.length === 0 ? (
          <p className="mut3 text-sm">{tr("aucuneVideoSoumisePourL")}</p>
        ) : (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">{tr("creatrice")}</th>
                  <th scope="col">{tr("vues3")}</th>
                  <th scope="col">{tr("statut")}</th>
                  <th scope="col">{tr("compteAuScore")}</th>
                  <th scope="col" />
                </tr>
              </thead>
              <tbody>
                {videos.map((v) => (
                  <tr key={v.assignmentId}>
                    <th scope="row">
                      <span className="who">
                        <CreatorAvatar name={v.creatorName} avatarUrl={null} jv />
                        {v.creatorName}
                      </span>
                    </th>
                    <td className="tabular-nums">{formatViews(v.views, loc)}</td>
                    <td className="mut">{v.status}</td>
                    <td>
                      {v.counted ? (
                        <span className="st ok">
                          <i />
                          {tr("oui")}
                        </span>
                      ) : v.removedAt !== null ? (
                        <span className="st n">{tr("retireeDuDefi")}</span>
                      ) : (
                        <span className="st n">{tr("pasEncorePubliee")}</span>
                      )}
                    </td>
                    <td className="nu">
                      {/* RETIRER n'est pas SUPPRIMER : la vidéo reste publiée,
                          payée et trackée, seul son apport au score disparaît.
                          Sans ce geste, le seul moyen de corriger un score serait
                          de supprimer la publication — qui emporterait
                          l'historique, les relevés et la trace de paie. */}
                      <button
                        type="button"
                        className="sp disabled:opacity-50"
                        disabled={busy}
                        onClick={() =>
                          act(
                            () =>
                              setRemoved({
                                assignmentId: v.assignmentId,
                                removed: v.removedAt === null,
                              }),
                            v.removedAt === null
                              ? tr("videoRetireeDuDefiElle")
                              : tr("videoReintegreeAuDefi"),
                          )
                        }
                      >
                        {v.removedAt === null
                          ? tr("retirerDuDefi")
                          : tr("reintegrer")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function BackLink({ href }: { href: string }) {
  const tr = useTranslations("admin.challenges.BackLink");
  return (
    <Link href={href} className="ol">
      <ArrowLeftIcon className="size-[18px]" />
      {tr("defis")}
    </Link>
  );
}
