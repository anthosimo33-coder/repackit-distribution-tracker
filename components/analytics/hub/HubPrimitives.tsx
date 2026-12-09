"use client";

import { ANALYSIS_WINDOW_DAYS, WHOP_WEBHOOK_FIX_MS } from "@/convex/churn";
import { useState, type ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ClockIcon,
  InfoIcon,
  TrendingDownIcon,
  TrendingUpIcon,
} from "lucide-react";
import type { Delta } from "@/lib/analytics-hub";
import { MIN_SAMPLE_SIZE, daysUntil } from "@/lib/analytics-hub";
import type { SyncCause, SyncStatus } from "@/convex/posthogSyncStatus";
import { useLocale, useTranslations } from "next-intl";
import { HubTrendChart, type TrendPoint } from "./HubTrendChart";

/**
 * Classes d'un tableau du hub sur téléphone : sous sm, les cellules de TEXTE
 * passent à la ligne (le `whitespace-nowrap` du tableau partagé les faisait
 * déborder de leur carte de 30 à 400 px). Les chiffres, sans espace, ne cassent
 * pas. Une matrice trop large pour ça (Pays) garde son défilement, première
 * colonne figée.
 */
export const HUB_TABLE_MOBILE =
  "max-sm:[&_td]:whitespace-normal max-sm:[&_th]:whitespace-normal";

/**
 * Briques partagées du hub Analytics.
 *
 * Deux règles transverses y sont matérialisées :
 *  - ACCENT = token `primary` du projet (bg-primary / text-primary /
 *    var(--primary) pour le SVG). Aucune couleur d'accent en dur — le shell
 *    admin injecte projects.accentColor dans --primary (cf SidebarLayout).
 *    Les couleurs SÉMANTIQUES (ambre = avertissement, rouge/vert = sens d'une
 *    variation) restent fixes : elles ne sont pas l'accent de marque.
 *  - « — » et jamais 0 quand une valeur est inconnue (event pas encore émis,
 *    effectif nul). Un zéro inventé se lit comme une mesure.
 */

/** Valeur inconnue → tiret cadratin. Ne JAMAIS afficher 0 à la place. */
export function dash(
  value: number | null | undefined,
  format: (n: number) => string = formatNumber,
): string {
  return value === null || value === undefined ? "—" : format(value);
}

/**
 * Les helpers de pourcentage vivent dans lib/percent — testables là-bas. Ils
 * sont réexportés ici parce que tout le hub les importe depuis HubPrimitives.
 */
export { pct, pctFromFraction } from "@/lib/percent";


/** Facteur multiplicatif (× la moyenne) tolérant au null. */
export function factor(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `×${value}`;
}

/** Durée lisible depuis des millisecondes (s / min / h / j). */
export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  // Latence / délais de paiement se lisent en SECONDES (jusqu'à ~10 min).
  if (ms < 600000) return `${Math.round(ms / 1000)} s`;
  const min = ms / 60000;
  if (min < 60) return `${Math.round(min)} min`;
  const h = min / 60;
  if (h < 48) return `${Math.round(h * 10) / 10} h`;
  return `${Math.round((h / 24) * 10) / 10} j`;
}

/**
 * Décompte de réponse à un LITIGE (chargeback). L'échéance `needs_response_by`
 * vient de Whop ; on n'invente JAMAIS un délai si elle manque. Rouge dès qu'il
 * reste ≤ 3 jours (ou dépassé) : répondre passé l'échéance = litige perdu d'office.
 */
export function disputeDeadlineLabel(
  dueAt: number | null,
  now: number,
): { label: string; urgent: boolean } {
  const d = daysUntil(dueAt, now);
  if (d === null) return { label: "délai à vérifier sur Whop", urgent: true };
  if (d < 0) return { label: "échéance dépassée", urgent: true };
  if (d === 0) return { label: "dernier jour pour répondre", urgent: true };
  return { label: `${d} j pour répondre`, urgent: d <= 3 };
}

// ─── « i » explicatifs ───────────────────────────────────────────────────────

/**
 * Icône « i » ouvrant une explication courte AU CLIC. Un dashboard qu'on doit
 * faire interpréter par quelqu'un n'est pas terminé : chaque carte (et chaque
 * colonne au nom insuffisant) en porte une. La copie vit dans ./explanations.
 */
export function InfoDot({
  label,
  children,
  side = "top",
  className,
}: {
  /** Nom de ce qu'on explique — sert l'accessibilité (« Explication : … »). */
  label: string;
  children: ReactNode;
  side?: "top" | "bottom" | "left" | "right";
  className?: string;
}) {
  return (
    <Popover>
      <PopoverTrigger
        aria-label={`Explication : ${label}`}
        className={cn(
          "inline-flex size-4 shrink-0 cursor-help items-center justify-center rounded-full align-middle text-slate-400 outline-none transition-colors hover:text-slate-700 focus-visible:ring-2 focus-visible:ring-slate-300",
          className,
        )}
      >
        <InfoIcon className="size-3.5" strokeWidth={2} />
      </PopoverTrigger>
      <PopoverContent
        side={side}
        // Borné en hauteur : certaines explications font 60 lignes, plus que
        // l'écran d'un téléphone — le popover défile au lieu d'en sortir.
        className="max-h-[min(70dvh,32rem)] w-72 max-w-[calc(100vw-2rem)] overflow-y-auto text-xs leading-relaxed text-slate-600"
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Libellé de colonne avec un « i » optionnel — à placer dans un TableHead. */
export function ColLabel({
  label,
  info,
  className,
}: {
  label: string;
  info?: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      {label}
      {info ? (
        <InfoDot label={label} side="top">
          {info}
        </InfoDot>
      ) : null}
    </span>
  );
}

// ─── Fraîcheur de synchro (en-tête) ──────────────────────────────────────────

/** Au-delà de ce délai depuis la dernière synchro, on le signale visiblement. */
export const STALE_SYNC_MS = 12 * 60 * 60 * 1000;

/** « 9 déc., 09:45 » — le format de l'en-tête, repris par le bandeau d'échec. */
export function formatSyncInstant(ms: number, locale: string): string {
  return new Date(ms).toLocaleString(locale, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * « Dernière synchro : 28 juil., 19:58 » dans l'en-tête. Sans elle, impossible de
 * savoir si on lit des données de cinq minutes ou d'hier. Au-delà de 12 h, un
 * signalement ambre apparaît. Se met à jour d'elle-même après un Actualiser
 * (computedAt du cache est réactif).
 *
 * Quand la synchro a échoué, l'heure du passage raté n'est PAS celle des
 * chiffres : l'en-tête dit alors l'âge des chiffres (échec total) ou que le
 * passage était partiel. Le bandeau sous l'en-tête donne la cause.
 */
export function LastSyncIndicator({
  computedAt,
  now,
  sync,
}: {
  computedAt: number | null;
  now: number;
  sync?: SyncStatus;
}) {
  const t = useTranslations("admin.analytics.sync");
  const locale = useLocale();
  if (computedAt === null) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
        <ClockIcon className="size-3.5" />
        {t("never")}
      </span>
    );
  }
  if (sync?.state === "failed") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700">
        <AlertTriangleIcon className="size-3.5" />
        {sync.oldestOkAt !== null
          ? t("failedSince", { date: formatSyncInstant(sync.oldestOkAt, locale) })
          : t("failed")}
      </span>
    );
  }
  const partial = sync?.state === "partial";
  const stale = now - computedAt > STALE_SYNC_MS;
  const warn = partial || stale;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-xs",
        warn ? "font-medium text-amber-700" : "text-slate-500",
      )}
      title={stale ? t("staleTitle") : undefined}
    >
      {warn ? (
        <AlertTriangleIcon className="size-3.5" />
      ) : (
        <ClockIcon className="size-3.5" />
      )}
      {t("last", { date: formatSyncInstant(computedAt, locale) })}
      {partial ? t("partialSuffix") : stale ? t("staleSuffix") : null}
    </span>
  );
}

/** Les causes qui ont une explication (« Elle a été révoquée… »). */
const WITH_WHY = new Set<SyncCause>(["cle", "quota", "delai", "panne"]);

/**
 * Bandeau d'échec de la synchro PostHog : la cause, ce qui est touché, de quand
 * datent les chiffres et quoi faire (classement : convex/posthogSyncStatus).
 * Rien si la dernière synchro a tout lu.
 */
export function SyncFailureNotice({
  sync,
  apiKeyEnvVar,
}: {
  sync: SyncStatus;
  apiKeyEnvVar: string | null;
}) {
  const t = useTranslations("admin.analytics.sync.notice");
  const locale = useLocale();
  if (sync.state === "ok") return null;
  // Même ton que l'en-tête : rouge quand plus rien ne se lit, ambre sinon.
  const total = sync.state === "failed";
  const seul = sync.failures.length === 1;
  const titre = total ? t("failedTitle") : t("partialTitle");
  return (
    <HubNotice
      className={
        total
          ? "border-red-200 bg-red-50/60 text-red-900"
          : "border-amber-200 bg-amber-50/70 text-amber-900"
      }
    >
      {seul ? null : (
        <p>
          <strong>{titre}.</strong>
        </p>
      )}
      {sync.failures.map((f, i) => {
        const cause = t(`causes.${f.cause}`);
        const count = f.keys.length;
        const date = f.oldestOkAt === null ? null : formatSyncInstant(f.oldestOkAt, locale);
        // Tout a échoué pour une seule cause : « Les 38 agrégats » suffit, la
        // liste des 38 noms internes n'apprend rien.
        const portee =
          total && seul
            ? date === null
              ? t("allScopeUnknown", { count })
              : t("allScope", { count, date })
            : date === null
              ? t("partScopeUnknown", { count, total: sync.total, keys: f.keys.join(", ") })
              : t("partScope", { count, total: sync.total, date, keys: f.keys.join(", ") });
        const quoiFaire =
          f.cause === "cle"
            ? t("fixKey", { envVar: apiKeyEnvVar ?? t("envVarFallback") })
            : f.cause === "autre"
              ? null
              : t("retry");
        return (
          <div key={f.cause} className={cn("space-y-0.5", !seul && i > 0 && "mt-2")}>
            <p>
              <strong>
                {seul ? t("headline", { title: titre, cause }) : `${capitalize(cause)}.`}
              </strong>
              {WITH_WHY.has(f.cause) ? ` ${t(`why.${f.cause as "cle"}`)}` : null}
            </p>
            <p>
              {portee}
              {total && seul ? ` ${t("upToDate")}` : null}
            </p>
            {quoiFaire ? <p>{quoiFaire}</p> : null}
            <p className="opacity-70">{t("response", { detail: f.detail })}</p>
          </div>
        );
      })}
      {total && !seul ? <p className="mt-2">{t("upToDate")}</p> : null}
    </HubNotice>
  );
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ─── États vides ─────────────────────────────────────────────────────────────

/**
 * État vide informatif — « en attente des premiers événements », JAMAIS un zéro
 * trompeur ni un écran cassé, dans un gabarit encadré-pointillé.
 */
export function HubEmptyState({
  icon: Icon,
  title,
  description,
  action,
  compact,
}: {
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  title: string;
  description: string;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-slate-200 bg-slate-50/50 px-6 text-center",
        compact ? "py-8" : "py-14",
      )}
    >
      <Icon
        className={cn("text-slate-300", compact ? "size-8" : "size-12")}
        strokeWidth={1.5}
      />
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
        <p className="mx-auto max-w-md text-sm text-slate-500">{description}</p>
      </div>
      {action}
    </div>
  );
}

/** Encart « carte alimentée par des events pas encore émis ». */
export function AwaitingEvents({
  what,
  compact,
}: {
  what: string;
  compact?: boolean;
}) {
  return (
    <HubEmptyState
      icon={InfoIcon}
      compact={compact}
      title="En attente des premiers événements"
      description={`Cette carte s'alimentera dès que Snytch émettra ${what}. Aucune donnée n'est encore remontée — rien n'est affiché à zéro pour éviter une lecture trompeuse.`}
    />
  );
}

// ─── Garde-fous statistiques ─────────────────────────────────────────────────

/**
 * Effectif d'une comparaison + verdict. Sous MIN_SAMPLE_SIZE la différence peut
 * n'être que du bruit : badge d'avertissement explicite (garde-fou appliqué
 * PARTOUT où une conclusion est suggérée — paywalls, formats, créatrices,
 * prédicteurs, cohortes).
 */
export function SampleBadge({
  n,
  conclusive,
  className,
}: {
  n: number;
  conclusive: boolean;
  className?: string;
}) {
  if (conclusive) {
    return (
      <span className={cn("text-xs tabular-nums text-slate-400", className)}>
        n = {formatNumber(n)}
      </span>
    );
  }
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1 border-amber-200 bg-amber-50 text-amber-700",
        className,
      )}
      title={`Effectif insuffisant (n < ${MIN_SAMPLE_SIZE}) : la différence observée n'est pas distinguable du bruit.`}
    >
      <AlertTriangleIcon className="size-3" />
      n = {formatNumber(n)} · non concluant
    </Badge>
  );
}

/** Rappel transverse : une corrélation observée n'établit pas une causalité. */
export function CorrelationNote({ className }: { className?: string }) {
  return (
    <p className={cn("text-xs leading-relaxed text-slate-400", className)}>
      Corrélation ≠ causalité : ces écarts décrivent des populations qui
      diffèrent déjà par ailleurs. Un segment sous {MIN_SAMPLE_SIZE} observations
      est signalé comme non concluant.
    </p>
  );
}

/**
 * « Réessayer » du bandeau d'échec du recalcul sur la période. C'est la SEULE
 * relance d'une même période (cf useWindowedAnalytics) : relancer seul après un
 * échec, c'est la boucle du 25/11/2026, qui saturait PostHog.
 */
export function RecalculRetryButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="font-medium underline underline-offset-2 hover:no-underline"
    >
      Réessayer
    </button>
  );
}

/** Bandeau d'avertissement (limite d'attribution, donnée partielle…). */
export function HubNotice({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs leading-relaxed text-amber-900",
        className,
      )}
    >
      <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
      <div>{children}</div>
    </div>
  );
}

// ─── La PILE d'avertissements ───────────────────────────────────────────────

/** Gravité d'un avertissement : rouge s'il change la lecture, ambre sinon. */
export type HubNoticeTon = "alerte" | "info";

/**
 * UN avertissement, sous une forme que la pile peut replier.
 *
 * `court` n'est pas un doublon de `titre` : c'est ce qui doit tenir dans la
 * ligne repliée. « Panne d'ingestion » d'un côté, la phrase datée complète de
 * l'autre.
 */
export interface HubNoticeItem {
  id: string;
  ton: HubNoticeTon;
  /** Deux ou trois mots, pour la ligne repliée. */
  court: string;
  /** La phrase d'ouverture, en gras, quand l'avertissement est déplié. */
  titre: ReactNode;
  corps: ReactNode;
}

const TON_CLASSES: Record<HubNoticeTon, string> = {
  alerte: "border-red-200 bg-red-50/70 text-red-900",
  info: "",
};

/**
 * LA PILE — parce que cinq bandeaux empilés ne sont plus des avertissements.
 *
 * L'écran d'ensemble en accumulait cinq : une panne, un changement de périmètre,
 * un litige, un contrôle en écart, une note de devise. Chacun est justifié —
 * ensemble ils forment un mur de texte rouge devant le premier chiffre, et un
 * mur ne se lit pas, il se contourne. Le défaut n'est pas leur contenu, c'est
 * leur nombre : la place qu'ils prennent est inverse de l'attention qu'ils
 * reçoivent.
 *
 * ⚠️ CE QUI N'EST PAS REPLIÉ : le FAIT qu'un avertissement s'applique. La ligne
 * fermée nomme chacun d'eux (« Panne d'ingestion », « Litige bancaire »…) et
 * garde la couleur du plus grave. Ce qui se replie est l'EXPLICATION, longue par
 * nature. Personne ne peut lire ces courbes sans savoir qu'une panne les
 * traverse ; il peut seulement choisir quand en lire le détail.
 *
 * Un seul avertissement se rend TEL QUEL : replier une ligne unique ajouterait
 * un clic sans rien économiser.
 */
export function HubNoticeStack({
  items,
  className,
}: {
  items: readonly (HubNoticeItem | null | false | undefined)[];
  className?: string;
}) {
  const [ouvert, setOuvert] = useState(false);
  const liste = items.filter((i): i is HubNoticeItem => Boolean(i));
  if (liste.length === 0) return null;

  const rendu = (i: HubNoticeItem) => (
    <HubNotice key={i.id} className={TON_CLASSES[i.ton]}>
      <strong>{i.titre}</strong> {i.corps}
    </HubNotice>
  );

  if (liste.length === 1) return <div className={className}>{rendu(liste[0])}</div>;

  const alerte = liste.some((i) => i.ton === "alerte");
  return (
    <div className={cn("space-y-2", className)}>
      <button
        type="button"
        onClick={() => setOuvert((o) => !o)}
        aria-expanded={ouvert}
        className={cn(
          "flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors",
          alerte
            ? "border-red-200 bg-red-50/70 text-red-900 hover:bg-red-50"
            : "border-amber-200 bg-amber-50/60 text-amber-900 hover:bg-amber-50",
        )}
      >
        <AlertTriangleIcon className="size-3.5 shrink-0" />
        <span className="font-semibold">
          {liste.length} remarques avant de lire ces chiffres
        </span>
        <span className="min-w-0 flex-1 truncate opacity-80">
          {liste.map((i) => i.court).join(" · ")}
        </span>
        <span className="shrink-0 font-medium underline-offset-2 hover:underline">
          {ouvert ? "Masquer" : "Lire"}
        </span>
        <ChevronDownIcon
          className={cn(
            "size-3.5 shrink-0 transition-transform",
            ouvert && "rotate-180",
          )}
        />
      </button>
      {ouvert && <div className="space-y-2">{liste.map(rendu)}</div>}
    </div>
  );
}

// ─── Marqueurs de rupture (séries non comparables au-delà d'une date) ────────

// Réparation du webhook Whop (28/07/2026 au soir) et fenêtre d'analyse (90 j) :
// définies dans convex/churn.ts, partagées avec l'outil MCP `retention`.
export { ANALYSIS_WINDOW_DAYS, WHOP_WEBHOOK_FIX_MS } from "@/convex/churn";

/** La fenêtre d'analyse (90 j finissant à `nowMs`) englobe-t-elle la réparation ? */
export function spansWebhookFix(nowMs: number): boolean {
  const start = nowMs - ANALYSIS_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return start <= WHOP_WEBHOOK_FIX_MS && WHOP_WEBHOOK_FIX_MS <= nowMs;
}

/**
 * Avertissement de rupture : avant la réparation du webhook (28/07 au soir),
 * AUCUN paiement n'accordait l'accès automatiquement — les clients devaient faire
 * « Restore purchases ». Les délais et taux de complétion qui TRAVERSENT cette
 * date ne mesurent pas un tunnel de paiement mais le temps pour trouver un bouton
 * de secours : non comparables. N'affiche rien si la fenêtre ne traverse pas la date.
 */
export function webhookFixItem(now: number): HubNoticeItem | null {
  if (!spansWebhookFix(now)) return null;
  return {
    id: "webhook-fix",
    ton: "alerte",
    court: "Webhook réparé le 28/07",
    titre: "Webhook de confirmation réparé le 28/07 au soir.",
    corps: (
      <>
        Avant cette date, aucun paiement n&apos;accordait l&apos;accès
        automatiquement — les clients devaient faire « Restore purchases ». Les
        délais et taux de complétion qui traversent cette date ne mesurent pas un
        tunnel de paiement : ils ne sont comparables à rien.
      </>
    ),
  };
}

/**
 * PANNE D'INGESTION POSTHOG — 07/09/2026 19:00 UTC → 08/09 09:53 UTC.
 *
 * PostHog a coupé l'ingestion du compte pour dépassement de quota. Ce n'est PAS
 * un event qui est tombé : c'est tout le flux, y compris les pages vues émises
 * depuis le navigateur, qui ne passent par aucun code à nous. Les
 * enregistrements de session, coupés depuis le 31/08 avec
 * `quotaLimited: ["recordings"]`, sont repartis neuf minutes après la reprise —
 * deux flux, même compte, même instant.
 *
 * ⚠️ LA FENÊTRE N'EST PAS D'UN SEUL TENANT, et ces bornes-ci sont celles des
 * séries À LA MINUTE, pas des seaux horaires par lesquels on avait commencé :
 *
 *   07/09 19:00 → 08/09 00:00   coupé
 *   08/09 00:00 → 01:30         ÎLOT DE TRAFIC NORMAL (~1 500 events)
 *   08/09 01:31 → 09:44         coupé
 *   08/09 09:45 → 09:46         deux minutes, puis six minutes de vide
 *   08/09 09:53                 reprise définitive
 *
 * La reprise n'est pas un hasard : la période de facturation PostHog redémarre
 * le 08/09 à 09:45:09 UTC, la minute exacte des premiers events revenus.
 *
 * CE QUE ÇA FAIT AUX CHIFFRES. Tout ce qui vient de PostHog est CREUX sur ces
 * heures : visiteurs, inscriptions, parcours, paywalls, cohortes. Whop, lui,
 * n'a rien perdu — d'où l'écart signalé par le contrôle croisé. Sur
 * `subscription_completed`, le dernier event avant la coupure date du 07/09
 * 17:55:59 et le premier après du 08/09 09:54:29 : les 20 paiements encaissés
 * entre les deux (12 nouveaux abonnements, 8 renouvellements) n'ont laissé
 * AUCUN event. Le revenu et les clients payants restent justes.
 *
 * ⚠️ CES EVENTS SONT PERDUS, PAS EN RETARD. L'envoi serveur est un appel unique
 * vers l'endpoint de capture, sans file ni réessai, et l'erreur est avalée pour
 * qu'un incident analytics ne fasse jamais échouer un paiement. Reprendre ces
 * achats se fait depuis Whop, jamais depuis PostHog.
 *
 * Une ingestion refusée pour quota répond exactement comme une ingestion
 * réussie : rien ne le signalait côté client. Deux sondes le disent désormais —
 * `quotaLimited` toutes les 15 minutes, et la consommation contre le plafond
 * produit par produit (alerte à 80 %).
 */
export const POSTHOG_OUTAGE_START_MS = Date.UTC(2026, 8, 7, 19, 0, 0);
export const POSTHOG_OUTAGE_END_MS = Date.UTC(2026, 8, 8, 9, 53, 0);

/**
 * ÉLARGISSEMENT DU PÉRIMÈTRE DE `paywall_shown` — 09/09/2026.
 *
 * Deux changements le même jour : `paywall_shown` porte enfin `paywall_id` (il
 * n'avait que `paywall_type`, une taxonomie où l'onboarding et la fin de scan
 * tombaient sur la même valeur), et l'écran de déblocage `/unlock` — ses deux
 * surfaces `see_who` et `event_locked` — l'émet désormais alors qu'il ne
 * produisait que `paywall_viewed`.
 *
 * ⚠️ LE VOLUME FAIT DONC UNE MARCHE, et ce n'est PAS une hausse d'exposition :
 * c'est le périmètre qui s'élargit. Deux courbes de part et d'autre de cette
 * date ne se comparent qu'à `paywall_id` fixé.
 */
export const PAYWALL_SCOPE_CHANGE_MS = Date.UTC(2026, 8, 9, 0, 0, 0);

/** La fenêtre d'analyse (90 j finissant à `nowMs`) englobe-t-elle cet instant ? */
export function spansMoment(nowMs: number, momentMs: number): boolean {
  const start = nowMs - ANALYSIS_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  return start <= momentMs && momentMs <= nowMs;
}

/**
 * Avertissement de panne d'ingestion. N'affiche rien si la fenêtre ne traverse
 * pas la panne — même contrat que `WebhookFixNotice`.
 */
export function posthogOutageItem(now: number): HubNoticeItem | null {
  if (!spansMoment(now, POSTHOG_OUTAGE_START_MS)) return null;
  return {
    id: "posthog-outage",
    ton: "alerte",
    court: "Panne d'ingestion 07-08/09",
    titre:
      "Ingestion PostHog coupée du 07/09 21:00 au 08/09 11:53 (heure de Paris).",
    corps: (
      <>
        Dépassement de quota côté PostHog : tout le flux est tombé, y compris les
        pages vues du navigateur. Visiteurs, inscriptions, parcours et paywalls
        sont CREUX sur ces heures — <strong>20 paiements</strong>{" "}
        encaissés n&apos;y ont laissé aucun event, et ils sont perdus, pas en
        retard. Une exception : entre 02:00 et 03:30, le trafic est passé
        normalement. Le revenu et les clients payants, eux, viennent de Whop :
        ils sont justes.
      </>
    ),
  };
}

export function paywallScopeItem(now: number): HubNoticeItem | null {
  if (!spansMoment(now, PAYWALL_SCOPE_CHANGE_MS)) return null;
  return {
    id: "paywall-scope",
    ton: "info",
    court: "Périmètre paywall élargi le 09/09",
    titre: "Périmètre de « paywall vu » élargi le 09/09.",
    corps: (
      <>
        <code>paywall_shown</code> porte désormais <code>paywall_id</code>, et
        l&apos;écran de déblocage (<code>see_who</code>, <code>event_locked</code>)
        l&apos;émet enfin. Le volume fait une marche à cette date : ce n&apos;est
        pas une hausse d&apos;exposition, c&apos;est le périmètre qui
        s&apos;élargit. Deux courbes de part et d&apos;autre ne se comparent
        qu&apos;à <code>paywall_id</code> fixé.
      </>
    ),
  };
}

// ─── Sparkline + KPI ─────────────────────────────────────────────────────────

/**
 * Sparkline SVG inline (pas de recharts : un ResponsiveContainer dans une carte
 * étroite se rend en 0×0 dans certains contextes, et une polyline suffit).
 * Tracée à l'accent du projet via var(--primary).
 */
export function Sparkline({
  values,
  className,
}: {
  values: number[];
  className?: string;
}) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * 100;
      const y = 24 - ((v - min) / span) * 22 - 1;
      return `${Math.round(x * 100) / 100},${Math.round(y * 100) / 100}`;
    })
    .join(" ");
  return (
    <svg
      viewBox="0 0 100 24"
      preserveAspectRatio="none"
      aria-hidden="true"
      className={cn("h-6 w-full", className)}
    >
      <polyline
        points={points}
        fill="none"
        stroke="var(--primary)"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Variation vs période précédente.
 *
 * `null` = AUCUNE comparaison possible (pas de période précédente entièrement
 * couverte) → on n'affiche RIEN. Avant, `null` rendait « stable », affiché sur
 * neuf tuiles qui ne comparaient rien : le badge décorait au lieu d'informer.
 * « stable » est désormais réservé à une vraie variation nulle.
 *
 * `invert` : pour une grandeur dont la HAUSSE est une mauvaise nouvelle (un
 * coût). La flèche garde le sens de la variation, seule la couleur s'inverse —
 * peindre une hausse de coût en vert serait un contresens.
 */
export function DeltaBadge({
  delta,
  invert = false,
}: {
  delta: Delta | null;
  invert?: boolean;
}) {
  if (delta === null) return null;
  if (delta.direction === "flat") {
    return <span className="text-xs text-slate-400">stable</span>;
  }
  const up = delta.direction === "up";
  const Icon = up ? TrendingUpIcon : TrendingDownIcon;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-xs font-medium tabular-nums",
        (invert ? !up : up) ? "text-emerald-600" : "text-red-600",
      )}
    >
      <Icon className="size-3" />
      {delta.pct === null ? formatNumber(delta.abs) : `${formatNumber(delta.pct)} %`}
    </span>
  );
}

/**
 * Tuile KPI : valeur, évolution, « i » optionnel, et courbe LISIBLE (survol =
 * date + valeur, dates en abscisse). `points` porte l'horodatage — sans lui, pas
 * de survol daté. Rétro-compat : `series` (valeurs seules) reste accepté mais
 * sans dates au survol.
 */
export function KpiTile({
  label,
  value,
  delta,
  points,
  series,
  hint,
  info,
  formatValue,
}: {
  label: string;
  value: string;
  delta: Delta | null;
  points?: TrendPoint[];
  series?: number[];
  hint?: string;
  info?: ReactNode;
  formatValue?: (n: number) => string;
}) {
  const chartPoints: TrendPoint[] =
    points ?? (series ?? []).map((v, i) => ({ ts: i, value: v }));
  return (
    <Card>
      <CardContent className="flex h-full flex-col gap-2 p-4">
        <div className="flex items-baseline justify-between gap-2">
          <span className="flex items-center gap-1 text-xs font-medium text-slate-500">
            {label}
            {info ? <InfoDot label={label}>{info}</InfoDot> : null}
          </span>
          <DeltaBadge delta={delta} />
        </div>
        <div className="text-2xl font-bold tabular-nums text-slate-900">
          {value}
        </div>
        {chartPoints.length >= 2 && points ? (
          <HubTrendChart
            points={chartPoints}
            height={64}
            maxTicks={2}
            formatValue={formatValue}
            ariaLabel={`Évolution : ${label}`}
            className="mt-auto"
          />
        ) : chartPoints.length >= 2 ? (
          <Sparkline values={chartPoints.map((p) => p.value)} className="mt-auto" />
        ) : null}
        {hint ? <p className="text-xs text-slate-400">{hint}</p> : null}
      </CardContent>
    </Card>
  );
}

/** En-tête de carte du hub (titre + « i » + sous-titre + action optionnelle). */
export function HubCardHeader({
  title,
  subtitle,
  action,
  info,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  /** Explication ouverte au clic sur un « i » collé au titre. */
  info?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="space-y-0.5">
        <h3 className="flex items-center gap-1.5 text-base font-semibold text-slate-900">
          {title}
          {info ? <InfoDot label={title}>{info}</InfoDot> : null}
        </h3>
        {subtitle ? <p className="text-xs text-slate-500">{subtitle}</p> : null}
      </div>
      {action}
    </div>
  );
}
