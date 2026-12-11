"use client";

import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import { formatMoney } from "@/lib/format-rate";
import { toDisplayAmount, conversionNote } from "@/lib/currency-display";
import { computeChurn } from "@/lib/churn";
import { acquisitionCostPerClient } from "@/lib/retention-cost";
import { clampWindow, formatDayShort, formatWindow } from "@/lib/analytics-window";
import type { AnalyticsWindow, DataRange } from "@/lib/analytics-window";
import {
  REASON_NONE,
  REASON_SKIPPED,
  summarizeCancelReasons,
  type CancelFlowPayload,
  type CancelServerPayload,
} from "@/convex/cancelReasons";
import {
  HubCard,
  HubCardHeader,
  HubNotice,
  HubEmptyState,
  ColLabel,
  KpiTile,
  dash,
  pct,
  pctFromFraction,
} from "./HubPrimitives";
// Seuils de lecture et ratio : dans convex/churn.ts, partagés avec l'outil MCP
// `retention` — Claude juge « concluant » exactement quand l'écran le juge.
import {
  ANALYSIS_WINDOW_DAYS,
  COHORT_MIN_CLIENTS,
  HORIZON_DAYS,
  MIN_RESOLVED_DUE,
  SAMPLE_THRESHOLD,
  WHOP_WEBHOOK_FIX_MS,
  ratioRevenuCout,
} from "@/convex/churn";
import { EXPLAIN } from "./explanations";
import { UsersIcon } from "lucide-react";
import { MixedCurrencyNotice } from "@/components/MixedCurrencyNotice";
import type { ChurnData, AttributionData } from "./types";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Onglet RÉTENTION (churn). Deux états séparés : RÉSILIÉ (annulé, accès encore
 * valide) vs EXPIRÉ (accès perdu = vrai churn). La carte montre AUSSI ce qui ARRIVE
 * (pertes d'accès à venir + clients projetés), et pour chaque résiliation le DÉLAI
 * paiement→annulation : c'est lui qui distingue le bug (annulé en minutes, jamais
 * eu d'accès) du produit (annulé après avoir eu accès). L'accès applicatif exact par
 * personne n'est pas ingéré ici, donc on ne l'arbitre pas sur une date : on montre
 * le délai, qui est le fait.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** Délai lisible depuis des ms : minutes si court, puis heures, puis jours. */
function formatDelay(ms: number | null): string {
  if (ms === null) return "—";
  const min = ms / 60000;
  if (min < 90) return `${Math.round(min)} min`;
  const h = ms / 3_600_000;
  if (h < 48) return `${Math.round(h * 10) / 10} h`;
  return `${Math.round((h / 24) * 10) / 10} j`;
}

/** Date courte « 4 août 11:49 ». */
function frDateTime(ms: number | null): string {
  if (ms === null) return "—";
  return new Date(ms).toLocaleString("fr-FR", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Libellés du questionnaire, mot pour mot ceux que l'app montre (app Snytch, fr). */
const CANCEL_REASON_LABELS: Record<string, string> = {
  got_my_answer: "J'ai eu ma réponse",
  too_expensive: "C'est trop cher",
  not_enough: "Je n'ai pas vu assez de choses",
  target_inactive: "La personne ne bouge plus",
  other: "Autre chose",
  [REASON_SKIPPED]: "Question passée",
  [REASON_NONE]: "Parti avant la question",
};

/** Part d'un total, « — » quand le total est nul (jamais « 0 % » sur rien). */
function share(n: number, total: number, loc: string): string {
  return total > 0 ? pctFromFraction(n / total, loc) : "—";
}

/**
 * MOTIFS DE RÉSILIATION — le questionnaire de l'app, ses contre-offres, et la
 * part des résiliations qui n'y passent pas. Calcul dans convex/cancelReasons,
 * partagé avec l'outil MCP `retention`.
 *
 * La période porte sur le JOUR DU QUESTIONNAIRE, pas sur la cohorte
 * d'acquisition qui borne le reste de l'onglet : la carte le dit en tête.
 */
function CancelReasonsCard({
  data,
  window,
  dataRange,
}: {
  /** null = PostHog non configuré sur le projet. */
  data: { flow: CancelFlowPayload; server: CancelServerPayload } | null;
  window: AnalyticsWindow | null;
  dataRange: DataRange | null;
}) {
  const loc = useIntlLocale();
  const s = useMemo(
    () => (data ? summarizeCancelReasons(data.flow, data.server, window) : null),
    [data, window],
  );
  // Ce que la période couvre VRAIMENT : PostHog n'est relu que sur 90 jours.
  const span = window ? (clampWindow(window, dataRange) ?? window) : dataRange
    ? { from: dataRange.first, to: dataRange.last }
    : null;
  const header = (
    <HubCardHeader
      title="Motifs de résiliation"
      subtitle={`Le questionnaire que l'app pose avant d'annuler, et ses contre-offres. Source PostHog (Whop ne connaît ni le motif ni la pause). Période : jour du questionnaire${span ? `, ${formatWindow(span)}` : ""} — pas la cohorte d'acquisition du reste de l'onglet.`}
    />
  );
  if (data === null || s === null) {
    return (
      <HubCard>
        {header}
        <p className="jv-analytics-foot">
          PostHog n&apos;est pas configuré sur ce projet : le questionnaire de
          résiliation n&apos;est lu nulle part ailleurs.
        </p>
      </HubCard>
    );
  }
  if (data.flow.rows.length === 0 && data.server.rows.length === 0) {
    return (
      <HubCard>
        {header}
        <p className="jv-analytics-foot">
          En attente de la première synchro PostHog (cron horaire ou
          Actualiser).
        </p>
      </HubCard>
    );
  }
  const pauseDetail = s.offers.pauseMonths
    .map((p) => `${p.months} mois : ${formatNumber(p.persons, loc)}`)
    .join(" · ");
  return (
    <HubCard>
      {header}
      <div className="tiles c4">
        <KpiTile
          label="Passées par le questionnaire"
          value={dash(s.persons, loc)}
          delta={null}
          hint={`${formatNumber(s.answered, loc)} ont donné un motif`}
        />
        <KpiTile
          label="Retenues par une contre-offre"
          value={dash(s.outcomes.retained, loc)}
          delta={null}
          hint={`${share(s.outcomes.retained, s.persons, loc)} des personnes du parcours`}
        />
        <KpiTile
          label="Pauses acceptées"
          value={dash(s.offers.acceptedPause, loc)}
          delta={null}
          hint={pauseDetail || "aucune pause posée"}
        />
        <KpiTile
          label="Résiliations sans questionnaire"
          value={s.server.canceled === 0 ? "—" : `≤ ${formatNumber(s.server.withoutFlow, loc)}`}
          delta={null}
          hint={`sur ${formatNumber(s.server.canceled, loc)} vues par le serveur (${share(s.server.withoutFlow, s.server.canceled, loc)}, borne haute)`}
        />
      </div>
      <div className="flex flex-col gap-6">
        {s.persons === 0 ? (
          <p className="jv-analytics-foot">
            — personne n&apos;est passé par le questionnaire sur la période.
          </p>
        ) : (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Motif</th>
                  <th scope="col" className="nu">Personnes</th>
                  <th scope="col" className="nu">Part des réponses</th>
                  <th scope="col" className="nu">Ont résilié</th>
                  <th scope="col" className="nu">Retenues</th>
                  <th scope="col" className="nu">Parties en cours</th>
                </tr>
              </thead>
              <tbody>
                {s.reasons.map((r) => {
                  const answer = r.reason !== REASON_SKIPPED && r.reason !== REASON_NONE;
                  return (
                    <tr key={r.reason || "(none)"} aria-label={`Motif ${r.reason || "(none)"}`}>
                      <td className={answer ? undefined : "italic text-[var(--jv-tx2)]"}>
                        {CANCEL_REASON_LABELS[r.reason] ?? r.reason}
                      </td>
                      <td className="nu font-semibold">{formatNumber(r.persons, loc)}</td>
                      <td className="nu">{answer ? share(r.persons, s.answered, loc) : "—"}</td>
                      <td className="nu">{formatNumber(r.canceled, loc)}</td>
                      <td className="nu">
                        {r.retained > 0 ? (
                          <span className="pos font-medium">{formatNumber(r.retained, loc)}</span>
                        ) : (
                          <span className="dim2">0</span>
                        )}
                      </td>
                      <td className="nu text-[var(--jv-tx2)]">{formatNumber(r.abandoned, loc)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="tw max-w-[560px]">
          <table className="tb">
            <thead>
              <tr>
                <th scope="col">Contre-offre</th>
                <th scope="col" className="nu">Cliquée</th>
                <th scope="col" className="nu">Acceptée</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Mettre en pause</td>
                <td className="nu">{formatNumber(s.offers.selectedPause, loc)}</td>
                <td className="nu font-semibold">{formatNumber(s.offers.acceptedPause, loc)}</td>
              </tr>
              <tr>
                <td>Changer de cible</td>
                <td className="nu">{formatNumber(s.offers.selectedSwap, loc)}</td>
                <td className="nu font-semibold">{formatNumber(s.offers.acceptedSwap, loc)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      {s.server.pausedBefore > 0 ? (
        <HubNotice tone="w">
          <strong>
            {formatNumber(s.server.pausedBefore, loc)} résiliation(s) enregistrée(s)
            par le serveur suivent une pause acceptée.
          </strong>{" "}
          Mesuré le 27/10 : presque toutes les pauses en ont une, souvent
          environ 7 jours après. Tant que l&apos;app n&apos;a pas dit si une pause
          remonte du serveur comme une résiliation, une pause acceptée n&apos;est
          pas un client sauvé.
        </HubNotice>
      ) : null}
      <p className="jv-analytics-foot">
        Une personne compte une fois, avec le dernier motif qu&apos;elle a donné
        (passer la question ensuite ne l&apos;efface pas) et le dernier
        dénouement (retenue par une pause puis revenue annuler = résiliation).
        « Autre chose » n&apos;a pas de détail : l&apos;app n&apos;envoie aucun texte
        libre. « Sans questionnaire » : résiliation faite directement sur Whop,
        échec de paiement que Whop annule — ou personne que PostHog n&apos;a pas
        reliée entre l&apos;app et le serveur, d&apos;où la borne haute.
      </p>
    </HubCard>
  );
}

/**
 * Barre de proportion posée à côté d'un nombre de table (cohortes, cycles) :
 * l'œil compare les lignes sans relire les chiffres. `dim` = ligne non
 * interprétable (trop peu de clients) — la barre s'efface avec elle.
 */
function Barre({ part, dim = false }: { part: number; dim?: boolean }) {
  return (
    <span className="jv-analytics-hbar inline-block w-16 align-middle sm:w-24" aria-hidden="true">
      <i
        className={dim ? "n" : undefined}
        style={{ width: `${Math.max(part > 0 ? 3 : 0, Math.min(100, part * 100))}%` }}
      />
    </span>
  );
}

export function RetentionTab({
  churn,
  attribution,
  clientWindow,
  dataRange,
  now,
  cancelReasons,
}: {
  /**
   * Questionnaire de résiliation (PostHog). null = PostHog non configuré ;
   * `undefined` tant que l'agrégat produit n'est pas chargé.
   */
  cancelReasons?: { flow: CancelFlowPayload; server: CancelServerPayload } | null;
  churn: ChurnData;
  /**
   * NON fenêtrée. Tout ce que cet onglet compare porte sur toute la profondeur ;
   * `acquisitionCostPerClient` refuse d'ailleurs une attribution fenêtrée.
   */
  attribution:
    | (AttributionData & {
        /**
         * Présent UNIQUEMENT sur l'attribution fenêtrée. Déclaré ici pour que le
         * jour où quelqu'un la rebranche sur cet onglet, la garde le voie et
         * rende un tiret plutôt qu'un quotient de deux populations.
         */
        costWindow?: AnalyticsWindow | null;
      })
    | undefined;
  /**
   * Période de la COHORTE servie par `churn` — les clients comptés sont ceux
   * acquis dedans. Doit coïncider avec la fenêtre des coûts, sinon le coût par
   * client rend un tiret plutôt qu'un quotient de deux populations.
   */
  clientWindow: AnalyticsWindow | null;
  /** Profondeur réellement collectée — sert à prouver qu'une fenêtre couvre tout. */
  dataRange: DataRange | null;
  now: number;
}) {
  const loc = useIntlLocale();
  const result = useMemo(
    () =>
      computeChurn(churn.memberships, {
        now,
        periodStartMs: now - ANALYSIS_WINDOW_DAYS * DAY_MS,
        webhookFixMs: WHOP_WEBHOOK_FIX_MS,
        horizonMs: HORIZON_DAYS * DAY_MS,
        sampleThreshold: SAMPLE_THRESHOLD,
      }),
    [churn.memberships, now],
  );

  const planName = useMemo(
    () => new Map(churn.planLabels.map((p) => [p.planId, p.name])),
    [churn.planLabels],
  );
  const planLabel = (planId: string) => planName.get(planId) ?? planId;

  // L'ANCIENNE projection (net/paiement × moyenne de cycles) est SUPPRIMÉE : elle
  // comptait les abonnements encore en cours comme des clients à un seul cycle,
  // ce qui écrasait la durée de vie — mesurer une espérance de vie sur une
  // population encore vivante. Remplacée par les trois chiffres nommés plus bas
  // (revenu à ce jour, projection dérivée du TAUX, cohortes).

  // Renouvellements — Whop SEUL fait foi (billing_reason + état des abonnements).
  const renewals = churn.configured ? churn.renewals : null;

  const concluant =
    renewals !== null && renewals.resolvedDueCount >= MIN_RESOLVED_DUE;
  /** Cohortes mûres = la majorité des clients a atteint au moins une échéance. */
  const cohortsMature =
    renewals !== null && renewals.matureShare !== null && renewals.matureShare >= 0.5;

  // Projection : dérivée du TAUX (1/(1−t)), pas d'une moyenne de cycles que les
  // abonnements jeunes écrasent. À 100 % la formule diverge — un taux sans échec
  // observé ne vaut pas « valeur infinie », on affiche la borne basse à la place.
  const projectedLabel = !renewals
    ? "—"
    : !concluant
      ? "non concluant"
      : renewals.projectedPerClientResolved !== null
        ? formatMoney(renewals.projectedPerClientResolved, churn.currency, loc)
        : renewals.projectedPerClientWorstCase !== null
          ? `≥ ${formatMoney(renewals.projectedPerClientWorstCase, churn.currency, loc)}`
          : "—";
  const projectedHint = !renewals
    ? ""
    : !concluant
      ? `${formatNumber(renewals.resolvedDueCount, loc)} échéance(s) tranchée(s), seuil ${MIN_RESOLVED_DUE}`
      : renewals.projectedPerClientResolved !== null
        ? `taux ${pctFromFraction(renewals.renewalRateResolved, loc)} · ${formatNumber(renewals.resolvedDueCount, loc)} échéances observées`
        : `taux ${pctFromFraction(renewals.renewalRateResolved, loc)} — 1/(1−t) diverge, borne basse affichée`;

  // Coût d'acquisition : MÊME dénominateur que le revenu par client (les clients
  // payants Whop), et converti dans la devise du revenu — le comparer brut
  // reviendrait à opposer des dollars à des euros.
  // Passage OBLIGÉ par lib/retention-cost : le calcul refuse de diviser un coût
  // fenêtré par les clients payants Whop, qui ne le sont jamais. Écrit à la main
  // ici, il l'a fait pendant une journée en prod (#167).
  const acqCostPayCur = renewals
    ? acquisitionCostPerClient(
        {
          promo: attribution?.costs.promo ?? null,
          promoBonus: attribution?.costs.promoBonus ?? null,
          window: attribution?.costWindow ?? null,
        },
        renewals.payingMembers,
        dataRange ?? null,
        clientWindow,
      )
    : null;
  // Passage par le module partagé (cf ConvertedAmount) plutôt qu'une
  // multiplication locale. Deux raisons : un seul site du hub formate un montant
  // de paie, et surtout ce calcul lisait `fxRateToRevenue` BRUT — si paie et
  // revenu venaient à partager la même devise, il aurait appliqué le taux du
  // projet au lieu de 1. `effectiveFxRate`, derrière le module, tranche ce cas.
  const acqCost = toDisplayAmount(acqCostPayCur, {
    payCurrency: attribution?.payCurrency,
    revenueCurrency: churn?.currency,
    fxRateToRevenue: attribution?.fxRateToRevenue,
  });
  // Dans la devise du revenu : converti, OU déjà dans la même devise (taux 1).
  // Tester `converted` seul masquait le coût — et le ratio — de tout projet dont
  // la paie et le revenu partagent la même devise.
  const acqCostRevCur = acqCost !== null && acqCost.rate !== null ? acqCost.value : null;
  const ratioToDate = ratioRevenuCout(renewals?.revenueToDatePerClient, acqCost);
  const ratioWorst = ratioRevenuCout(renewals?.projectedPerClientWorstCase, acqCost);

  if (!churn.configured) {
    return (
      <HubEmptyState
        icon={UsersIcon}
        title="Whop non configuré"
        description="Le churn vient de l'état des abonnements Whop. Reliez le projet à son compte Whop pour l'alimenter."
      />
    );
  }
  // Une cohorte VIDE n'est pas une absence de synchro : le dire, sinon on part
  // vérifier Whop pour rien.
  if (churn.memberships.length === 0) {
    return (
      <HubEmptyState
        icon={UsersIcon}
        title={
          churn.cohortFrom
            ? "Aucun client acquis sur cette période"
            : "En attente des abonnements Whop"
        }
        description={
          churn.cohortFrom
            ? `Personne n'a payé pour la première fois entre le ${formatDayShort(churn.cohortFrom)} et le ${formatDayShort(churn.cohortTo ?? churn.cohortFrom)}. Élargissez la période : les abonnements existent, ils ont simplement démarré ailleurs.`
            : "Aucun abonnement n'a encore été synchronisé depuis Whop. La carte s'alimentera dès la première synchro des memberships (cron horaire ou Actualiser)."
        }
      />
    );
  }

  const devisesMelangees = (renewals?.securedCurrencies.length ?? 0) > 1;
  const maxParClient = Math.max(
    0,
    ...(renewals?.cohorts ?? []).map((c) => c.netPerClient),
  );
  const maxCycles = Math.max(0, ...(renewals?.cycleDistribution ?? []).map((c) => c.members));
  return (
    <div className="flex flex-col gap-4">
      {/* A5 — les montants de l'onglet sont convertis au taux du projet (le dire),
          ou zéroïsés par abstention quand une devise n'a pas de taux (le dire
          plus fort : ce 0 n'est pas un montant). */}
      <MixedCurrencyNotice
        mixed={devisesMelangees}
        conversions={churn.conversions}
        currency={churn.currency}
        currencies={
          devisesMelangees
            ? renewals?.securedCurrencies
            : [churn.currency ?? "", ...churn.conversions.map((c) => c.from)].filter(Boolean)
        }
      />
      {/* De QUI parle cet onglet. « 40 clients » sans dire lesquels se lit comme
          un total — et la rétention d'une cohorte jeune n'a rien à voir avec
          celle de toute la base. */}
      {churn.cohortFrom ? (
        <HubNotice tone="i">
          <strong>
            Cohorte du {formatDayShort(churn.cohortFrom)} au{" "}
            {formatDayShort(churn.cohortTo ?? churn.cohortFrom)}
          </strong>{" "}
          : {formatNumber(churn.memberships.length, loc)} abonnement(s) dont le{" "}
          <strong>premier encaissement</strong> tombe dans cette période, suivis{" "}
          <strong>jusqu&apos;à aujourd&apos;hui</strong>{" "}— renouvellements
          postérieurs compris. Les abonnements qui n&apos;ont JAMAIS encaissé
          (essais, paiements refusés) n&apos;appartiennent à aucune cohorte : ils
          sortent du compte, ce qui déplace aussi le taux de résiliation. Et une
          cohorte récente a mécaniquement moins d&apos;historique qu&apos;une
          ancienne : sa durée de vie et son revenu par client sont des planchers,
          pas des verdicts.
        </HubNotice>
      ) : null}
      {/* Avertissement — échantillon (premiers renouvellements ~2 août) */}
      {!result.sampleSufficient ? (
        <HubNotice tone="w">
          <strong>Échantillon insuffisant pour les taux de renouvellement.</strong>{" "}
          Les premiers renouvellements hebdomadaires tombent vers le 2 août :{" "}
          <strong>{formatNumber(result.reachedTerm, loc)}</strong> abonnement(s) sont
          réellement arrivés à échéance, sous le seuil de {SAMPLE_THRESHOLD}. Le taux
          de renouvellement et la projection restent non interprétables tant qu&apos;on
          n&apos;a pas assez d&apos;abonnements arrivés au bout d&apos;une période.
        </HubNotice>
      ) : null}

      {/* ── Le verdict : un chiffre dominant par carte, le reste en tuiles ── */}
      <div className="row">
        {/* KPI churn : le taux domine, résiliations et expirations l'expliquent */}
        <HubCard style={{ flex: "1 1 360px" }}>
          <div className="ch">
            <span className="cti">
              <ColLabel label="Taux de résiliation" info={EXPLAIN.tauxResiliation} />
            </span>
          </div>
          <div className="kl">
            <span className="big m">{pct(result.cancelRate, loc)}</span>
            <span className="mut">
              {`${formatNumber(result.resiliations, loc)} / ${formatNumber(result.clients, loc)} clients`}
            </span>
          </div>
          <div className="tiles c2">
            <KpiTile
              label="Résiliations"
              value={dash(result.resiliations, loc)}
              delta={null}
              hint="annulés, accès encore valide"
              info={EXPLAIN.churnResilieExpire}
            />
            <KpiTile
              label="Expirations"
              value={dash(result.expirations, loc)}
              delta={null}
              hint="accès perdu · vrai churn"
              info={EXPLAIN.churnResilieExpire}
            />
          </div>
        </HubCard>

        {/* RENOUVELLEMENTS — la métrique qui décide si le moteur est viable */}
        {renewals ? (
          <HubCard style={{ flex: "2 1 600px" }}>
            <div className="ch">
              <span className="cti">Revenu à ce jour par client</span>
            </div>
            <div className="kl">
              <span className="big m">
                {renewals.revenueToDatePerClient === null
                  ? "—"
                  : formatMoney(renewals.revenueToDatePerClient, churn.currency, loc)}
              </span>
              <span className="mut">
                {renewals.securedCurrencies.length > 1
                  ? `devises mélangées (${renewals.securedCurrencies.join(", ")}) — aucun ratio calculable`
                  : `${formatMoney(renewals.netTotal, churn.currency, loc)} encaissés / ${formatNumber(renewals.securedMembers, loc)} clients au net sécurisé${
                      renewals.atRiskOnlyMembers > 0
                        ? ` · ${formatNumber(renewals.atRiskOnlyMembers, loc)} client(s) hors ratio (argent en litige)`
                        : ""
                    }`}
              </span>
            </div>
            <div className="tiles">
              <KpiTile
                label="Revenu projeté par client"
                value={projectedLabel}
                delta={null}
                hint={projectedHint}
              />
              <KpiTile
                label="Revenu de renouvellement"
                value={formatMoney(renewals.renewalNet, churn.currency, loc)}
                delta={null}
                hint={
                  renewals.renewalShare === null
                    ? "aucun revenu classé"
                    : `${pctFromFraction(renewals.renewalShare, loc)} du revenu classé · ${formatNumber(renewals.renewalCount, loc)} paiements`
                }
              />
              <KpiTile
                label="Maturité des cohortes"
                value={renewals.matureShare === null ? "—" : pctFromFraction(renewals.matureShare, loc)}
                delta={null}
                hint={`${formatNumber(renewals.due.notYetDue, loc)} client(s) encore dans leur 1re période`}
              />
            </div>
          </HubCard>
        ) : null}
      </div>

      {renewals ? (
        <>
          {/* Le ratio ne veut rien dire tant que les cohortes sont vertes. */}
          {!cohortsMature ? (
            <HubNotice tone="w">
              <strong>Cohortes encore vertes.</strong>{" "}
              {formatNumber(renewals.due.notYetDue, loc)} client(s) sur{" "}
              {formatNumber(renewals.payingMembers, loc)}{" "}n&apos;ont pas encore atteint une
              seule échéance. Tant que c&apos;est le cas, ni le taux de renouvellement
              ni la projection ni le ratio face au coût d&apos;acquisition ne sont
              interprétables — c&apos;est mesurer une espérance de vie sur une
              population encore vivante.
            </HubNotice>
          ) : null}

          <div className="row">
            {/* Taux de renouvellement — DEUX bornes, et le sort des past_due dit. */}
            <HubCard style={{ flex: "3 1 560px" }}>
              <HubCardHeader
                title="Taux de renouvellement"
                subtitle="Calculé sur les seules échéances TRANCHÉES. Les renouvellements en cours de relance ne sont comptés ni en succès ni en échec — ils bornent la fourchette."
              />
              <div className="tiles">
                <KpiTile
                  label="Sur échéances résolues"
                  value={
                    renewals.renewalRateResolved === null
                      ? "—"
                      : pctFromFraction(renewals.renewalRateResolved, loc)
                  }
                  delta={null}
                  hint={`${formatNumber(renewals.due.renewed, loc)} renouvelées / ${formatNumber(renewals.resolvedDueCount, loc)} tranchées`}
                />
                <KpiTile
                  label="Borne basse"
                  value={
                    renewals.renewalRateWorstCase === null
                      ? "—"
                      : pctFromFraction(renewals.renewalRateWorstCase, loc)
                  }
                  delta={null}
                  hint={`si les ${formatNumber(renewals.due.pending, loc)} en attente échouaient toutes`}
                />
                <KpiTile
                  label="En attente de relance"
                  value={dash(renewals.due.pending, loc)}
                  delta={null}
                  hint={`${formatMoney(renewals.pendingRenewalAmount, churn.currency, loc)} bruts en suspens`}
                />
              </div>
              <div className="tw">
                <table className="tb">
                  <thead>
                    <tr>
                      <th scope="col">Issue de l&apos;échéance</th>
                      <th scope="col" className="nu">Abonnements</th>
                      <th scope="col">Compté dans le taux ?</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>Renouvelée</td>
                      <td className="nu">{formatNumber(renewals.due.renewed, loc)}</td>
                      <td className="text-[var(--jv-tx2)]">oui — au numérateur</td>
                    </tr>
                    <tr>
                      <td className="jv-analytics-wrap">Échouée (accès expiré, sans relance)</td>
                      <td className="nu">{formatNumber(renewals.due.failed, loc)}</td>
                      <td className="text-[var(--jv-tx2)]">oui — au dénominateur</td>
                    </tr>
                    <tr className="text-[var(--jv-warn)]">
                      <td className="jv-analytics-wrap font-medium">
                        En attente (past_due, Whop relance)
                      </td>
                      <td className="nu font-medium">{formatNumber(renewals.due.pending, loc)}</td>
                      <td className="jv-analytics-wrap font-medium">
                        NON — issue inconnue, uniquement dans la borne basse
                      </td>
                    </tr>
                    <tr>
                      <td>Pas encore due</td>
                      <td className="nu">{formatNumber(renewals.due.notYetDue, loc)}</td>
                      <td className="text-[var(--jv-tx2)]">non — n&apos;a rien décidé</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </HubCard>

            {/* Face au coût d'acquisition — même dénominateur, devises converties. */}
            <HubCard style={{ flex: "2 1 420px" }}>
              <HubCardHeader
                title="Revenu par client contre coût d'acquisition"
                subtitle="Deux devises : le coût créateurs est en dollars, le revenu Whop en euros. Le coût est converti au taux du projet pour être comparable — jamais soustrait brut."
              />
              {acqCostRevCur === null ? (
                <p className="jv-analytics-foot">
                  Coût d&apos;acquisition indisponible (coût par vidéo manquant ou taux
                  de change du projet non réglé) — aucun ratio affiché plutôt qu&apos;un
                  ratio inventé.
                </p>
              ) : (
                <div className="tw">
                  <table className="tb">
                    <thead>
                      <tr>
                        <th scope="col">Grandeur</th>
                        <th scope="col" className="nu">Par client</th>
                        <th scope="col" className="nu">
                          Ratio / coût d&apos;acquisition
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td className="jv-analytics-wrap">
                          Coût d&apos;acquisition
                          <span className="dim2"> ({conversionNote(acqCost, loc)})</span>
                        </td>
                        <td className="nu">{formatMoney(acqCostRevCur, churn.currency, loc)}</td>
                        <td className="nu dim2">1,00</td>
                      </tr>
                      <tr>
                        <td>Revenu à ce jour</td>
                        <td className="nu">
                          {renewals.revenueToDatePerClient === null
                            ? "—"
                            : formatMoney(renewals.revenueToDatePerClient, churn.currency, loc)}
                        </td>
                        <td
                          className={cn(
                            "nu font-semibold",
                            ratioToDate !== null && (ratioToDate >= 1 ? "pos" : "neg"),
                          )}
                        >
                          {ratioToDate === null ? "—" : ratioToDate.toFixed(2)}
                        </td>
                      </tr>
                      <tr>
                        <td>Revenu projeté (borne basse)</td>
                        <td className="nu">
                          {renewals.projectedPerClientWorstCase === null
                            ? "—"
                            : formatMoney(
                                renewals.projectedPerClientWorstCase,
                                churn.currency, loc,
                              )}
                        </td>
                        <td
                          className={cn(
                            "nu font-semibold",
                            ratioWorst !== null && (ratioWorst >= 1 ? "pos" : "neg"),
                          )}
                        >
                          {ratioWorst === null ? "—" : ratioWorst.toFixed(2)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
              <p className="jv-analytics-foot mt-auto">
                Un ratio supérieur à 1 signifie que le client rapporte plus qu&apos;il
                n&apos;a coûté. {cohortsMature ? "" : "Non concluant à ce stade : "}
                {cohortsMature
                  ? ""
                  : "la majorité des abonnements n'a pas franchi une seule échéance."}
              </p>
            </HubCard>
          </div>

          {/* Renouvellement PAR OFFRE — un écart ici est une décision de pricing */}
          <HubCard>
            <HubCardHeader
              title="Renouvellement par offre"
              subtitle="Deux offres au même taux global peuvent diverger. Si la petite renouvelle deux fois moins bien que la grande, c'est une décision de pricing — elle ne dépend d'aucun test A/B."
            />
            {renewals.byPlanOutcome.length === 0 ? (
              <p className="jv-analytics-foot">
                Aucune échéance atteinte sur aucune offre.
              </p>
            ) : (
              <div className="tw">
                <table className="tb">
                  <thead>
                    <tr>
                      <th scope="col">Offre</th>
                      <th scope="col" className="nu">Renouvelés</th>
                      <th scope="col" className="nu">En attente</th>
                      <th scope="col" className="nu">Échecs</th>
                      <th scope="col" className="nu">Taux résolu</th>
                      <th scope="col" className="nu">Borne basse</th>
                      <th scope="col">Cause d&apos;échec dominante</th>
                    </tr>
                  </thead>
                  <tbody>
                    {renewals.byPlanOutcome.map((o) => (
                      <tr key={o.planId}>
                        <td>{planLabel(o.planId)}</td>
                        <td className="nu">{formatNumber(o.renewed, loc)}</td>
                        <td className="nu">
                          {o.pending > 0 ? (
                            <span className="font-medium text-[var(--jv-warn)]">
                              {formatNumber(o.pending, loc)}
                            </span>
                          ) : (
                            <span className="dim2">0</span>
                          )}
                        </td>
                        <td className="nu">
                          {o.failed > 0 ? (
                            <span className="neg font-medium">{formatNumber(o.failed, loc)}</span>
                          ) : (
                            <span className="dim2">0</span>
                          )}
                        </td>
                        <td className="nu">
                          {o.rateResolved === null ? "—" : pctFromFraction(o.rateResolved, loc)}
                        </td>
                        <td className="nu font-semibold">
                          {o.rateWorstCase === null ? "—" : pctFromFraction(o.rateWorstCase, loc)}
                        </td>
                        <td className="jv-analytics-wrap min-w-[280px] text-[var(--jv-tx2)]">
                          {o.topFailureCause ?? <span className="dim2">—</span>}
                          {o.pendingAmount > 0 ? (
                            <span className="dim2">
                              {" "}
                              · {formatMoney(o.pendingAmount, churn.currency, loc)} en suspens
                            </span>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {renewals.failureCauses.length > 0 ? (
              <div className="flex flex-col gap-1.5 border-t border-[var(--jv-line)] pt-4">
                <p className="text-[12px] font-medium uppercase tracking-[.07em] text-[var(--jv-tx3)]">
                  Causes d&apos;échec, telles que Whop les formule
                </p>
                {renewals.failureCauses.map((f) => (
                  <p key={f.cause} className="text-[14px] text-[var(--jv-tx2)]">
                    <strong className="font-semibold text-[var(--jv-tx)]">
                      {formatNumber(f.count, loc)}×
                    </strong>{" "}
                    {f.cause}
                  </p>
                ))}
              </div>
            ) : null}
          </HubCard>

          {/* Cohortes — la seule lecture honnête de la durée de vie qui se construit */}
          <HubCard>
            <HubCardHeader
              title="Cohortes par semaine d'acquisition"
              subtitle="Les cohortes anciennes ont un historique, les récentes non. C'est là qu'on voit la durée de vie se construire, sans moyenne qui écrase."
            />
            {renewals.cohorts.length === 0 ? (
              <p className="jv-analytics-foot">Aucun client encaissé.</p>
            ) : (
              <div className="tw">
                <table className="tb">
                  <thead>
                    <tr>
                      <th scope="col">Semaine d&apos;acquisition</th>
                      <th scope="col" className="nu">Clients</th>
                      <th scope="col" className="nu">Cycles franchis</th>
                      <th scope="col" className="nu">Revenu cumulé</th>
                      <th scope="col" className="nu">Par client</th>
                      <th scope="col">Lecture</th>
                    </tr>
                  </thead>
                  <tbody>
                    {renewals.cohorts.map((c) => {
                      const mince = c.clients < COHORT_MIN_CLIENTS;
                      return (
                        <tr key={c.week}>
                          <td className="tabular-nums">{c.week}</td>
                          <td className="nu">{formatNumber(c.clients, loc)}</td>
                          <td className="nu">
                            {formatNumber(c.cycles, loc)}
                            {c.cyclesWithoutNet > 0 ? (
                              <span className="text-[var(--jv-warn)]">
                                {" "}
                                (dont {formatNumber(c.cyclesWithoutNet, loc)} à 0 €)
                              </span>
                            ) : null}
                          </td>
                          <td className="nu">{formatMoney(c.net, churn.currency, loc)}</td>
                          <td className={cn("nu", mince ? "dim2" : "font-semibold")}>
                            <span className="inline-flex items-center justify-end gap-3">
                              <Barre
                                part={maxParClient > 0 ? c.netPerClient / maxParClient : 0}
                                dim={mince}
                              />
                              {formatMoney(c.netPerClient, churn.currency, loc)}
                            </span>
                          </td>
                          <td>
                            {mince ? (
                              <span className="text-[var(--jv-tx2)]">
                                non interprétable ({formatNumber(c.clients, loc)} client
                                {c.clients > 1 ? "s" : ""})
                              </span>
                            ) : (
                              <span className="dim2">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="jv-analytics-foot">
              Sous {COHORT_MIN_CLIENTS}{" "}clients, une cohorte n&apos;est pas une
              tendance : c&apos;est une poignée de personnes. Un cycle « à 0 € » est
              un paiement encaissé puis mis en LITIGE — il compte comme cycle
              (le client a bien payé) mais vaut 0 au net tant que l&apos;issue du
              litige est inconnue, ce qui explique un revenu plus bas que le nombre
              de cycles ne le laisse attendre.
            </p>
          </HubCard>

          <HubCard>
            <HubCardHeader
              title="Revenu nouveau contre revenu de renouvellement"
              subtitle="Source Whop (billing_reason). Un renouvellement n'est PAS un nouveau client : sans cette séparation, une journée faite de renouvellements affiche « 0 client payant » à côté d'un revenu non nul."
            />
            {renewals.unknownPayments > 0 ? (
              <HubNotice tone="w">
                <strong>
                  {formatNumber(renewals.unknownPayments, loc)}{" "}paiement(s) d&apos;origine
                  inconnue
                </strong>{" "}
                ({formatMoney(renewals.unknownNet, churn.currency, loc)}) : importés avant
                la capture de <code>billing_reason</code>. Ils ne sont comptés ni en
                acquisition ni en rétention — la part de renouvellement porte
                uniquement sur le revenu classé.
              </HubNotice>
            ) : null}
            {renewals.days.length === 0 ? (
              <p className="jv-analytics-foot">Aucun paiement encaissé.</p>
            ) : (
              <div className="tw">
                <table className="tb">
                  <thead>
                    <tr>
                      <th scope="col">Jour</th>
                      <th scope="col" className="nu">
                        <ColLabel label="Nouveau" />
                      </th>
                      <th scope="col" className="nu">
                        <ColLabel label="Renouvellement" />
                      </th>
                      <th scope="col" className="nu">
                        <ColLabel label="Cumul renouv." />
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...renewals.days].reverse().map((d) => (
                      <tr key={d.day}>
                        <td className="tabular-nums">{d.day}</td>
                        <td className="nu">
                          {d.newCount === 0 ? (
                            <span className="dim2">—</span>
                          ) : (
                            <>
                              {formatMoney(d.newNet, churn.currency, loc)}{" "}
                              <span className="dim2">({formatNumber(d.newCount, loc)})</span>
                            </>
                          )}
                        </td>
                        <td className="nu font-semibold">
                          {d.renewalCount === 0 ? (
                            <span className="dim2 font-normal">—</span>
                          ) : (
                            <>
                              {formatMoney(d.renewalNet, churn.currency, loc)}{" "}
                              <span className="dim2 font-normal">
                                ({formatNumber(d.renewalCount, loc)})
                              </span>
                            </>
                          )}
                        </td>
                        <td className="nu text-[var(--jv-tx2)]">
                          {formatMoney(d.cumulativeRenewalNet, churn.currency, loc)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </HubCard>

          <div className="row">
            <HubCard style={{ flex: "1 1 420px" }}>
              <HubCardHeader
                title="Renouvellements par offre"
                subtitle="Quelle offre se reconduit, et pour combien de clients distincts."
              />
              {renewals.byPlan.length === 0 ? (
                <p className="jv-analytics-foot">Aucun renouvellement encaissé.</p>
              ) : (
                <div className="tw">
                  <table className="tb">
                    <thead>
                      <tr>
                        <th scope="col">Offre</th>
                        <th scope="col" className="nu">Renouv.</th>
                        <th scope="col" className="nu">Clients</th>
                        <th scope="col" className="nu">Net</th>
                      </tr>
                    </thead>
                    <tbody>
                      {renewals.byPlan.map((r) => (
                        <tr key={r.planId}>
                          <td>{planLabel(r.planId)}</td>
                          <td className="nu">{formatNumber(r.renewalCount, loc)}</td>
                          <td className="nu">{formatNumber(r.members, loc)}</td>
                          <td className="nu font-semibold">
                            {formatMoney(r.renewalNet, churn.currency, loc)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </HubCard>

            <HubCard style={{ flex: "1 1 420px" }}>
              <HubCardHeader
                title="Cycles par client"
                subtitle="Combien de fois un même abonnement a payé. La moyenne SOUS-ESTIME tant que des abonnements sont jeunes."
              />
              {renewals.cycleDistribution.length === 0 ? (
                <p className="jv-analytics-foot">Aucun paiement encaissé.</p>
              ) : (
                <>
                  <div className="tw">
                    <table className="tb">
                      <thead>
                        <tr>
                          <th scope="col">Cycles payés</th>
                          <th scope="col" className="nu">Clients</th>
                        </tr>
                      </thead>
                      <tbody>
                        {renewals.cycleDistribution.map((c) => (
                          <tr key={c.cycles}>
                            <td className="tabular-nums">{formatNumber(c.cycles, loc)}</td>
                            <td className="nu">
                              <span className="inline-flex items-center justify-end gap-3">
                                <Barre part={maxCycles > 0 ? c.members / maxCycles : 0} />
                                {formatNumber(c.members, loc)}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="jv-analytics-foot mt-auto">
                    {formatNumber(renewals.due.notYetDue, loc)}{" "}abonnement(s) sont encore
                    dans leur première période : ils n&apos;ont pas encore décidé, et
                    sont exclus du taux (les compter en échec l&apos;écraserait).
                    Cette moyenne de cycles est DESCRIPTIVE — elle ne sert pas à
                    projeter, justement parce que les abonnements jeunes l&apos;écrasent.
                  </p>
                </>
              )}
            </HubCard>
          </div>
        </>
      ) : null}

      {/* Ce qui ARRIVE — pertes d'accès à venir + clients projetés */}
      <HubCard>
        <HubCardHeader
          title="Ce qui arrive"
          subtitle={`Clients qui perdront l'accès dans les ${HORIZON_DAYS} prochains jours (résiliés dont la période se termine).`}
          info={EXPLAIN.churnAVenir}
        />
        <div className="kl">
          <span className="kr">
            <span
              className={cn(
                "big m",
                result.upcomingExpirations.length > 0 && "text-[var(--jv-warn)]",
              )}
            >
              {formatNumber(result.upcomingExpirations.length, loc)}
            </span>
            <span className="mut text-[15px]">
              perte(s) d&apos;accès à venir · clients payants{" "}
              <strong className="font-semibold text-[var(--jv-tx)]">
                {formatNumber(result.clients, loc)}
              </strong>{" "}
              →{" "}
              <strong className="font-semibold text-[var(--jv-warn)]">
                {formatNumber(result.projectedClients, loc)}
              </strong>
            </span>
          </span>
          <p className="jv-analytics-foot">
            Ces personnes ont <strong>encore l&apos;accès</strong>{" "}jusqu&apos;à la date
            ci-dessous : elles sont <strong>récupérables</strong> tant que leur accès
            est valide.
          </p>
        </div>
        {result.upcomingExpirations.length > 0 ? (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Abonnement</th>
                  <th scope="col">Offre</th>
                  <th scope="col" className="nu">Accès expire</th>
                </tr>
              </thead>
              <tbody>
                {result.upcomingExpirations.map((u) => (
                  <tr key={u.membershipId}>
                    <td className="font-mono text-[12.5px] text-[var(--jv-tx3)]">
                      {u.membershipId}
                    </td>
                    <td className="text-[var(--jv-tx2)]">{planLabel(u.planId)}</td>
                    <td className="nu font-medium text-[var(--jv-warn)]">
                      {frDateTime(u.accessEndsAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="jv-analytics-foot">
            — aucune perte d&apos;accès prévue dans les {HORIZON_DAYS} prochains jours.
          </p>
        )}
      </HubCard>

      <div className="row">
        {/* Délai avant résiliation */}
        <HubCard style={{ flex: "1 1 420px" }}>
          <HubCardHeader
            title="Délai avant résiliation"
            subtitle="Entre le premier paiement et l'annulation. La métrique la plus parlante ici : toutes ces annulations précèdent le premier renouvellement."
            info={EXPLAIN.delaiResiliation}
          />
          <div className="tiles c2">
            <div className="tile">
              <span className="tl">
                <ColLabel label="Médiane" info={EXPLAIN.delaiResiliation} />
              </span>
              <span className="tv">{formatDelay(result.medMsToCancel)}</span>
            </div>
            <div className="tile">
              <span className="tl">
                <ColLabel label="9 sur 10 sous" info={EXPLAIN.delaiResiliation} />
              </span>
              <span className="tv">{formatDelay(result.p90MsToCancel)}</span>
            </div>
          </div>
          {result.resiliations === 0 ? (
            <p className="jv-analytics-foot">— aucune résiliation sur la période.</p>
          ) : null}
        </HubCard>

        {/* Renouvellement */}
        <HubCard style={{ flex: "1 1 420px" }}>
          <HubCardHeader
            title="Renouvellement"
            subtitle="Parmi les abonnements arrivés à échéance, combien ont repayé."
            info={EXPLAIN.tauxRenouvellement}
          />
          <div className="tiles">
            <div className="tile">
              <span className="tl jv-analytics-wrap">Arrivés à échéance</span>
              <span className="tv">{formatNumber(result.reachedTerm, loc)}</span>
            </div>
            <div className="tile">
              <span className="tl jv-analytics-wrap">Renouvelés</span>
              <span className="tv">{formatNumber(result.renewed, loc)}</span>
            </div>
            <div className="tile">
              <span className="tl jv-analytics-wrap">Taux de renouvellement</span>
              <span className="tv">
                {result.sampleSufficient ? pct(result.renewalRate, loc) : "—"}
              </span>
            </div>
          </div>
          {!result.sampleSufficient ? (
            <p className="jv-analytics-foot text-[var(--jv-warn)]">
              Échantillon insuffisant ({formatNumber(result.reachedTerm, loc)} sous{" "}
              {SAMPLE_THRESHOLD}) : taux non interprétable.
            </p>
          ) : null}
        </HubCard>
      </div>

      {/* Motifs de résiliation — POURQUOI, à côté du QUAND ci-dessous */}
      {cancelReasons !== undefined ? (
        <CancelReasonsCard
          data={cancelReasons}
          window={clientWindow}
          dataRange={dataRange}
        />
      ) : null}

      {/* Résiliations en détail — le délai distingue le bug du produit */}
      <HubCard>
        <HubCardHeader
          title="Résiliations en détail"
          subtitle="Une annulation en quelques minutes n'a jamais eu d'accès (bug) ; une annulation après des heures ou des jours en a eu (produit)."
          info={EXPLAIN.churnDetail}
        />
        {result.resiliationDetails.length === 0 ? (
          <p className="jv-analytics-foot">— aucune résiliation sur la période.</p>
        ) : (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Abonnement</th>
                  <th scope="col">Offre</th>
                  <th scope="col" className="nu">Payé</th>
                  <th scope="col" className="nu">Annulé</th>
                  <th scope="col" className="nu">
                    <ColLabel label="Délai" info={EXPLAIN.churnDetail} />
                  </th>
                  <th scope="col" className="nu">Accès expire</th>
                  <th scope="col" className="nu">Indice</th>
                </tr>
              </thead>
              <tbody>
                {result.resiliationDetails.map((d) => (
                  <tr key={d.membershipId}>
                    <td className="font-mono text-[12.5px] text-[var(--jv-tx3)]">
                      {d.membershipId}
                    </td>
                    <td className="text-[var(--jv-tx2)]">{planLabel(d.planId)}</td>
                    <td className="nu text-[var(--jv-tx2)]">{frDateTime(d.firstPaidAt)}</td>
                    <td className="nu text-[var(--jv-tx2)]">{frDateTime(d.canceledAt)}</td>
                    <td
                      className={cn(
                        "nu font-semibold",
                        d.delayMs !== null && d.delayMs < 90 * 60_000 && "neg",
                      )}
                    >
                      {formatDelay(d.delayMs)}
                    </td>
                    <td className="nu text-[var(--jv-tx2)]">{frDateTime(d.accessEndsAt)}</td>
                    <td className="nu">
                      {d.paidDuringOutage ? (
                        <span className="tg r">payé pendant la panne</span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="jv-analytics-foot">
          L&apos;accès applicatif exact par personne n&apos;est pas ingéré ici : le
          délai est le fait, et « payé pendant la panne » (paiement avant la
          réparation du webhook) n&apos;est qu&apos;un indice, pas une preuve.
        </p>
      </HubCard>

      {/* Résiliations par offre */}
      <HubCard>
        <HubCardHeader
          title="Résiliations par offre"
          subtitle="Pour voir si un prix retient mieux qu'un autre."
          info={EXPLAIN.churnParOffre}
        />
        {result.byPlan.length === 0 ? (
          <p className="jv-analytics-foot">— aucun abonnement.</p>
        ) : (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Offre</th>
                  <th scope="col" className="nu">Clients</th>
                  <th scope="col" className="nu">Résiliations</th>
                  <th scope="col" className="nu">Expirations</th>
                </tr>
              </thead>
              <tbody>
                {result.byPlan.map((p) => (
                  <tr key={p.planId}>
                    <td className="font-medium">{planLabel(p.planId)}</td>
                    <td className="nu">{formatNumber(p.clients, loc)}</td>
                    <td className="nu">{formatNumber(p.resiliations, loc)}</td>
                    <td className="nu">{formatNumber(p.expirations, loc)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HubCard>
    </div>
  );
}
