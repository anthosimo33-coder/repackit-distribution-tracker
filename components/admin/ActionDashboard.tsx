"use client";

import { Fragment, useId, useMemo, useState } from "react";
import Link from "next/link";
import {
  CalendarClockIcon,
  CheckCircle2Icon,
  DoorOpenIcon,
  GraduationCapIcon,
  Loader2Icon,
  UserCheckIcon,
  UserPlusIcon,
  UserXIcon,
  ZapOffIcon,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { useProject, useProjectPath } from "@/components/project/ProjectProvider";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/InfoTip";
import { cn } from "@/lib/utils";
import { formatNumber, formatPercent } from "@/lib/format";
import { dashboardActions } from "@/convex/dashboardActions";
import {
  verdictOf,
  likeRateTone,
  saveRateTone,
  groupRecentPosts,
  rateOf,
  type Verdict,
  type RateTone,
  type AccountState,
} from "@/convex/decisions";
import {
  savesAvailability,
  RECRUIT_KEEP_MIN_VIEWS,
  RECRUIT_TRIAL_VIDEOS,
} from "@/convex/decisionThresholds";
import { type ConversionDisplayRow } from "@/convex/conversionAttribution";
import type { PayoutSummary } from "@/convex/refonteDashboard";
import { formatMoney } from "@/lib/format-rate";
import { usePermissions } from "@/components/project/use-permissions";
import { POST_WINDOW_PRESETS } from "@/convex/postWindow";
import { GraduateHookDialog } from "@/components/admin/GraduateHookDialog";
import { AssignScriptCampaignDialog } from "@/components/admin/AssignScriptCampaignDialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";
import { Avatar, AvatarTints, IC, Ic, tintsInOrder } from "@/components/admin/ActionDashboardUi";

const DAY_MS = 86_400_000;

/** Portée des en-têtes de tableau (attribut technique, pas du texte). */
const COL = "col";
const ROW = "row";

type DashboardDecisions = FunctionReturnType<
  typeof api.dashboardDecisions.decisionDashboard
>;
type Post48h = DashboardDecisions["posts48h"][number];
type Recruit = DashboardDecisions["recruits"][number];
type DueByCurrency = { currency: string | null; amount: number }[];
type Group48 = ReturnType<typeof groupRecentPosts<Post48h>>[number];

/** Les quatre familles de « À décider » (puces de la maquette). */
type DecideKey = "alarms" | "doors" | "recruits" | "hooks";

/** Lignes visibles d'une famille avant « Voir les N ». */
const DECIDE_VISIBLE = 5;

/** Créneau pré-rempli de « Programmer la frappe » : le soir, 21 h-23 h. */
const SOIR = POST_WINDOW_PRESETS.find((p) => p.id === "soir")!.window;

/**
 * Minuit LOCAL du lendemain — même convention que le calendrier d'assignation
 * (les postDate de prod sont toutes à minuit heure du poste admin, UTC+1).
 */
function tomorrowMidnightLocal(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + 1);
  return d.getTime();
}

/**
 * Dashboard d'accueil orienté ACTION — la maquette validée le 10/12/2026
 * (« Main » en noir, « Dash-blanc » en blanc) alimentée par les vraies données :
 *
 *   rangée 1   Warmups (carte .mesh) · À verser aux créateurs (+ bandeau
 *              « À valider », les vidéos soumises — bloc existant hors maquette)
 *   bandeau    comptes en alarme
 *   rangée 2   À décider (puces + liste) · Vues des 48 h (barres)
 *   tableau    Posts des dernières 48 h (un créateur par ligne, ses posts au clic)
 *   puis       Ce que ça a rapporté (bloc existant hors maquette)
 *
 * Agrège des queries DÉJÀ existantes (compte des vidéos à valider, listComptes,
 * listCreators) côté client : chaque carte ne fait que filtrer/compter
 * l'existant (cf lib/warmup, lib/compte-status).
 *
 * ⚠️ EXCEPTION ASSUMÉE — les blocs FINANCIERS sont agrégés SERVEUR :
 *   - total « à verser » → `payments.getDueTotal` (un nombre par devise) ;
 *   - ses tuiles (cycles clos, plus vieux, plus gros) → `refonteDashboard.
 *     payoutSummary` (quelques nombres et deux noms) ;
 *   - « Ce que ça a rapporté » → `conversionSync.readConversionAllTime`, lignes
 *     DÉJÀ mises en forme.
 * Ne PAS les ramener côté client : un écran qui n'affiche pas une donnée ne
 * doit pas la recevoir (cf AUDIT_ROLE_MANAGER.md, F1/F2).
 */

/** Ancienneté en UNITÉ + COMPTE : la phrase vit dans `admin.dashboard.age.*`. */
function relativeAge(ts: number, now: number): { unit: "now" | "d" | "h" | "min"; count: number } {
  const diff = now - ts;
  if (diff < 60_000) return { unit: "now", count: 0 };
  const days = Math.floor(diff / DAY_MS);
  if (days >= 1) return { unit: "d", count: days };
  const hours = Math.floor(diff / 3_600_000);
  if (hours >= 1) return { unit: "h", count: hours };
  return { unit: "min", count: Math.floor(diff / 60_000) };
}

export function ActionDashboard({
  onOpenTracker,
}: {
  /** « Ouvrir le Tracker » du tableau des 48 h : bascule la vue de la page. */
  onOpenTracker?: () => void;
}) {
  const tr = useTranslations("admin.dashboard.ActionDashboard");
  const projectPath = useProjectPath();
  // Paie créatrices → devise du projet ($). Absente → montant sans symbole.
  const { payCurrency, accountValidation } = useProject().project;
  // « Maintenant » figé au mount (lazy init pur — cf react-hooks/purity, même
  // pattern que MetricChart). Suffisant pour un instantané de dashboard.
  const [now] = useState(() => Date.now());
  // ⚠️ TOUTES CES LECTURES SONT GARDÉES PAR UN BLOC, et le Dashboard est l'écran
  // où TOUT LE MONDE atterrit. Appelées sans condition, celles dont le manager
  // n'a pas le bloc LÈVENT — et c'est sa page d'accueil qui tombe, donc son
  // impression que « l'app ne marche pas ». #156 avait posé `skipUnless` sur les
  // deux lectures d'ARGENT ; les quatre autres portent des blocs COCHÉS PAR
  // DÉFAUT, ce qui a suffi à masquer le défaut tant qu'aucun manager n'avait été
  // configuré autrement. Décocher une seule case le réveillait.
  const droits = usePermissions();
  const voitAssignments = droits.has("assignments.manage");
  const voitComptes = droits.has("accounts.manage");
  const voitCreateurs = droits.has("creators.read");
  const voitDecisions = droits.has("content.analytics");
  const voitArgent = droits.has("payments.manage");
  // Le NOMBRE de vidéos à valider, rien de plus : la carte n'affiche que lui.
  // L'accueil lisait `listAssignments` entier (1,4 Mio sur Snytch, renvoyé à
  // chaque écriture sur une mission) pour ce seul compte.
  const toReview = useProjectQuery(
    api.assignments.countVideoSubmittedForDashboard,
    droits.skipUnless("assignments.manage", {}),
  );
  // Version LÉGÈRE (table `comptes` seule) : cet écran ne compte que des
  // warmups. `listComptes` relit les publications pour la perf (les
  // assignations, pour l'usage, jusqu'au 14/12/2026) — 586 MB le 2026-09-19,
  // relancés à chaque écriture de la journée.
  const comptes = useProjectQuery(
    api.comptes.listComptesSuivi,
    droits.skipUnless("accounts.manage", {}),
  );
  // Le TOTAL DÛ, agrégé serveur. Le dashboard lisait `listPayments` et sommait
  // côté client : tous les cycles de paie du projet traversaient le réseau
  // (montants par créatrice, lignes, ventilation du barème, coordonnées
  // bancaires) pour n'afficher qu'un nombre. Même ensemble, même ordre, même
  // arithmétique — cf convex/payments.getDueTotal.
  const due = useProjectQuery(
    api.payments.getDueTotal,
    droits.skipUnless("payments.manage", {}),
  );
  // Les tuiles de la carte d'argent : même ensemble que le total, réduit
  // serveur à quelques nombres (cf convex/refonteDashboard).
  const payout = useProjectQuery(
    api.refonteDashboard.payoutSummary,
    droits.skipUnless("payments.manage", {}),
  );
  const creators = useProjectQuery(
    api.creators.listCreators,
    droits.skipUnless("creators.read", {}),
  );

  // Les sections décisionnelles lisent UNE query d'assemblage ; toute la
  // logique (seuils, détections) vit dans les modules purs testés.
  const decisions = useProjectQuery(
    api.dashboardDecisions.decisionDashboard,
    droits.skipUnless("content.analytics", {}),
  );
  // Conversion par créatrice (ref snytch.co) — la veille, collectée à 23h50.
  const conversion = useProjectQuery(
    api.conversionSync.readConversionAllTime,
    droits.skipUnless("business.read", {}),
  );

  // Dialogues des trois actions : graduer (modale existante), désactiver un
  // hook mort (confirmation), programmer une frappe (modale d'assignation
  // pré-remplie créatrice + Soir 21-23h + demain).
  const [graduating, setGraduating] = useState<Id<"scriptBricks"> | null>(null);
  const [deactivating, setDeactivating] = useState<{
    brickId: Id<"scriptBricks">;
    content: string;
  } | null>(null);
  const [strikeCreator, setStrikeCreator] = useState<Id<"creators"> | null>(
    null,
  );
  // « À décider » : famille choisie (null = la plus urgente non vide) et liste
  // dépliée. Tenus ici pour que le bandeau d'alarmes puisse y mener.
  const [decideChoice, setDecideChoice] = useState<DecideKey | null>(null);
  const [decideAll, setDecideAll] = useState(false);
  const decideAnchor = useId();

  // « On attend » ne veut dire quelque chose que pour une lecture qu'on a le
  // droit de faire : une query SKIPPÉE reste `undefined` pour toujours, et la
  // tester sans son bloc fige l'écran sur son squelette — un dashboard qui ne
  // charge jamais, ce qui se lit comme une panne plutôt que comme une
  // restriction.
  const attend = (accorde: boolean, valeur: unknown) =>
    accorde && valeur === undefined;
  const loading =
    attend(voitAssignments, toReview) ||
    attend(voitComptes, comptes) ||
    attend(voitArgent, due) ||
    attend(voitArgent, payout) ||
    attend(voitCreateurs, creators) ||
    attend(voitDecisions, decisions);

  const data = useMemo(() => {
    if (
      attend(voitAssignments, toReview) ||
      attend(voitComptes, comptes) ||
      attend(voitArgent, due) ||
      attend(voitCreateurs, creators)
    ) {
      return null;
    }
    // Warmups — le calcul PARTAGÉ avec l'outil MCP `dashboard`
    // (convex/dashboardActions : prédicats du digest quotidien, clippeurs exclus
    // des warmups en retard, `warmupDone` servi par le serveur).
    // À valider : le compte serveur ci-dessus, même ensemble que `submitted` de
    // dashboardActions (statut video_submitted, périmètre du manager) — l'outil
    // MCP `dashboard`, lui, le calcule sur la liste.
    const { warmupLate, warmupReady, totalCreators } = dashboardActions({
      assignments: undefined,
      comptes,
      creators,
      now,
    });

    // Total DÛ = tous les cycles non payés. Calculé SERVEUR sur le même
    // ensemble et dans le même ordre que le total de /paiements (les deux
    // passent par `collectProjectPaymentRows`).
    // `null` quand le bloc n'est pas accordé : la carte n'est alors pas rendue.
    // PAR DEVISE : une créatrice payée en euros et une autre en dollars ne
    // s'additionnent pas (cf lib/money-by-currency).
    const dueTotal = due?.byCurrency ?? null;

    return {
      submittedCount: toReview ?? 0,
      warmupLate,
      warmupReady,
      dueTotal,
      totalCreators,
    };
  }, [toReview, comptes, due, creators, now]);

  if (loading || data === null) return <ActionSkeleton />;

  const { submittedCount, warmupLate, warmupReady, dueTotal, totalCreators } = data;

  // État vide : ni créateur ni soumission → message d'accueil (pas des cartes à
  // zéro qui semblent cassées).
  //
  // ⚠️ Conditionné au bloc `creators.read` : sans lui, `totalCreators` vaut 0
  // parce qu'on n'a pas LE DROIT de compter, pas parce qu'il n'y a personne.
  // « Invite tes premiers créateurs » serait alors un mensonge, et il enverrait
  // la personne sur un écran qu'elle ne peut pas ouvrir.
  if (voitCreateurs && totalCreators === 0 && submittedCount === 0) {
    return (
      <article className="card items-center gap-5 py-20 text-center">
        <span className="jv-dashboard-sic on">
          <UserPlusIcon className="i" />
        </span>
        <div className="flex flex-col gap-2">
          <h2 className="hv">{tr("inviteTesPremiersCreateursPour")}</h2>
          <p className="mut">{tr("uneFoisDesCreateursAjoutes")}</p>
        </div>
        <Link href={projectPath("/createurs")} className="wp pp">
          <UserPlusIcon className="i s" />
          {tr("ajouterUnCreateur")}
        </Link>
      </article>
    );
  }

  const decideKey: DecideKey =
    decideChoice ?? (decisions !== undefined ? defaultDecideKey(decisions) : "alarms");

  // Une teinte par personne, dans l'ordre du tableau des 48 h (comme la
  // maquette), puis les autres personnes de « À décider ».
  const tints = tintsInOrder(
    decisions === undefined
      ? []
      : [
          ...groupRecentPosts(decisions.posts48h, decisions.alarms).map((g) => g.label),
          ...decisions.alarms.map((a) => a.creatorName ?? a.compte),
          ...decisions.openDoors.map((d) => d.post.creatorName ?? d.post.compte),
          ...decisions.recruits.map((r) => r.creatorName),
        ],
  );

  /** « Voir les 24 » du bandeau : la liste des alarmes, dépliée, à l'écran. */
  function showAlarms() {
    setDecideChoice("alarms");
    setDecideAll(true);
    document
      .getElementById(decideAnchor)
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <AvatarTints.Provider value={tints}>
      {/* Rangée 1 — une carte n'est rendue QUE si son bloc l'est. Sans ça elle
          afficherait « 0 » là où la vraie réponse est « tu n'as pas ce droit »,
          et mènerait à un écran refusé (traitement posé en #156). */}
      {(voitComptes || dueTotal !== null || voitAssignments) && (
        <section className="row">
          {voitComptes && (
            <WarmupsMesh
              late={warmupLate}
              ready={warmupReady}
              // Seulement en régime STRICT : en souple, un warmup terminé publie
              // déjà — annoncer des comptes « à valider » serait faux.
              strict={accountValidation === "strict"}
              href={projectPath("/comptes")}
            />
          )}
          {(dueTotal !== null || voitAssignments) && (
            <div className="jv-dashboard-col" style={{ flex: "2 1 560px" }}>
              {dueTotal !== null && (
                <PayoutCard
                  due={dueTotal}
                  summary={payout ?? null}
                  payCurrency={payCurrency ?? null}
                  href={projectPath("/paiements")}
                  now={now}
                />
              )}
              {voitAssignments && (
                <ReviewStrip count={submittedCount} href={projectPath("/validation")} />
              )}
            </div>
          )}
        </section>
      )}

      {decisions !== undefined && decisions.alarms.length > 0 && (
        <div className="ban" role="status">
          <span className="bic" aria-hidden="true">!</span>
          <p>{tr("alarmesBandeau", { count: decisions.alarms.length })}</p>
          <button type="button" className="bcta" onClick={showAlarms}>
            {tr("voirLesN", { count: decisions.alarms.length })}
            <Ic d={IC.arrowRight} />
          </button>
        </div>
      )}

      {/*
        « À décider » — une ligne par DÉCISION, jamais une tâche d'exécution
        (celles-ci vivent dans leurs pages, atteignables par la rangée du haut).
        Détections servies par decisionDashboard, seuils dans
        convex/decisionThresholds.ts.
      */}
      {decisions !== undefined && (
        <section className="row">
          <DecideCard
            anchorId={decideAnchor}
            decisions={decisions}
            selected={decideKey}
            onSelect={(k) => {
              setDecideChoice(k);
              setDecideAll(false);
            }}
            showAll={decideAll}
            onToggleAll={() => setDecideAll((v) => !v)}
            canDecideRecruits={droits.has("creators.manage")}
            onStrike={(creatorId) => setStrikeCreator(creatorId)}
            onGraduate={(brickId) => setGraduating(brickId)}
            onDeactivate={(brickId, content) =>
              setDeactivating({ brickId, content })
            }
          />
          <Views48Card
            posts={decisions.posts48h}
            alarms={decisions.alarms}
            onOpenTracker={onOpenTracker}
          />
        </section>
      )}

      {/* « Posts des dernières 48 h » — remplace les cumuls à vie : le rythme
          réel, un créateur par ligne, ses posts (delta 24 h, likes, saves,
          verdict) au clic. Le cumul reste accessible via « Voir tout ». */}
      {decisions !== undefined && (
        <Posts48Card
          posts={decisions.posts48h}
          alarms={decisions.alarms}
          now={now}
          allHref={voitCreateurs ? projectPath("/createurs") : undefined}
          onOpenTracker={onOpenTracker}
        />
      )}

      {/* « Ce que ça a rapporté » — visiteurs et ventes attribués par la ref
          snytch.co/<créatrice>, la veille. L'attribution repose ENTIÈREMENT sur
          le chemin court (pas de referrer in-app TikTok) : une créatrice sans
          ref est un état à part, jamais un zéro. */}
      {droits.has("business.read") && <ConversionCard data={conversion} />}

      <GraduateHookDialog
        brickId={graduating}
        open={graduating !== null}
        onOpenChange={(o) => !o && setGraduating(null)}
      />
      <DeactivateHookDialog
        target={deactivating}
        onOpenChange={(o) => !o && setDeactivating(null)}
      />
      {/* « Programmer la frappe » : la modale d'assignation EXISTANTE, sur la
          campagne des ouvertures prouvées, pré-remplie créatrice + Soir 21-23h
          + demain. Le bouton est masqué si la campagne n'existe pas. */}
      {decisions?.provenCampaign != null && strikeCreator !== null && (
        <AssignScriptCampaignDialog
          open
          onOpenChange={(o) => !o && setStrikeCreator(null)}
          campaignId={decisions.provenCampaign.id}
          campaignName={decisions.provenCampaign.name}
          strike={{
            creatorId: strikeCreator,
            plage: SOIR,
            postDate: tomorrowMidnightLocal(now),
          }}
        />
      )}
    </AvatarTints.Provider>
  );
}

// ─── Rangée 1 ────────────────────────────────────────────────────────────────

/** Handles distincts, dans l'ordre (un compte TikTok + Instagram = un handle). */
function uniqueHandles(list: readonly { handle?: string | null }[]): string[] {
  const vus = new Set<string>();
  const out: string[] = [];
  for (const c of list) {
    const h = (c.handle ?? "").trim();
    if (h === "" || vus.has(h.toLowerCase())) continue;
    vus.add(h.toLowerCase());
    out.push(h.startsWith("@") ? h : `@${h}`);
  }
  return out;
}

/**
 * Carte « Warmups » (`.mesh`) : les comptes dont la chauffe est finie et attend
 * une validation (régime strict), et ceux qui ont manqué des jours. Les deux
 * anciennes cartes menaient déjà à /comptes.
 */
function WarmupsMesh({
  late,
  ready,
  strict,
  href,
}: {
  late: readonly { handle?: string | null }[];
  ready: readonly { handle?: string | null }[];
  strict: boolean;
  href: string;
}) {
  const tr = useTranslations("admin.dashboard.ActionDashboard");
  const grain = `jv-dashboard-grain-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const grainFill = `url(#${grain})`;
  // En souple, rien n'attend de validation : la carte porte les retards.
  const liste = strict ? ready : late;
  const handles = uniqueHandles(liste);
  const sousTitre =
    handles.length === 0
      ? strict
        ? tr("aucunWarmupAValider")
        : tr("aucunWarmupEnRetard")
      : handles.length === 1
        ? handles[0]
        : handles.length === 2
          ? tr("handlesDeux", { a: handles[0], b: handles[1] })
          : tr("handlesPlus", { a: handles[0], b: handles[1], count: handles.length - 2 });
  return (
    <article className="mesh jv-dashboard-mesh" style={{ flex: "1 1 320px" }}>
      <svg className="grain" aria-hidden="true">
        <filter id={grain}>
          <feTurbulence {...GRAIN_NOISE} />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter={grainFill} />
      </svg>
      <div className="mh">
        <span className="mic">
          <Ic d={IC.flame} className="l" />
        </span>
        <div>
          <h2>{tr("warmups")}</h2>
          <p title={handles.join(", ")}>{sousTitre}</p>
        </div>
      </div>
      <div className="mb">
        <div>
          <div className="mbig">
            {strict
              ? tr("warmupsNAValider", { count: ready.length })
              : tr("warmupsNEnRetard", { count: late.length })}
          </div>
          {strict && (
            <span className="mchip">{tr("warmupsNEnRetard", { count: late.length })}</span>
          )}
        </div>
        <Link href={href} className="wp">
          {tr("ouvrir")}
        </Link>
      </div>
    </article>
  );
}

/** Bruit du grain de la carte `.mesh` (le filtre SVG de la maquette). */
const GRAIN_NOISE = {
  type: "fractalNoise",
  baseFrequency: ".85",
  numOctaves: 3,
  stitchTiles: "stitch",
} as const;

/** « 41 j » : jours pleins depuis le début du cycle. */
function daysSince(ts: number, now: number): number {
  return Math.max(0, Math.floor((now - ts) / DAY_MS));
}

/**
 * Carte « À verser aux créateurs » : le reste dû (par devise — on ne vire pas
 * des euros et des dollars du même compte), puis ce qu'il recouvre.
 */
function PayoutCard({
  due,
  summary,
  payCurrency,
  href,
  now,
}: {
  due: DueByCurrency;
  summary: PayoutSummary | null;
  payCurrency: string | null;
  href: string;
  now: number;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.dashboard.ActionDashboard");
  const montants = due.filter((t) => t.amount > 0);
  // Le grand chiffre : la plus grosse devise (le serveur les trie par montant
  // décroissant). Les autres suivent, jamais additionnées.
  const principal = montants[0] ?? null;
  const autres = montants.filter((t) => t !== principal);
  const clos = summary === null ? 0 : summary.cycles.filter((c) => c.end <= now).length;
  const recap =
    summary === null
      ? null
      : summary.cycles.length === 0
        ? tr("aucunCycleDu")
        : tr("createursCyclesDus", {
            creators: summary.creators,
            cycles: summary.cycles.length,
          });
  const ligne = [
    autres.length > 0
      ? `+ ${autres.map((t) => formatMoney(t.amount, t.currency ?? undefined, loc)).join(" · ")}`
      : null,
    recap,
  ]
    .filter((x): x is string => x !== null)
    .join(" · ");

  return (
    <article className="card">
      <div className="ch">
        <h2 className="cti">
          <Ic d={IC.wallet} className="l" />
          {tr("aVerserAuxCreateurs")}
        </h2>
        <div className="ca">
          <Link href={href} className="ib sm" aria-label={tr("ouvrirLesPaiements")}>
            <Ic d={IC.dots} className="k" />
          </Link>
        </div>
      </div>
      <div className="kl">
        <span className="big">
          {principal === null
            ? formatMoney(0, payCurrency ?? undefined, loc)
            : formatMoney(principal.amount, principal.currency ?? undefined, loc)}
        </span>
        {ligne !== "" && <span className="mut">{ligne}</span>}
      </div>
      <div className="tiles">
        <div className="tile">
          <span className="tl">
            {tr("cyclesClos")}
            <InfoTip label={tr("cyclesClosAideLabel")}>{tr("cyclesClosAide")}</InfoTip>
          </span>
          <span className="tv">
            {summary === null ? "—" : clos}
            {clos > 0 && <span className="tg a">{tr("aPayer")}</span>}
          </span>
        </div>
        <div className="tile">
          <span className="tl">{tr("plusVieuxCycleDu")}</span>
          <span className="tv">
            {summary?.oldest ? (
              <>
                {tr("jours", { count: daysSince(summary.oldest.cycleStart, now) })}
                <span className="tg r">{summary.oldest.creatorName}</span>
              </>
            ) : (
              "—"
            )}
          </span>
        </div>
        <div className="tile">
          <span className="tl">{tr("lePlusGros")}</span>
          <span className="tv">
            {summary?.biggest ? (
              <>
                {formatMoney(summary.biggest.amount, summary.biggest.currency ?? undefined, loc)}
                <span className="tg v">{summary.biggest.creatorName}</span>
              </>
            ) : (
              "—"
            )}
          </span>
        </div>
      </div>
    </article>
  );
}

/**
 * « À valider » — les vidéos soumises qui attendent une validation. Bloc
 * existant que la maquette ne montrait pas : un bandeau de la hauteur du
 * `.ban`, sous la carte d'argent, qui mène à /validation.
 */
function ReviewStrip({ count, href }: { count: number; href: string }) {
  const tr = useTranslations("admin.dashboard.ActionDashboard");
  return (
    <Link href={href} className="card jv-dashboard-strip">
      <span className={cn("jv-dashboard-sic", count > 0 && "on")}>
        <Ic d={IC.check} />
      </span>
      <span className="txm">
        <span className="n">{tr("aValider")}</span>
        <span className="s">{tr("soumissionsEnAttente")}</span>
      </span>
      <span className="hv">{count}</span>
      <span className="sp">{tr("ouvrir")}</span>
    </Link>
  );
}

// ─── « À décider » ───────────────────────────────────────────────────────────

/**
 * La famille montrée d'office : la plus urgente qui a quelque chose. Les
 * recrues d'abord — une décision qui attend quelqu'un depuis la fin de son test
 * (e2e/recrues-a-trancher.spec.ts lit leur groupe sans cliquer de puce).
 */
function defaultDecideKey(d: DashboardDecisions): DecideKey {
  if (d.recruits.length > 0) return "recruits";
  if (d.openDoors.length > 0) return "doors";
  if (d.graduations.length + d.deadHooks.length > 0) return "hooks";
  return "alarms";
}

type DecideItem =
  | { kind: "gp"; key: string; label: string; testId?: string }
  | { kind: "row"; key: string; node: React.ReactNode };

function DecideCard({
  anchorId,
  decisions,
  selected,
  onSelect,
  showAll,
  onToggleAll,
  canDecideRecruits,
  onStrike,
  onGraduate,
  onDeactivate,
}: {
  anchorId: string;
  decisions: DashboardDecisions;
  selected: DecideKey;
  onSelect: (k: DecideKey) => void;
  showAll: boolean;
  onToggleAll: () => void;
  /** `creators.manage` — sans lui la ligne reste lisible, sans boutons. */
  canDecideRecruits: boolean;
  onStrike: (creatorId: Id<"creators">) => void;
  onGraduate: (brickId: Id<"scriptBricks">) => void;
  onDeactivate: (brickId: Id<"scriptBricks">, content: string) => void;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.dashboard.DecideList");
  const ta = useTranslations("admin.dashboard.ActionDashboard");
  const { openDoors, graduations, deadHooks, alarms, recruits, provenCampaign } =
    decisions;
  const total =
    openDoors.length +
    recruits.length +
    graduations.length +
    deadHooks.length +
    alarms.length;

  const chips: { key: DecideKey; label: string; count: number }[] = [
    { key: "alarms", label: tr("alarmesCompte"), count: alarms.length },
    { key: "doors", label: tr("portesOuvertes"), count: openDoors.length },
    { key: "recruits", label: tr("recrues"), count: recruits.length },
    { key: "hooks", label: tr("hooks"), count: graduations.length + deadHooks.length },
  ];

  // Les lignes de la famille choisie, intertitres compris.
  const items: DecideItem[] = [];
  if (selected === "alarms" && alarms.length > 0) {
    // La consigne (stop promos, warmup prouvé) vaut pour TOUTES les lignes :
    // elle est écrite une fois, en bandeau au-dessus de la liste, et chaque
    // ligne garde sa phrase courte en entier — rien ne passe sous la série.
    for (const a of alarms) {
      const nom = a.creatorName ?? a.compte;
      const rouges = Math.min(a.streak, 8);
      const phrase = tr("postsConsecutifsSousLesSeuils", { streak: a.streak });
      items.push({
        kind: "row",
        key: `alarm:${a.compte}`,
        node: (
          <div className="jv-dashboard-alx">
            <Avatar name={nom} />
            <div className="mid">
              <div className="l1">
                <span className="n">{nom}</span>
                {a.creatorName ? <span className="hd">{a.compte}</span> : null}
              </div>
              <div className="l2">{phrase}</div>
            </div>
            <div className="rt">
              <span className="streak" role="img" aria-label={phrase}>
                {Array.from({ length: 8 }, (_, k) => (
                  <i key={k} className={k >= 8 - rouges ? "u" : undefined} />
                ))}
              </span>
              <span className="ct">{tr("deSuite", { count: a.streak })}</span>
            </div>
          </div>
        ),
      });
    }
  }
  if (selected === "doors" && openDoors.length > 0) {
    items.push({ kind: "gp", key: "gp-doors", label: tr("portesOuvertes") });
    for (const d of openDoors) {
      items.push({
        kind: "row",
        key: `door:${d.post.publicationId}`,
        node: (
          <div className="tx">
            <Avatar name={d.post.creatorName ?? d.post.compte} />
            <span className="txm">
              <span className="n">
                {`${d.post.compte}${d.post.creatorName ? ` — ${d.post.creatorName}` : ""}`}
              </span>
              <span className="s jv-dashboard-wrap">
                {[
                  `${formatNumber(d.post.vues, loc)} vues`,
                  `${formatPercent(d.likeRate, undefined, loc)} likes`,
                  `${formatNumber(d.post.saves ?? 0, loc)} saves`,
                  tr("abonnes", { count: formatNumber(d.post.followersDelta ?? 0, loc) }),
                ].join(" · ")}
              </span>
            </span>
            {d.post.creatorId !== null && provenCampaign !== null ? (
              <span className="jv-dashboard-act">
                <InlineAction
                  primary
                  icon={<DoorOpenIcon className="i s" />}
                  label={tr("programmerLaFrappe")}
                  busy={false}
                  onClick={() => onStrike(d.post.creatorId as Id<"creators">)}
                />
              </span>
            ) : null}
          </div>
        ),
      });
    }
  }
  if (selected === "recruits" && recruits.length > 0) {
    items.push({
      kind: "gp",
      key: "gp-recruits",
      label: tr("recruesATrancher"),
    });
    items.push({
      kind: "row",
      key: "recruits",
      node: <RecruitRows recruits={recruits} canDecide={canDecideRecruits} />,
    });
  }
  if (selected === "hooks") {
    if (graduations.length > 0) {
      items.push({ kind: "gp", key: "gp-grad", label: tr("aGraduer") });
      for (const g of graduations) {
        items.push({
          kind: "row",
          key: `grad:${g.brickId}`,
          node: (
            <div className="tx">
              <span className="jv-dashboard-sic on">
                <GraduationCapIcon className="i s" />
              </span>
              <span className="txm">
                <span className="n jv-dashboard-wrap">{g.content}</span>
                <span className="s jv-dashboard-wrap">
                  {[
                    `meilleur run ${formatNumber(g.best.vues, loc)} vues`,
                    `${formatPercent(rateOf(g.best.likes, g.best.vues) ?? 0, undefined, loc)} likes`,
                    g.best.saves !== null
                      ? `${formatPercent(rateOf(g.best.saves, g.best.vues) ?? 0, undefined, loc)} saves`
                      : "saves —",
                    `${g.runs} run${g.runs > 1 ? "s" : ""}`,
                  ].join(" · ")}
                </span>
              </span>
              <span className="jv-dashboard-act">
                <InlineAction
                  primary
                  icon={<GraduationCapIcon className="i s" />}
                  label={tr("graduer")}
                  busy={false}
                  onClick={() => onGraduate(g.brickId)}
                />
              </span>
            </div>
          ),
        });
      }
    }
    if (deadHooks.length > 0) {
      items.push({ kind: "gp", key: "gp-dead", label: tr("hooksMorts") });
      for (const h of deadHooks) {
        items.push({
          kind: "row",
          key: `dead:${h.brickId}`,
          node: (
            <div className="tx">
              <span className="jv-dashboard-sic">
                <ZapOffIcon className="i s" />
              </span>
              <span className="txm">
                <span className="n jv-dashboard-wrap">{h.content}</span>
                <span className="s jv-dashboard-wrap">
                  {tr("runsPubliesMeilleurVuesAucun", {
                    runs: h.runs,
                    count: formatNumber(h.bestViews, loc),
                    campaignName: h.campaignName,
                  })}
                </span>
              </span>
              <span className="jv-dashboard-act">
                <InlineAction
                  icon={<ZapOffIcon className="i s" />}
                  label={tr("desactiver")}
                  busy={false}
                  onClick={() => onDeactivate(h.brickId, h.content)}
                />
              </span>
            </div>
          ),
        });
      }
    }
  }

  // « Voir les N » : au-delà de cinq lignes, la liste se replie. Les recrues
  // tiennent en un bloc (leurs boutons partagent un état) : jamais coupées.
  const lignes = items.filter((i) => i.kind === "row").length;
  const nbFamille = chips.find((c) => c.key === selected)?.count ?? 0;
  const coupe = !showAll && selected !== "recruits" && lignes > DECIDE_VISIBLE;
  const visibles: DecideItem[] = [];
  let vus = 0;
  for (const it of items) {
    if (it.kind === "row") {
      if (coupe && vus >= DECIDE_VISIBLE) break;
      vus++;
    }
    visibles.push(it);
  }

  return (
    <article id={anchorId} className="card scroll-mt-4" style={{ flex: "5 1 440px" }}>
      <div className="ch jv-dashboard-ch">
        <h2 className="cti">
          <Ic d={IC.alert} className="l" />
          {ta("aDecider")}
        </h2>
      </div>
      <div className="chips jv-dashboard-chips" role="group" aria-label={ta("aDecider")}>
        {chips.map((c) => (
          <button
            key={c.key}
            type="button"
            className={cn("fc", c.key === selected && "on")}
            aria-pressed={c.key === selected}
            onClick={() => onSelect(c.key)}
          >
            {c.label} <b>{c.count}</b>
          </button>
        ))}
      </div>
      {total === 0 ? (
        <EmptyRow icon={<CheckCircle2Icon className="i s" />} label={tr("rienADeciderCeSoir")} />
      ) : items.length === 0 ? (
        <EmptyRow icon={<CheckCircle2Icon className="i s" />} label={tr("rienDansCeGroupe")} />
      ) : (
        <>
        {selected === "alarms" && alarms.length > 0 && (
          <div className="jv-dashboard-cons">
            <Ic d={IC.flame} className="i" />
            <span>{tr("consigneAlarmes")}</span>
          </div>
        )}
        <div className="lst jv-dashboard-lst">
          {visibles.map((it) =>
            it.kind === "gp" ? (
              <span key={it.key} className="gp">
                {it.label}
              </span>
            ) : (
              <Fragment key={it.key}>{it.node}</Fragment>
            ),
          )}
        </div>
        </>
      )}
      {lignes > DECIDE_VISIBLE && selected !== "recruits" && (
        <button type="button" className="more jv-dashboard-more" onClick={onToggleAll}>
          {showAll ? tr("voirMoins") : tr("voirLesN", { count: nbFamille })}
          <Ic d={showAll ? IC.chevronUp : IC.arrowRight} className="s" />
        </button>
      )}
    </article>
  );
}

/**
 * RECRUES À TRANCHER — « garder » ou « arrêter » au terme du test des 10
 * premières vidéos (règle et seuils : convex/recruitTrial.ts). Le clic
 * ENREGISTRE la décision sur la fiche, rien d'autre ; le toast porte un
 * « Annuler » pour un clic de travers.
 *
 * ⚠️ e2e/recrues-a-trancher.spec.ts lit chaque ligne par
 * `[data-testid=recrues-a-trancher] div.flex.items-center.justify-between.gap-3.py-2.5` :
 * ces classes restent sur la ligne (`.tx` de la maquette).
 */
function RecruitRows({
  recruits,
  canDecide,
}: {
  recruits: Recruit[];
  canDecide: boolean;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.dashboard.DecideList");
  const showError = useConvexError();
  const record = useProjectMutation(api.creators.recordTrialDecision);
  const [busy, setBusy] = useState<string | null>(null);

  async function decide(r: Recruit, decision: "keep" | "stop") {
    const creatorId = r.creatorId as Id<"creators">;
    setBusy(r.creatorId);
    try {
      await record({ creatorId, decision });
      toast.success(
        decision === "keep"
          ? tr("recrueGardee", { name: r.creatorName })
          : tr("recrueArretee", { name: r.creatorName }),
        {
          action: {
            label: tr("annuler"),
            onClick: () => {
              record({ creatorId, decision: null }).catch((e: unknown) =>
                toast.error(showError(e, tr("annulationImpossible"))),
              );
            },
          },
        },
      );
    } catch (e) {
      toast.error(showError(e, tr("decisionImpossible")));
    } finally {
      setBusy(null);
    }
  }

  const subtitle = (r: Recruit) => {
    const best =
      r.best === null
        ? null
        : {
            vues: formatNumber(r.best.vues ?? 0, loc),
            plateforme: r.best.plateforme,
            compte: r.best.compte,
            jour: shortParisDay(r.best.postedAt, loc),
          };
    if (r.proposed === "keep" && best !== null) {
      return tr("recruePropositionGarder", {
        ...best,
        videos: r.videos,
        total: RECRUIT_TRIAL_VIDEOS,
      });
    }
    if (r.proposed === "stop" && best !== null) {
      return tr("recruePropositionArreter", {
        ...best,
        total: RECRUIT_TRIAL_VIDEOS,
        seuil: formatNumber(RECRUIT_KEEP_MIN_VIEWS, loc),
      });
    }
    return best === null
      ? tr("recrueSuspenduSansMesure", { count: r.unmeasured })
      : tr("recrueSuspendu", { count: r.unmeasured, vues: best.vues });
  };

  return (
    <div className="flex flex-col" data-testid="recrues-a-trancher">
      {recruits.map((r) => (
        <div key={r.creatorId} className="tx flex items-center justify-between gap-3 py-2.5">
          <Avatar name={r.creatorName} />
          <span className="txm">
            <span className="n">{r.creatorName}</span>
            <span className="s jv-dashboard-wrap">{subtitle(r)}</span>
          </span>
          {canDecide ? (
            <span className="jv-dashboard-act">
              <InlineAction
                primary
                icon={<UserCheckIcon className="i s" />}
                label={tr("garder")}
                busy={busy === r.creatorId}
                onClick={() => void decide(r, "keep")}
              />
              <InlineAction
                icon={<UserXIcon className="i s" />}
                label={tr("arreter")}
                busy={busy === r.creatorId}
                onClick={() => void decide(r, "stop")}
              />
            </span>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/** Pilule d'action d'une ligne (`.sp`, `.sp.go` pour la principale). */
function InlineAction({
  icon,
  label,
  busy,
  onClick,
  primary,
}: {
  icon: React.ReactNode;
  label: string;
  busy: boolean;
  onClick: () => void;
  primary?: boolean;
}) {
  return (
    <button
      type="button"
      className={cn("sp", primary && "go")}
      onClick={onClick}
      disabled={busy}
    >
      {busy ? <Loader2Icon className="i s animate-spin" /> : icon}
      {label}
    </button>
  );
}

/**
 * Confirmation de DÉSACTIVATION d'un hook mort. Même mutation que la bascule de
 * la page campagne (updateBrick) : aucune logique nouvelle, juste une porte de
 * confirmation — le geste retire le hook de toutes les rotations futures.
 */
function DeactivateHookDialog({
  target,
  onOpenChange,
}: {
  target: { brickId: Id<"scriptBricks">; content: string } | null;
  onOpenChange: (o: boolean) => void;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.dashboard.DeactivateHookDialog");
  const update = useProjectMutation(api.scripts.updateBrick);
  const [busy, setBusy] = useState(false);

  async function onConfirm() {
    if (!target) return;
    setBusy(true);
    try {
      await update({ id: target.brickId, active: false });
      toast.success(tr("hookDesactiveIlSortDes"));
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e, tr("desactivationImpossible")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tr("desactiverCeHook")}</DialogTitle>
          <DialogDescription>
            {tr("ilSortDesRotationsAutomatiques")}
          </DialogDescription>
        </DialogHeader>
        {target && (
          <blockquote className="rounded-[14px] border border-[var(--jv-sub-bd)] bg-[var(--jv-sub)] px-4 py-3 text-sm text-[var(--jv-tx)]">
            {target.content}
          </blockquote>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tr("annuler")}
          </Button>
          <Button onClick={onConfirm} disabled={busy}>
            {busy ? (
              <Loader2Icon className="size-4 animate-spin" />
            ) : (
              <ZapOffIcon className="size-4" />
            )}
            {tr("desactiver")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── « Vues des 48 h » ───────────────────────────────────────────────────────

/** Pas « rond » de l'axe : 4 intervalles couvrent le max (12 000 pour 10 268). */
function niceStep(max: number): number {
  const brut = Math.max(max, 1) / 4;
  const p = 10 ** Math.floor(Math.log10(brut));
  for (const m of [1, 2, 2.5, 3, 5, 10]) if (m * p >= brut) return m * p;
  return 10 * p;
}

/** Au-delà, les barres deviennent illisibles : les plus vues seulement. */
const MAX_BARS = 12;

/**
 * Barres « brillantes » de la maquette : une par créateur, hauteur = vues des
 * 48 h, teinte = compte en alarme ou non ; la barre choisie (survol, clic,
 * clavier) porte la pastille et l'infobulle.
 */
function Views48Card({
  posts,
  alarms,
  onOpenTracker,
}: {
  posts: Post48h[];
  alarms: DashboardDecisions["alarms"];
  onOpenTracker?: () => void;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.dashboard.ActionDashboard");
  const t48 = useTranslations("admin.dashboard.Recent48h");
  // Regroupement, vues, abonnés, état : le MÊME calcul que le tableau et que
  // l'outil MCP `dashboard` (convex/decisions.groupRecentPosts).
  const groups = useMemo(
    () => groupRecentPosts(posts, alarms).slice(0, MAX_BARS),
    [posts, alarms],
  );
  const [sel, setSel] = useState(0);
  const i = Math.min(sel, Math.max(groups.length - 1, 0));

  const step = niceStep(groups[0]?.vues48 ?? 0);
  const max = step * 4;
  const n = groups.length;
  const g = groups[i];
  const hs = g ? Math.max((g.vues48 / max) * 100, 0) : 0;
  const ecart = "var(--jv-dashboard-g)";
  // Positions de la maquette : pastille au-dessus de la barre, infobulle à
  // côté. L'infobulle va du côté où il reste le plus de place (passé le
  // milieu, à gauche) et ne dépasse jamais cette place : elle ne sort plus de
  // la carte, quel que soit le rang de la barre ou la longueur du nom.
  const colonne = (f: number, k: number) =>
    `calc((100% - ${n - 1} * ${ecart}) * ${f.toFixed(4)} + ${k} * ${ecart})`;
  const aGauche = 2 * i + 1 > n;
  const bord = aGauche ? colonne(i / n, i) : colonne((i + 1) / n, i);
  const place = aGauche ? `calc(${bord} - 14px)` : `calc(100% - ${bord} - 14px)`;

  return (
    <article className="card jv-dashboard-v48" style={{ flex: "7 1 520px" }}>
      <div className="ch jv-dashboard-ch">
        <h2 className="cti">{tr("vuesDes48H")}</h2>
        <span className="lg">
          <span>
            <i className="k-hi" />
            {tr("sansAlarme")}
          </span>
          <span>
            <i className="k-dim" />
            {tr("compteEnAlarme")}
          </span>
        </span>
        {onOpenTracker && (
          <div className="ca">
            <button
              type="button"
              className="ib sm"
              aria-label={tr("ouvrirLeTracker")}
              title={tr("ouvrirLeTracker")}
              onClick={onOpenTracker}
            >
              <Ic d={IC.dotsV} className="k" />
            </button>
          </div>
        )}
      </div>
      {n === 0 ? (
        <EmptyRow icon={<CalendarClockIcon className="i s" />} label={t48("aucunPostPublieDansLes")} />
      ) : (
        <>
          <div className="plot jv-dashboard-plot" style={{ height: 360 }}>
            <div className="yax" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((k) => (
                <span key={k} style={{ bottom: `${k * 25}%` }}>
                  {formatNumber(k * step, loc)}
                </span>
              ))}
            </div>
            <div
              className="bars jv-dashboard-bars"
              style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
            >
              {groups.map((b, k) => (
                <button
                  key={b.key}
                  type="button"
                  className={cn("bar", k === i ? "sel" : b.state === "alarm" ? "dim" : "hi")}
                  style={{ height: `${((b.vues48 / max) * 100).toFixed(1)}%` }}
                  aria-label={tr("barreVues", { name: b.label, count: formatNumber(b.vues48, loc) })}
                  aria-pressed={k === i}
                  onMouseEnter={() => setSel(k)}
                  onFocus={() => setSel(k)}
                  onClick={() => setSel(k)}
                />
              ))}
              {g && (
                <>
                  <span
                    className="mk"
                    aria-hidden="true"
                    style={{ left: colonne((i + 0.5) / n, i), bottom: `calc(${hs.toFixed(1)}% + 12px)` }}
                  />
                  <div
                    className="tip"
                    aria-hidden="true"
                    style={{
                      left: aGauche ? `calc(${bord} - 14px)` : `calc(${bord} + 14px)`,
                      transform: aGauche ? "translateX(-100%)" : undefined,
                      maxWidth: `max(180px, ${place})`,
                      bottom: `clamp(0px, calc(${hs.toFixed(1)}% - 80px), calc(100% - 150px))`,
                    }}
                  >
                    <span className="th">
                      <Avatar name={g.label} className="jv-dashboard-tip-av" />
                      <b>{g.label}</b>
                    </span>
                    <span className="r">
                      <i className="k-sel" />
                      <span>{tr("nVues", { count: formatNumber(g.vues48, loc) })}</span>
                    </span>
                    <span className="r">
                      <i className="k-hi" />
                      <span>
                        {tr("nPostsAbonnes", {
                          count: g.posts.length,
                          abonnes: g.followers === null ? "none" : signed(g.followers, loc),
                        })}
                      </span>
                    </span>
                    {g.state === "alarm" && (
                      <span className="r">
                        <i className="jv-dashboard-k-neg" />
                        <span>{tr("compteEnAlarme")}</span>
                      </span>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
          {/* Les VISAGES sous les barres : une photo par créatrice, le prénom
              seulement pour la barre choisie, dans une pastille qui prend la
              largeur du nom (elle peut déborder de sa colonne). Point rouge =
              compte en alarme. Les barres portent déjà l'accessibilité. */}
          <div
            className="jv-dashboard-w48"
            style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
            aria-hidden="true"
          >
            {groups.map((b, k) => (
              <span
                key={b.key}
                className={cn("c48", k === i && "on")}
                onMouseEnter={() => setSel(k)}
                onClick={() => setSel(k)}
              >
                <span className="pw">
                  <Avatar name={b.label} />
                  {b.state === "alarm" && <span className="al" />}
                </span>
                {k === i && <span className="nm">{b.label.replace(/^@/, "").split(/\s+/)[0]}</span>}
              </span>
            ))}
          </div>
        </>
      )}
    </article>
  );
}

/** « +97 » / « −3 » — un écart, toujours signé. */
function signed(n: number, loc: string): string {
  return `${n >= 0 ? "+" : ""}${formatNumber(n, loc)}`;
}

// ─── « Posts des dernières 48 h » ────────────────────────────────────────────

type SortKey = "label" | "posts" | "vues";

function Posts48Card({
  posts,
  alarms,
  now,
  allHref,
  onOpenTracker,
}: {
  posts: Post48h[];
  alarms: DashboardDecisions["alarms"];
  now: number;
  allHref?: string;
  onOpenTracker?: () => void;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.dashboard.ActionDashboard");
  const t48 = useTranslations("admin.dashboard.Recent48h");
  // Libellés identiques en anglais, déjà déclarés ailleurs (cf
  // scripts/i18n-same-in-en.json) : « Posts », « Actions », « Total ».
  const tPosts = useTranslations("admin.accounts.ComptesPageInner");
  const tActions = useTranslations("admin.common.CompteAdminActions");
  const tTotal = useTranslations("admin.dashboard.ConversionSection");
  // Dépli par créateur — état LOCAL : l'écran se lit replié, chaque ligne
  // s'ouvre sur ses posts (delta 24 h, likes, saves, verdict).
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "vues", desc: true });
  // Regroupement, vues, abonnés, état : le MÊME calcul que l'outil MCP
  // `dashboard` (convex/decisions.groupRecentPosts).
  const groups = useMemo(() => groupRecentPosts(posts, alarms), [posts, alarms]);
  const rows = useMemo(() => {
    const val = (g: Group48) =>
      sort.key === "label" ? g.label.toLowerCase() : sort.key === "posts" ? g.posts.length : g.vues48;
    return [...groups].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const c = typeof x === "string" ? x.localeCompare(y as string, "fr") : x - (y as number);
      return sort.desc ? -c : c;
    });
  }, [groups, sort]);
  const totalVues = groups.reduce((s, g) => s + g.vues48, 0);

  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const sortBy = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "label" }));

  const th = (k: SortKey, label: string, num?: boolean) => (
    <th
      key={k}
      scope={COL}
      className={cn(num && "nu", sort.key === k && "on")}
      aria-sort={sort.key === k ? (sort.desc ? "descending" : "ascending") : undefined}
    >
      <button type="button" className="jv-dashboard-sort" onClick={() => sortBy(k)}>
        {label}
        <Ic d={sort.key === k ? (sort.desc ? IC.sortDown : IC.sortUp) : IC.sort} />
      </button>
    </th>
  );

  return (
    <article className="card">
      <div className="ch">
        <h2 className="cti">{tr("postsDesDernieres48H")}</h2>
        {posts.length > 0 && (
          <span className="mut">
            {tr("postsVues", { posts: posts.length, vues: formatNumber(totalVues, loc) })}
          </span>
        )}
        <div className="ca jv-dashboard-ca">
          {allHref !== undefined && (
            <Link href={allHref} className="lnk">
              {tr("voirTout")}
            </Link>
          )}
          {onOpenTracker && (
            <button type="button" className="lnk" onClick={onOpenTracker}>
              {tr("ouvrirLeTracker")}
              <Ic d={IC.arrowUpRight} className="s" />
            </button>
          )}
        </div>
      </div>
      {posts.length === 0 ? (
        <EmptyRow icon={<CalendarClockIcon className="i s" />} label={t48("aucunPostPublieDansLes")} />
      ) : (
        <div className="tw">
          <table className="tb">
            <thead>
              <tr>
                {th("label", tr("colCreateur"))}
                {th("posts", tPosts("posts"), true)}
                {th("vues", tr("colVues"), true)}
                <th scope={COL} className="nu">{tr("colVuesParPost")}</th>
                <th scope={COL} className="nu">{tr("colAbonnes")}</th>
                <th scope={COL}>{tr("colEtat")}</th>
                <th scope={COL} className="nu">{tActions("actions")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((g) => {
                const ouvert = open.has(g.key);
                const etrangers = g.posts.filter((p) => typeof p.foreignOwner === "string");
                const detailId = `posts48-${g.key.replace(/[^a-zA-Z0-9_-]/g, "")}`;
                return (
                  <PostsGroupRows
                    key={g.key}
                    group={g}
                    open={ouvert}
                    detailId={detailId}
                    foreign={etrangers}
                    onToggle={() => toggle(g.key)}
                    now={now}
                  />
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope={ROW}>{tTotal("total")}</th>
                <td className="nu">{formatNumber(posts.length, loc)}</td>
                <td className="nu">{formatNumber(totalVues, loc)}</td>
                <td className="nu">{formatNumber(Math.round(totalVues / Math.max(posts.length, 1)), loc)}</td>
                <td />
                <td />
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </article>
  );
}

// Libellés dans `admin.dashboard.accountState.*`.
const ACCOUNT_STATE_DISPLAY: Record<
  AccountState,
  { key: "window" | "cruise" | "alarm"; className: string }
> = {
  window: { key: "window", className: "st ok" },
  cruise: { key: "cruise", className: "st n" },
  alarm: { key: "alarm", className: "st w" },
};

/** Une ligne de créateur du tableau, et ses posts quand elle est ouverte. */
function PostsGroupRows({
  group: g,
  open,
  detailId,
  foreign,
  onToggle,
  now,
}: {
  group: Group48;
  open: boolean;
  detailId: string;
  foreign: Post48h[];
  onToggle: () => void;
  now: number;
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.dashboard.ActionDashboard");
  const t48 = useTranslations("admin.dashboard.Recent48h");
  const tp = useTranslations("admin.dashboard.PostRow");
  const ts = useTranslations("admin.dashboard.accountState");
  const etat = ACCOUNT_STATE_DISPLAY[g.state];
  const n = g.posts.length;
  return (
    <>
      <tr className={cn("jv-dashboard-row", open && "on")} onClick={onToggle}>
        <th scope={ROW}>
          <div className="jv-dashboard-who">
            <span className="who">
              <Avatar name={g.label} />
              {g.label}
            </span>
            {/* Post d'un autre compte : signalé dès la ligne, sans avoir à
                l'ouvrir — aucune vue n'y est relevée. */}
            {foreign.map((p) => (
              <span
                key={p.publicationId}
                className="jv-dashboard-flag"
                title={tp("lienDUnAutreCompteAide", {
                  handle: p.foreignOwner as string,
                  platform: p.plateforme,
                })}
                data-testid={`post48h-foreign-owner-${p.publicationId}`}
              >
                {tp("lienDUnAutreCompte", { handle: p.foreignOwner as string })}
              </span>
            ))}
          </div>
        </th>
        <td className="nu" title={tr("parJour", { value: formatNumber(Math.round((n / 2) * 10) / 10, loc) })}>
          {n}
        </td>
        <td className="nu">{formatNumber(g.vues48, loc)}</td>
        <td className="nu">{formatNumber(Math.round(g.vues48 / Math.max(n, 1)), loc)}</td>
        {g.followers !== null ? (
          <td className={cn("nu", g.followers >= 0 ? "pos" : "neg")}>{signed(g.followers, loc)}</td>
        ) : (
          <td className="nu dim2" title={t48("leDeltaDAbonnesDemande")}>
            —
          </td>
        )}
        <td>
          <span className={etat.className}>
            {g.state === "alarm" ? <Ic d={IC.alert} /> : <i />}
            {ts(etat.key)}
          </span>
        </td>
        <td className="nu">
          {g.state === "alarm" ? (
            <button
              type="button"
              className="sp"
              aria-expanded={open}
              aria-controls={detailId}
              aria-label={tr("voirLesPosts", { name: g.label })}
              onClick={(e) => {
                e.stopPropagation();
                onToggle();
              }}
            >
              {open ? tr("fermer") : tr("ouvrir")}
            </button>
          ) : (
            <button
              type="button"
              className="ib sm"
              aria-expanded={open}
              aria-controls={detailId}
              aria-label={tr("voirLesPosts", { name: g.label })}
              onClick={(e) => {
                e.stopPropagation();
                onToggle();
              }}
            >
              <Ic d={open ? IC.chevronUp : IC.dots} className={open ? undefined : "k"} />
            </button>
          )}
        </td>
      </tr>
      {open && (
        <tr className="jv-dashboard-sub" id={detailId}>
          <td colSpan={7}>
            <div className="jv-dashboard-posts">
              {g.posts.map((p) => (
                <PostRow key={p.publicationId} post={p} now={now} />
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

/** "15:12" — heure Paris d'un relevé rapide, pour dater une valeur du jour. */
function shortParisTime(ms: number, locale: string = "fr-FR"): string {
  return new Date(ms).toLocaleTimeString(locale, {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Paris",
  });
}

/** "16/08" — jour Paris d'un relevé, pour dater une valeur qui n'est pas d'aujourd'hui. */
function shortParisDay(ms: number, locale: string = "fr-FR"): string {
  return new Date(ms).toLocaleDateString(locale, {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Europe/Paris",
  });
}

function PostRow({ post: p, now }: { post: Post48h; now: number }) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.dashboard.PostRow");
  const tAge = useTranslations("admin.dashboard.age");
  const likeRate = rateOf(p.likes, p.vues);
  const savesState = savesAvailability(p.saves, p.plateforme);
  const saveRate = savesState === "measured" ? rateOf(p.saves, p.vues) : null;
  // Le relevé qui porte les chiffres affichés n'est pas forcément d'aujourd'hui
  // (le sync tourne à 23h30). On le DATE plutôt que de masquer la valeur : une
  // donnée datée vaut mieux qu'un tiret. Rien à dater si le relevé est du jour.
  const sourceDay =
    p.snapshotAt !== null && shortParisDay(p.snapshotAt, loc) !== shortParisDay(now, loc)
      ? shortParisDay(p.snapshotAt, loc)
      : null;
  // RELEVÉ RAPIDE (toutes les 2 h sur 36 h) : on dit son HEURE — « à 23h30 »
  // serait faux, et c'est précisément ce qui le distingue du relevé de nuit.
  const rapideAt = p.snapshotSource === "rapide" ? p.snapshotAt : null;
  const heure = rapideAt !== null ? shortParisTime(rapideAt, loc) : null;
  // Lu dans le cache du tableau (convex/dashboardCache.ts) : une entrée écrite
  // avant ce champ ne le porte pas — absent n'est pas « lien d'un autre compte ».
  const foreignOwner = typeof p.foreignOwner === "string" ? p.foreignOwner : null;
  const vuesLabel = sourceDay
    ? tr("vuesAu", { sourceDay: sourceDay })
    : heure !== null
      ? tr("vuesA", { heure })
      : tr("vues");
  const vuesTitle =
    rapideAt !== null && heure !== null
      ? tr("releveRapideLeA", { sourceDay: shortParisDay(rapideAt, loc), heure })
      : sourceDay
        ? tr("dernierReleveLeA23h30", { sourceDay: sourceDay })
        : undefined;

  return (
    <div className="jv-dashboard-post">
      <div className="min-w-0">
        <div className="jv-dashboard-pt">
          <span>{p.label || tr("sansTitre")}</span>
          <TypeTag type={p.type} />
        </div>
        <div className="jv-dashboard-pm">
          {p.compte} · {tAge("label", relativeAge(p.postedAt, now))}
        </div>
        {foreignOwner !== null && (
          <div
            className="jv-dashboard-flag"
            title={tr("lienDUnAutreCompteAide", { handle: foreignOwner, platform: p.plateforme })}
          >
            {tr("lienDUnAutreCompte", { handle: foreignOwner })}
          </div>
        )}
      </div>
      {/* Post d'un autre compte : aucune vue n'est relevée, un chiffre mentirait. */}
      <Met
        value={foreignOwner !== null ? "—" : formatNumber(p.vues, loc)}
        label={vuesLabel}
        title={vuesTitle}
      />
      {/* LA colonne du tableau : un post qui monte vs un post qui s'éteint. */}
      {p.delta24h !== null ? (
        <Met value={`+${formatNumber(p.delta24h, loc)}`} label="Δ 24 h" strong />
      ) : (
        <Met value="—" label="Δ 24 h" title={tr("pasEncoreDeuxRelevesEspaces")} muted />
      )}
      <RateCell rate={likeRate} tone={likeRateTone(likeRate)} label={tr("likes")} />
      {savesState === "collecting" ? (
        // RÉSERVÉ aux posts qui n'ont AUCUN relevé portant des saves. Un post
        // dont le dernier relevé date d'hier affiche sa valeur DATÉE (ci-dessous),
        // pas cet état.
        <Met value={tr("collecte")} label={tr("saves")} title={tr("aucunReleveAvecSavesPour")} muted />
      ) : (
        <RateCell
          rate={saveRate}
          tone={savesState === "unavailable" ? "unknown" : saveRateTone(saveRate)}
          label={sourceDay && savesState === "measured" ? tr("savesAu", { sourceDay: sourceDay }) : tr("saves")}
          title={
            savesState === "measured" && p.saves !== null
              ? sourceDay
                ? tr("savesCountAu", { count: p.saves, views: formatNumber(p.saves, loc), sourceDay })
                : tr("savesCount", { count: p.saves, views: formatNumber(p.saves, loc) })
              : undefined
          }
        />
      )}
      <VerdictText verdict={verdictOf(p, now)} />
    </div>
  );
}

/** Une mesure d'un post : la valeur, et dessous ce qu'elle mesure. */
function Met({
  value,
  label,
  title,
  strong,
  muted,
  tone,
}: {
  value: string;
  label: string;
  title?: string;
  strong?: boolean;
  muted?: boolean;
  tone?: string;
}) {
  return (
    <div className="jv-dashboard-met" title={title}>
      <b className={cn(muted && "it", strong && "font-semibold", tone)}>
        {value}
      </b>
      <span>{label}</span>
    </div>
  );
}

const RATE_TONE_CLASS: Record<RateTone, string> = {
  bad: "neg",
  neutral: "mut",
  good: "pos",
  unknown: "mut3",
};

function RateCell({
  rate,
  tone,
  label,
  title,
}: {
  rate: number | null;
  tone: RateTone;
  label: string;
  title?: string;
}) {
  const loc = useIntlLocale();
  return (
    <Met
      value={rate === null ? "—" : formatPercent(rate, undefined, loc)}
      label={label}
      title={title}
      tone={RATE_TONE_CLASS[tone]}
    />
  );
}

// Libellés dans `admin.dashboard.verdict.*`.
const VERDICT_DISPLAY = {
  pending: { key: "pending", className: "it" },
  "open-door": { key: "openDoor", className: "jv-dashboard-v" },
  rising: { key: "rising", className: "pos" },
  fading: { key: "fading", className: "mut3" },
  below: { key: "below", className: "neg" },
} as const satisfies Record<Verdict, { key: string; className: string }>;

function VerdictText({ verdict }: { verdict: Verdict }) {
  const tv = useTranslations("admin.dashboard.verdict");
  const d = VERDICT_DISPLAY[verdict];
  return (
    <div className="jv-dashboard-met">
      <b className={d.className}>{tv(d.key)}</b>
    </div>
  );
}

// Libellés dans `admin.dashboard.postType.*`.
const TYPE_DISPLAY: Record<string, { key: string; className: string }> = {
  prouve: { key: "prouve", className: "tg g" },
  lab: { key: "lab", className: "tg jv-dashboard-tg-n" },
  warmup: { key: "warmup", className: "tg a" },
  promo: { key: "promo", className: "tg v" },
};

function TypeTag({ type }: { type: string }) {
  const tt = useTranslations("admin.dashboard.postType");
  const d = TYPE_DISPLAY[type] ?? TYPE_DISPLAY.promo;
  return <span className={d.className}>{tt(d.key as "prouve")}</span>;
}

function EmptyRow({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <div className="jv-dashboard-empty">
      {icon}
      {label}
    </div>
  );
}

/** Squelette aux proportions de la maquette (rangée 1, bandeau, rangée 2). */
function ActionSkeleton() {
  return (
    <>
      <section className="row">
        <Skeleton className="h-[305px] rounded-[28px]" style={{ flex: "1 1 320px" }} />
        <Skeleton className="h-[305px] rounded-[28px]" style={{ flex: "2 1 560px" }} />
      </section>
      <Skeleton className="h-[60px] rounded-[20px]" />
      <section className="row">
        <Skeleton className="h-[520px] rounded-[28px]" style={{ flex: "5 1 440px" }} />
        <Skeleton className="h-[520px] rounded-[28px]" style={{ flex: "7 1 520px" }} />
      </section>
    </>
  );
}

// ─── « Ce que ça a rapporté » (conversion par créatrice) ─────────────────────

type ConversionData = FunctionReturnType<
  typeof api.conversionSync.readConversionAllTime
>;

/** Horodatage → "30/08 à 12h30" (Paris) — la fraîcheur d'une colonne se lit à
 *  l'heure, pas à la journée. */
function frDateTime(ms: number, locale: string = "fr-FR"): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: "Europe/Paris",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(new Date(ms))
    .replace(", ", " à ");
}

/** "YYYY-MM-DD" → "18/07/2026". */
function frDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function ConversionCard({ data }: { data: ConversionData | undefined }) {
  const tr = useTranslations("admin.dashboard.ConversionSection");
  const ta = useTranslations("admin.dashboard.ActionDashboard");
  const trow = useTranslations("admin.dashboard.ConversionRow");
  const tc = useTranslations("admin.dashboard.ConversionCells");
  const projectPath = useProjectPath();

  const head = (
    <div className="ch">
      <h2 className="cti">
        <Ic d={IC.coins} className="l" />
        {ta("ceQueCaARapporte")}
      </h2>
    </div>
  );
  if (data === undefined) {
    return (
      <article className="card">
        {head}
        <Skeleton className="h-24 rounded-[18px]" />
      </article>
    );
  }
  if (data === null) {
    return (
      <article className="card">
        {head}
        <EmptyRow icon={<CalendarClockIcon className="i s" />} label={tr("pasEncoreDeDonneesPremiere")} />
      </article>
    );
  }

  // Tout est DÉJÀ mis en forme par le serveur (convex/conversionSync) : lignes
  // affichées, totaux, conflits de refs, plages et attributions douteuses. Le
  // composant ne dérive plus rien — il n'a donc plus besoin des lignes brutes
  // par ref, ni de la liste des créatrices, ni de celle des influenceuses.
  const d = data.display;
  const conflicts = data.conflicts;
  const spanByRef = new Map(Object.entries(data.spans));
  const suspectRefs = new Set(data.suspectRefs);
  const mesurees = d.rows.filter(
    (r): r is Exclude<ConversionDisplayRow, { kind: "no-ref" }> => r.kind !== "no-ref",
  );
  const sansRef = d.rows.filter(
    (r): r is Extract<ConversionDisplayRow, { kind: "no-ref" }> => r.kind === "no-ref",
  );

  return (
    <article className="card jv-dashboard-conv">
      {head}
      {conflicts.length > 0 && (
        <div className="jv-dashboard-note">
          <b>{tr("refPorteeParPlusieursPersonnes", { count: conflicts.length })}</b>{" "}
          {tr("chacuneAfficheLesMemesChiffres")}{" "}
          {conflicts.map((c) => `« ${c.ref} » : ${c.holders.join(", ")}`).join(" · ")}
        </div>
      )}
      <div className="jv-dashboard-meta">
        <span>
          {tr("depuisLeJourCollecteAttribution", {
            date: frDate(data.firstDate),
            collectedDays: data.collectedDays,
          })}
        </span>
        {/* DEUX CADENCES dans le même tableau, écrites plutôt que sues. Les
            visiteurs viennent d'un relevé PostHog quotidien de 23 h ; les ventes
            sont lues en direct sur Whop, synchronisé toutes les heures. Sans
            cette ligne, une colonne arrêtée à la veille et une colonne à l'heure
            se lisent comme si elles décrivaient le même instant. */}
        <span>
          <b>{tr("visiteursEtInscrits")}</b>{" "}
          {data.visitorsThroughDate === null
            ? tr("enAttenteDuPremierReleve")
            : tr("arretesAuReleveQuotidienDe", { date: frDate(data.visitorsThroughDate) })}{" "}
          · <b>{tr("ventesEtRevenu")}</b>{" "}
          {data.salesSyncMs === null
            ? tr("enAttenteDeLaSynchro")
            : tr("aJourSynchroWhopDu", { date: frDateTime(data.salesSyncMs) })}
        </span>
      </div>
      <div className="tw">
        <table className="tb">
          <thead>
            <tr>
              <th scope={COL}>{ta("colRef")}</th>
              <th scope={COL} className="nu">{tc("visiteurs")}</th>
              <th scope={COL} className="nu">{tc("signups")}</th>
              <th scope={COL} className="nu">{tc("ventes")}</th>
              <th scope={COL} className="nu">{tc("revenu")}</th>
            </tr>
          </thead>
          <tbody>
            {mesurees.map((row) => {
              const span = spanByRef.get(row.ref);
              const suspect = suspectRefs.has(row.ref);
              return (
                <tr key={row.kind === "creator" ? `cr:${row.creatorId}` : `ref:${row.ref}`}>
                  <th scope={ROW}>
                    <div className="jv-dashboard-ref">
                      <span className="n">
                        {row.kind === "creator"
                          ? row.creatorName
                          : row.kind === "influencer"
                            ? row.name
                            : row.ref}
                        <em>/{row.ref}</em>
                        {/* Une créatrice PARTIE garde son historique à son nom —
                            le libellé de la fiche et de la table Créateurs. */}
                        {row.kind === "creator" && row.status === "churned" && (
                          <span className="tg jv-dashboard-tg-n">{trow("statutParti")}</span>
                        )}
                      </span>
                      {row.kind === "influencer" && <span className="s">{trow("influenceuse")}</span>}
                      {row.kind === "ref-only" && (
                        <span className="s">{trow("refRattacheeAPersonne")}</span>
                      )}
                      {span !== undefined && (
                        <span className="s">
                          {span.first === span.last
                            ? trow("le", { date: frDate(span.first) })
                            : trow("duAu", { date: frDate(span.first), date2: frDate(span.last) })}
                        </span>
                      )}
                      {suspect && (
                        <span className="w" title={trow("cetteRefPorteDesConversions")}>
                          {trow("donneesAnterieuresASonArrivee")}
                        </span>
                      )}
                    </div>
                  </th>
                  <ConversionCells
                    visitors={row.visitors}
                    signups={row.signups}
                    sales={row.sales}
                    revenue={row.revenue}
                    currency={row.currency}
                  />
                </tr>
              );
            })}
            {/* SANS REF : PAS un zéro — sans ref dans la bio, l'attribution est
                aveugle sur eux. Chaque nom mène à sa fiche, où la ref se règle. */}
            {sansRef.length > 0 && (
              <tr className="jv-dashboard-noref">
                <th scope={ROW} colSpan={5}>
                  <div className="gp">
                    {trow("pasDeRefConfiguree")} · {sansRef.length}
                  </div>
                  <div className="chips">
                    {sansRef.map((r) => (
                      <Link
                        key={r.creatorId}
                        href={projectPath(`/createurs/${r.creatorId}`)}
                        prefetch={false}
                        className="fc"
                        title={trow("lAttributionReposeEntierementSur")}
                      >
                        {r.creatorName}
                      </Link>
                    ))}
                  </div>
                </th>
              </tr>
            )}
            {d.unattributed !== null && (
              <tr className="jv-dashboard-unattr">
                <th scope={ROW}>
                  <div className="jv-dashboard-ref">
                    <span className="n">{tr("sansSource")}</span>
                    <span className="s">{tr("traficEtVentesNonAttribues")}</span>
                  </div>
                </th>
                <ConversionCells
                  visitors={d.unattributed.visitors}
                  signups={d.unattributed.signups}
                  sales={d.unattributed.sales}
                  revenue={d.unattributed.revenue}
                  currency={d.unattributed.currency}
                />
              </tr>
            )}
          </tbody>
          {/* DEUX totaux. Un seul, sous une liste où presque personne n'a de
              chiffre, laisserait croire à une attribution qui n'existe pas : en
              all-time l'essentiel du revenu n'est rattaché à aucune ref. Le
              « Total » reste la somme de TOUT, donc réconciliable avec Whop. */}
          <tfoot>
            <tr>
              <th scope={ROW}>
                {tr("totalAttribue")}
                <span className="s">{tr("refsRattacheesAQuelquUn")}</span>
              </th>
              <ConversionCells
                visitors={d.attributed.visitors}
                signups={d.attributed.signups}
                sales={d.attributed.sales}
                revenue={d.attributed.revenue}
                currency={d.attributed.currency}
              />
            </tr>
            <tr>
              <th scope={ROW}>
                {tr("total")}
                <span className="s">{tr("orphelinesEtSansSourceComprises")}</span>
              </th>
              <ConversionCells
                visitors={d.total.visitors}
                signups={d.total.signups}
                sales={d.total.sales}
                revenue={d.total.revenue}
                currency={d.total.currency}
              />
            </tr>
          </tfoot>
        </table>
      </div>
    </article>
  );
}

/** Cellules chiffrées — « — » = source jamais collectée ce jour, pas un zéro. */
function ConversionCells({
  visitors,
  signups,
  sales,
  revenue,
  currency,
}: {
  visitors: number | null;
  signups: number | null;
  sales: number | null;
  revenue: number | null;
  currency: string | null;
}) {
  const loc = useIntlLocale();
  const cell = (v: number | null) =>
    v === null ? <td className="nu dim2">—</td> : <td className="nu">{formatNumber(v, loc)}</td>;
  return (
    <>
      {cell(visitors)}
      {cell(signups)}
      {cell(sales)}
      {revenue === null ? (
        <td className="nu dim2">—</td>
      ) : (
        <td className="nu">{formatMoney(revenue, currency ?? undefined, loc)}</td>
      )}
    </>
  );
}
