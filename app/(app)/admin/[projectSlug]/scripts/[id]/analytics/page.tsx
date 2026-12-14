"use client";

import { useMemo, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import {
  useProjectQuery,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Skeleton } from "@/components/ui/skeleton";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { InfoHint } from "@/components/scripts/InfoHint";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import { JUGEABLE_THRESHOLD } from "@/lib/scriptStats";
import { parseComboKey } from "@/lib/scriptCombos";
import { KIND_LABEL_KEYS } from "@/lib/scriptAssembly";
import { AssignScriptCampaignDialog } from "@/components/admin/AssignScriptCampaignDialog";
import type { ReplaySource } from "@/components/admin/ChosenComboPicker";
import {
  PostsList,
  sortTrackerPosts,
  type TrackerPost,
  type SortKey,
  type SortDir,
} from "@/components/tracker/PostsList";
import {
  ArrowLeftIcon,
  TrophyIcon,
  ChevronDownIcon,
  SparklesIcon,
  TrendingUpIcon,
  TrendingDownIcon,
  FlameIcon,
  MinusIcon,
  RepeatIcon,
  ScaleIcon,
  ListOrderedIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";

type Window = "j3" | "j7" | "j14" | "j30";
// Libellé « J+3 » / « D+3 » : `admin.common.dayOffset`.
const WINDOWS: { key: Window; days: number }[] = [
  { key: "j3", days: 3 },
  { key: "j7", days: 7 },
  { key: "j14", days: 14 },
  { key: "j30", days: 30 },
];

type BrickPerf = FunctionReturnType<typeof api.scriptAnalytics.perfByBrick>[number];
type ComboPerf = FunctionReturnType<typeof api.scriptAnalytics.perfByCombo>[number];
type Decisions = FunctionReturnType<typeof api.scriptDecision.campaignDecisions>;
type Dimension = Decisions["dimensions"][number];
type BrickDecision = Dimension["decisions"][number];
type StrongSignal = Decisions["strongSignals"][number];

// Libellés de brique : repris des clés de `scriptAssembly` (source unique)
// plutôt que redéclarés — c'est ce qui rendait « CTA » présent en double ici
// après le renommage.
const KIND_LABEL_KEY: Record<string, string> = { ...KIND_LABEL_KEYS };

const DIMENSION_LABEL_KEY: Record<string, string> = {
  hook: KIND_LABEL_KEYS.hook,
  flux: KIND_LABEL_KEYS.flux,
  cta: KIND_LABEL_KEYS.cta,
  notif: KIND_LABEL_KEYS.notif,
};

/**
 * Sections du détail : les 3 briques du combo, + la NOTIF dès que la campagne
 * en a (brique optionnelle hors combo) — c'est la section qui dit laquelle fait
 * les vues. Une campagne sans notif n'a pas de section vide en plus.
 */
function detailKinds(bricks: readonly { kind: string }[]): string[] {
  const kinds = ["hook", "flux", "cta"];
  return bricks.some((b) => b.kind === "notif") ? [...kinds, "notif"] : kinds;
}

export default function ScriptAnalyticsPage() {
  const tr = useTranslations("admin.scripts.ScriptAnalyticsPage");
  const tDay = useTranslations("admin.common");
  const params = useParams<{ id: string }>();
  const campaignId = params.id as Id<"scriptCampaigns">;
  const projectPath = useProjectPath();
  const [window, setWindow] = useState<Window>("j7");

  const campaign = useProjectQuery(api.scripts.getCampaign, { id: campaignId });
  const bricks = useProjectQueryEnVeille(api.scriptAnalytics.perfByBrick, {
    campaignId,
    window,
  });
  const combos = useProjectQueryEnVeille(api.scriptAnalytics.perfByCombo, {
    campaignId,
    window,
  });
  const decisions = useProjectQueryEnVeille(api.scriptDecision.campaignDecisions, {
    campaignId,
    window,
  });

  const loading =
    bricks === undefined ||
    combos === undefined ||
    decisions === undefined;
  const windowDays = WINDOWS.find((w) => w.key === window)?.days;
  const windowLabel =
    windowDays === undefined ? "" : tDay("dayOffset", { days: windowDays });

  return (
    <div className="main">
      <AdminPageHeader
        title={`${tr("analytics")}${campaign ? ` — ${campaign.name}` : ""}`}
        subtitle={
          <Link
            href={projectPath(`/scripts/${campaignId}`)}
            prefetch={false}
            className="jv-scripts-back"
          >
            <ArrowLeftIcon />
            {tr("retourALaCampagne")}
          </Link>
        }
        actions={<WindowSelector value={window} onChange={setWindow} />}
      />

      {loading ? (
        <>
          <Skeleton className="h-64 w-full rounded-[28px]" />
          <Skeleton className="h-96 w-full rounded-[28px]" />
        </>
      ) : (
        <>
          {/* S4 — l'ACTIONNABLE en haut : verdicts + signaux à valider. */}
          <DecisionsSection decisions={decisions} windowLabel={windowLabel} />

          {/* S3 — chiffres bruts, inchangés, sous les décisions. */}
          {combos.length > 0 && (
            <section className="card">
              <div className="ch">
                <h2 className="cti">
                  <ListOrderedIcon className="size-5" aria-hidden />
                  {tr("detailDesChiffres")}
                </h2>
                <InfoHint
                  text={`${tr("medianesBrutesParVariableEt")} ${tr("performanceParVariableDeScript", { JUGEABLE_THRESHOLD: JUGEABLE_THRESHOLD })}`}
                />
              </div>
              {detailKinds(bricks).map((kind) => (
                <BrickSection
                  key={kind}
                  kind={kind}
                  bricks={bricks.filter((b) => b.kind === kind)}
                  campaignId={campaignId}
                  window={window}
                  windowLabel={windowLabel}
                />
              ))}
              <ComboSection
                combos={combos}
                campaignId={campaignId}
                campaignName={campaign?.name ?? ""}
              />
            </section>
          )}
        </>
      )}
    </div>
  );
}

function WindowSelector({
  value,
  onChange,
}: {
  value: Window;
  onChange: (w: Window) => void;
}) {
  const tr = useTranslations("admin.scripts.WindowSelector");
  const tDay = useTranslations("admin.common");
  return (
    <div
      className="seg jv-scripts-seg"
      role="group"
      aria-label={tr("fenetreDeVues")}
    >
      {WINDOWS.map((w) => (
        <button
          key={w.key}
          type="button"
          onClick={() => onChange(w.key)}
          aria-pressed={value === w.key}
        >
          {tDay("dayOffset", { days: w.days })}
        </button>
      ))}
    </div>
  );
}

// ─── S4 : Décisions (verdicts + signaux forts) ───────────────────────────────

const VERDICT_ORDER: Record<string, number> = {
  a_pousser: 0,
  a_couper: 1,
  neutre: 2,
  en_test: 3,
};

/** Écart signé en % (ex. "+30 %", "−40 %"), aligné sur le moteur. */
function signedPct(fraction: number, locale: string): string {
  const sign = fraction >= 0 ? "+" : "−";
  // L'espace avant « % » est une règle typographique FRANÇAISE.
  const pct = locale.startsWith("fr") ? " %" : "%";
  return `${sign}${Math.round(Math.abs(fraction) * 100)}${pct}`;
}

/** Ratio médiane/pairs (ex. "×2,3"), null si non calculable. */
function ratioText(
  median: number | null,
  peerMedian: number | null,
  locale: string,
): string | null {
  if (median === null || peerMedian === null || peerMedian <= 0) return null;
  return `×${formatNumber(Math.round((median / peerMedian) * 10) / 10, locale)}`;
}

function VerdictBadge({ verdict }: { verdict: BrickDecision["verdict"] }) {
  const tr = useTranslations("admin.scripts.VerdictBadge");
  switch (verdict) {
    case "a_pousser":
      return (
        <span className="tg g">
          <TrendingUpIcon aria-hidden />
          {tr("aPousser")}
        </span>
      );
    case "a_couper":
      return (
        <span className="tg r">
          <TrendingDownIcon aria-hidden />
          {tr("aCouper")}
        </span>
      );
    case "neutre":
      return (
        <span className="tg jv-scripts-tg0">
          <MinusIcon aria-hidden />
          {tr("neutre")}
        </span>
      );
    default:
      return <span className="tg a">{tr("enTest")}</span>;
  }
}

/**
 * Phrase de reco prête à lire (verbe d'action en tête) — la phrase vit dans
 * `admin.scripts.decision.<verdict>`, l'écart en est un paramètre.
 */
function useDecisionHeadline() {
  const t = useTranslations("admin.scripts.decision");
  const loc = useIntlLocale();
  return (d: BrickDecision): string => {
    const r = ratioText(d.viewsMedian, d.peerMedian, loc);
    const ecart = d.deltaVsPeerMedian !== null ? signedPct(d.deltaVsPeerMedian, loc) : "";
    switch (d.verdict) {
      case "a_pousser":
        return t("aPousser", {
          label: d.label,
          posts: d.postCount,
          ratio: r ?? "",
          hasRatio: r ? "yes" : "no",
        });
      case "a_couper":
        return t("aCouper", {
          label: d.label,
          posts: d.postCount,
          ecart,
          hasEcart: ecart ? "yes" : "no",
        });
      case "neutre":
        return t("neutre", {
          label: d.label,
          posts: d.postCount,
          ecart,
          hasEcart: ecart ? "yes" : "no",
        });
      default:
        return t("enTest", { label: d.label, posts: d.postCount, seuil: JUGEABLE_THRESHOLD });
    }
  };
}

function DecisionRow({ d }: { d: BrickDecision }) {
  const loc = useIntlLocale();
  const decisionHeadline = useDecisionHeadline();
  const actionable = d.verdict === "a_pousser" || d.verdict === "a_couper";
  return (
    <div className={cn("jv-scripts-dec", actionable && "act")}>
      <VerdictBadge verdict={d.verdict} />
      <p>{decisionHeadline(d)}</p>
      <b className="tabular-nums">{formatNumber(d.viewsMedian, loc)}</b>
    </div>
  );
}

function DimensionBlock({ dimension }: { dimension: Dimension }) {
  const tKind = useTranslations("admin.scripts.brickKind");
  if (dimension.decisions.length === 0) return null;
  const sorted = [...dimension.decisions].sort(
    (a, b) =>
      (VERDICT_ORDER[a.verdict] ?? 9) - (VERDICT_ORDER[b.verdict] ?? 9) ||
      (b.viewsMedian ?? -1) - (a.viewsMedian ?? -1),
  );
  return (
    <div className="flex flex-col gap-1">
      <h3 className="jv-scripts-cap">
        {DIMENSION_LABEL_KEY[dimension.kind]
          ? tKind(DIMENSION_LABEL_KEY[dimension.kind] as "hook")
          : dimension.kind}
      </h3>
      <div className="jv-scripts-lines">
        {sorted.map((d) => (
          <DecisionRow key={d.key} d={d} />
        ))}
      </div>
    </div>
  );
}

/** État « pas encore jugeable » — message de collecte + brique la plus avancée. */
function CollectState({
  decisions,
  windowLabel,
}: {
  decisions: Decisions;
  windowLabel: string;
}) {
  const tr = useTranslations("admin.scripts.CollectState");
  if (decisions.totalPosts === 0) {
    return (
      <div className="jv-scripts-empty">
        <ScaleIcon />
        <p>
          <b>{tr("aucunePublicationDeScriptMesuree", { windowLabel: windowLabel })}</b>
        </p>
        <p className="max-w-md">{tr("essaieUneAutreFenetreOu")}</p>
      </div>
    );
  }

  // Brique la plus avancée vers le seuil (encouragement / repère).
  let lead: BrickDecision | null = null;
  for (const dim of decisions.dimensions) {
    for (const d of dim.decisions) {
      if (d.postCount > (lead?.postCount ?? -1)) lead = d;
    }
  }

  return (
    <div className="jv-scripts-empty">
      <ScaleIcon />
      <p>
        <b>{tr("encoreEnCollecteDeDonnees")}</b>
      </p>
      <p className="max-w-md">
        {tr("lesRecommandationsApparaitrontDesQu", { JUGEABLE_THRESHOLD: JUGEABLE_THRESHOLD })}
      </p>
      {lead && lead.postCount > 0 && (
        <span className="tg jv-scripts-tg0">
          {tr("briqueLaPlusAvancee", { label: lead.label, postCount: lead.postCount, JUGEABLE_THRESHOLD: JUGEABLE_THRESHOLD })}
        </span>
      )}
    </div>
  );
}

function StrongSignalsBlock({ signals }: { signals: StrongSignal[] }) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.scripts.StrongSignalsBlock");
  return (
    <section className="card">
      <div className="ch">
        <h3 className="cti">
          <FlameIcon className="size-5 text-[var(--jv-warn)]" aria-hidden />
          {tr("signauxFortsAValider")}
        </h3>
        <InfoHint text={tr("briquesCombosQuiExplosentLa")} />
      </div>
      <div className="jv-scripts-lines">
        {signals.map((s) => (
          <div key={s.key} className="jv-scripts-combo">
            <div className="min-w-0 flex-1">
              <p>{s.label}</p>
              <span className="text-[13.5px] text-[var(--jv-tx3)]">
                {tr("laMedianeDeCampagnePosts", { value: formatNumber(Math.round(s.multipleOfGlobal * 10) / 10, loc), postCount: s.postCount })}
              </span>
            </div>
            <b className="tabular-nums">{formatNumber(s.viewsMedian, loc)}</b>
          </div>
        ))}
      </div>
    </section>
  );
}

function DecisionsSection({
  decisions,
  windowLabel,
}: {
  decisions: Decisions;
  windowLabel: string;
}) {
  const tr = useTranslations("admin.scripts.DecisionsSection");
  return (
    <>
      <section className="card">
        <div className="ch">
          <h2 className="cti">
            <ScaleIcon className="size-5" aria-hidden />
            {tr("decisions")}
          </h2>
          <InfoHint
            text={tr("recommandationsDeBulkTestingA", { windowLabel: windowLabel })}
          />
          <div className="ca">
            <span className="tg v">{windowLabel}</span>
          </div>
        </div>

        {decisions.anyJudgeable ? (
          <div className="flex flex-col gap-5">
            {decisions.dimensions.map((dim) => (
              <DimensionBlock key={dim.kind} dimension={dim} />
            ))}
          </div>
        ) : (
          <CollectState decisions={decisions} windowLabel={windowLabel} />
        )}
      </section>

      {decisions.strongSignals.length > 0 && (
        <StrongSignalsBlock signals={decisions.strongSignals} />
      )}
    </>
  );
}

/** Statut de données (badge) + intitulé "en test (N/50)". */
function StatusBadge({
  status,
  postCount,
}: {
  status: "en_test" | "jugeable";
  postCount: number;
}) {
  const tr = useTranslations("admin.scripts.StatusBadge");
  if (status === "jugeable") {
    return (
      <span className="tg jv-scripts-tg0">
        {tr("posts", { postCount: postCount })}
      </span>
    );
  }
  return (
    <span className="tg a">
      {tr("enTest", { postCount: postCount, JUGEABLE_THRESHOLD: JUGEABLE_THRESHOLD })}
    </span>
  );
}

/** Barre comparative + médiane + statut. winner = surligné (jugeable gagnant). */
function MetricRow({
  label,
  sublabel,
  median,
  postCount,
  status,
  maxMedian,
  winner,
}: {
  label: string;
  sublabel?: string;
  median: number | null;
  postCount: number;
  status: "en_test" | "jugeable";
  maxMedian: number;
  winner: boolean;
}) {
  const loc = useIntlLocale();
  const pct =
    median !== null && maxMedian > 0
      ? Math.max(2, (median / maxMedian) * 100)
      : 0;
  return (
    <div className="jv-scripts-met">
      <div className="h">
        <p>
          {winner && <TrophyIcon aria-hidden />}
          <span>{label}</span>
          {sublabel && (
            <em className="shrink-0 text-[13px] not-italic text-[var(--jv-tx3)]">
              {sublabel}
            </em>
          )}
        </p>
        <b className="tabular-nums">{formatNumber(median, loc)}</b>
        <StatusBadge status={status} postCount={postCount} />
      </div>
      <div className="jv-scripts-bar">
        <i className={cn(winner && "hi")} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Indice du gagnant : brique JUGEABLE de médiane max. -1 si aucune jugeable. */
function winnerIndex(rows: { median: number | null; jugeable: boolean }[]): number {
  let best = -1;
  let bestMed = -Infinity;
  rows.forEach((r, i) => {
    if (r.jugeable && r.median !== null && r.median > bestMed) {
      bestMed = r.median;
      best = i;
    }
  });
  return best;
}

function BrickSection({
  kind,
  bricks,
  campaignId,
  window,
  windowLabel,
}: {
  kind: string;
  bricks: BrickPerf[];
  campaignId: Id<"scriptCampaigns">;
  window: Window;
  windowLabel: string;
}) {
  const tr = useTranslations("admin.scripts.BrickSection");
  const tKind = useTranslations("admin.scripts.brickKind");
  const rows = bricks.map((b) => ({
    median: b.viewsMedian,
    jugeable: b.status === "jugeable",
  }));
  const wIdx = winnerIndex(rows);
  const maxMedian = Math.max(0, ...bricks.map((b) => b.viewsMedian ?? 0));

  return (
    <div className="flex flex-col gap-2">
      <h3 className="jv-scripts-cap">
        {KIND_LABEL_KEY[kind] ? tKind(KIND_LABEL_KEY[kind] as "hook") : kind}
      </h3>
      {bricks.length === 0 ? (
        <p className="jv-scripts-sub text-center text-[14px] text-[var(--jv-tx3)]">
          {tr("aucuneBriqueActive")}
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {bricks.map((b, i) => (
            <div key={b.brickId} className="flex flex-col gap-1.5">
              <MetricRow
                label={b.label}
                median={b.viewsMedian}
                postCount={b.postCount}
                status={b.status}
                maxMedian={maxMedian}
                winner={i === wIdx}
              />
              <BrickDrilldown
                campaignId={campaignId}
                brickId={b.brickId}
                window={window}
                windowLabel={windowLabel}
                postCount={b.postCount}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Drill-down sous une variable de brique (flux/cta) : au dépli, charge les posts
 * RÉELS qui l'utilisent à la FENÊTRE courante (postsForBrick) et les rend via le
 * présentational partagé PostsList. Mêmes posts que ceux qui produisent la
 * médiane/verdict de la variable (même passe gatherCampaignViews, même fenêtre,
 * posts mesurés à J+X). La query n'est déclenchée qu'à l'ouverture ("skip" sinon).
 */
function BrickDrilldown({
  campaignId,
  brickId,
  window,
  windowLabel,
  postCount,
}: {
  campaignId: Id<"scriptCampaigns">;
  brickId: Id<"scriptBricks">;
  window: Window;
  windowLabel: string;
  postCount: number;
}) {
  const tr = useTranslations("admin.scripts.BrickDrilldown");
  const [open, setOpen] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("vues");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  const posts = useProjectQuery(
    api.scriptAnalytics.postsForBrick,
    open ? { campaignId, brickId, window } : "skip",
  ) as TrackerPost[] | undefined;

  const sorted = useMemo(
    () => sortTrackerPosts(posts ?? [], sortKey, sortDir),
    [posts, sortKey, sortDir],
  );

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("desc");
    }
  }

  // Une variable sans post mesuré à la fenêtre n'a rien à auditer (c'est aussi
  // pourquoi sa médiane est absente à cette fenêtre) → pas de dépli, note claire.
  if (postCount === 0) {
    return (
      <p className="pl-4 text-[13px] text-[var(--jv-tx3)]">
        {tr("aucunPostMesureA", { windowLabel: windowLabel })}
      </p>
    );
  }

  return (
    <div className="flex flex-col pl-4">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="jv-scripts-more"
      >
        <ChevronDownIcon aria-hidden />
        {open
          ? tr("masquerLesPosts")
          : tr("voirLesPostMesureA", { postCount: postCount, windowLabel: windowLabel })}
      </button>
      {open &&
        (posts === undefined ? (
          <Skeleton className="mt-2 h-40 w-full rounded-[18px]" />
        ) : posts.length === 0 ? (
          <p className="mt-2 text-[13px] text-[var(--jv-tx3)]">
            {tr("aucunPostMesureA", { windowLabel: windowLabel })}
          </p>
        ) : (
          <div className="mt-2">
            <PostsList
              posts={sorted}
              sortKey={sortKey}
              sortDir={sortDir}
              onToggleSort={toggleSort}
            />
          </div>
        ))}
    </div>
  );
}

function ComboSection({
  combos,
  campaignId,
  campaignName,
}: {
  combos: ComboPerf[];
  campaignId: Id<"scriptCampaigns">;
  campaignName: string;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.scripts.ComboSection");
  const [open, setOpen] = useState(false);
  // « Rejouer » un combo : combo source sélectionné (payload construit côté client
  // depuis ComboPerf — perf agrégée, pas de source unique donc replayedFrom absent).
  const [replayCombo, setReplayCombo] = useState<ComboPerf | null>(null);
  const top = combos.slice(0, 20);

  const replaySource: ReplaySource | null = (() => {
    if (!replayCombo) return null;
    const parsed = parseComboKey(replayCombo.comboKey);
    if (!parsed) return null;
    return {
      campaignId,
      campaignName,
      bricks: {
        hookBrickId: parsed.hookBrickId as Id<"scriptBricks">,
        fluxBrickId: parsed.fluxBrickId as Id<"scriptBricks">,
        ctaBrickId: parsed.ctaBrickId as Id<"scriptBricks">,
      },
      sourceAssignmentId: null,
      sourceAssembledScript: null,
      perf: {
        kind: "combo",
        viewsMedian: replayCombo.viewsMedian,
        postCount: replayCombo.postCount,
      },
    };
  })();

  return (
    <div className="flex flex-col gap-2 border-t border-[var(--jv-line)] pt-4">
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="jv-scripts-more jv-scripts-cap !text-[12px]"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          <ChevronDownIcon aria-hidden />
          {tr("combosComplets", { count: combos.length })}
        </button>
        <InfoHint
          text={tr("laPlupartDesCombosPrecis", { JUGEABLE_THRESHOLD: JUGEABLE_THRESHOLD })}
        />
      </div>
      {open && (
        <div className="jv-scripts-lines">
          {top.map((c) => (
            <div key={c.comboKey} className="jv-scripts-combo">
              <p>
                {c.hookLabel} · {c.fluxLabel} · {c.ctaLabel}
              </p>
              <b className="tabular-nums">{formatNumber(c.viewsMedian, loc)}</b>
              {c.signal ? (
                <span className="tg g inline-flex items-center gap-1">
                  <SparklesIcon className="size-3" aria-hidden />
                  {tr("signal")}
                </span>
              ) : (
                <StatusBadge status={c.status} postCount={c.postCount} />
              )}
              {parseComboKey(c.comboKey) && (
                <button
                  type="button"
                  className="sp jv-scripts-i"
                  onClick={() => setReplayCombo(c)}
                >
                  <RepeatIcon />
                  {tr("rejouer")}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Rejeu depuis un combo agrégé : modale pré-remplie (perf source = agrégat). */}
      {replaySource && (
        <AssignScriptCampaignDialog
          campaignId={campaignId}
          campaignName={campaignName}
          open
          onOpenChange={(o) => !o && setReplayCombo(null)}
          replaySource={replaySource}
        />
      )}
    </div>
  );
}
