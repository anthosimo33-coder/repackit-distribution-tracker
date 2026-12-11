"use client";

import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import {
  ACTIVATION_SEGMENT_LABELS,
  aggregateActivation,
  APP_TIMEOUT_MS,
  buildFunnel,
  checkoutByDevice,
  checkoutLoss,
  deviceCoveragePct,
  PARCOURS_FUNNEL_LABELS as FUNNEL_LABELS,
  PARCOURS_REACH_LABELS as REACH_LABELS,
  payDelay,
  whopWithoutAppAccess,
} from "@/lib/analytics-hub";
import { FunnelChart } from "./HubCharts";
import {
  HubCard,
  HubCardHeader,
  HubNotice,
  RecalculRetryButton,
  InfoDot,
  ColLabel,
  HubNoticeStack,
  webhookFixItem,
  posthogOutageItem,
  dash,
  pct,
  formatDuration,
  pctFromFraction,
} from "./HubPrimitives";
import { EXPLAIN } from "./explanations";
import { isoCountryLabel } from "@/lib/country-name";
import { formatMoney } from "@/lib/format-rate";
import { MixedCurrencyNotice } from "@/components/MixedCurrencyNotice";
import {
  buildSegmentRows,
  clientCoverage,
  UNKNOWN_SEGMENT,
  type SegmentPayload,
  type SplitRow,
} from "@/lib/segment-funnel";
import type { WindowedAnalyticsState } from "./useWindowedAnalytics";
import type { ProductAnalyticsData, ReliabilityData,
  BillingCountriesData,
} from "./types";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Onglet PARCOURS (B1) — le tunnel de CONVERSION corrigé (chemin de monétisation)
 * avec ses taux, l'atteinte brute par étape à côté, et la perte au checkout.
 *
 * Deux notions de « clients » cohabitent et sont désormais EXPLIQUÉES à l'écran :
 * le tunnel (20, séquentiel strict) et l'atteinte brute (25, ordre libre). L'écart
 * vient du double comptage de subscription_completed (navigateur + serveur). La
 * mention est posée à l'endroit exact de l'écart, pas seulement en Fiabilité.
 */
export function ParcoursTab({
  analytics,
  reliability,
  billing,
  windowed,
  now,
}: {
  analytics: ProductAnalyticsData;
  reliability: ReliabilityData | undefined;
  billing: BillingCountriesData | undefined;
  /**
   * Agrégats RECALCULÉS sur la période choisie. `data` absent = on sert le cache
   * du cron (90 jours), soit parce que la période couvre tout, soit parce que le
   * recalcul n'est pas revenu.
   */
  windowed: WindowedAnalyticsState;
  now: number;
}) {
  const loc = useIntlLocale();
  const [recentOnly, setRecentOnly] = useState(false);

  // Les quatre agrégats que la période peut changer. Les autres (pays facturés,
  // fiabilité) viennent d'ailleurs et restent sur toute la profondeur.
  //
  // Pendant un recalcul on garde DÉLIBÉRÉMENT les chiffres précédents, grisés :
  // vider l'écran à chaque changement de dates ferait clignoter la page une
  // seconde sur deux, et un écran vide se lit comme « aucune donnée ».
  const a = useMemo(
    () =>
      windowed.data
        ? {
            ...analytics,
            funnels: windowed.data.funnels,
            activation: windowed.data.activation,
            checkoutReliability: windowed.data.checkoutReliability,
            serverSideSplit: windowed.data.serverSideSplit,
          }
        : analytics,
    [analytics, windowed.data],
  );

  const seqSteps = useMemo(
    () => a.funnels.sequential.segments[0]?.steps ?? [],
    [a.funnels.sequential.segments],
  );
  const reachSteps = useMemo(
    () => a.funnels.global.segments[0]?.steps ?? [],
    [a.funnels.global.segments],
  );

  const funnel = useMemo(
    () =>
      buildFunnel(
        seqSteps.map((s) => ({
          key: s.key,
          label: FUNNEL_LABELS[s.key] ?? s.key,
          count: s.count,
        })),
      ),
    [seqSteps],
  );
  const reachByKey = useMemo(
    () => new Map(reachSteps.map((s) => [s.key, s.count])),
    [reachSteps],
  );
  const seqByKey = useMemo(
    () => new Map(seqSteps.map((s) => [s.key, s.count])),
    [seqSteps],
  );

  // Les déductions des cartes : le MÊME module que l'outil MCP `parcours`.
  const devices = useMemo(
    () => checkoutByDevice(a.checkoutReliability.rows),
    [a.checkoutReliability.rows],
  );
  const coverage = useMemo(
    () => deviceCoveragePct(a.checkoutReliability.rows),
    [a.checkoutReliability.rows],
  );
  const loss = useMemo(
    () => checkoutLoss(a.checkoutReliability.rows),
    [a.checkoutReliability.rows],
  );
  const delay = useMemo(
    () => payDelay(a.checkoutReliability.rows),
    [a.checkoutReliability.rows],
  );
  const whopGap = useMemo(
    () => whopWithoutAppAccess(reliability?.coherence),
    [reliability],
  );
  // Activation : agrégée par segment, « tous » ou « depuis le 28/07 » (recent=1).
  const activation = useMemo(
    () => ({
      all: aggregateActivation(a.activation.rows, false),
      recent: aggregateActivation(a.activation.rows, true),
    }),
    [a.activation.rows],
  );
  const activationRows = recentOnly ? activation.recent : activation.all;
  const hasRecent = activation.recent.length > 0;

  return (
    <div className="flex flex-col gap-4">
      {windowed.error !== null ? (
        <HubNotice tone="r">
          <strong>Recalcul sur la période impossible.</strong> {windowed.error}{" "}
          Les chiffres ci-dessous portent donc sur toute la profondeur, pas sur la
          période choisie. <RecalculRetryButton onClick={windowed.retry} />
        </HubNotice>
      ) : null}
      {/* Chiffres servis depuis le cache serveur APRÈS un refus de PostHog
          (429) : ils sont vrais, mais datés. Le dire — un chiffre périmé qu'on
          croit frais est pire qu'une erreur franche. */}
      {windowed.data?.stale === true && windowed.data.cachedAt !== null ? (
        <HubNotice tone="w">
          <strong>PostHog a refusé le recalcul</strong>{" "}(trop de requêtes). Les
          chiffres de cette période sont ceux calculés le{" "}
          {new Date(windowed.data.cachedAt).toLocaleString("fr-FR", {
            day: "2-digit",
            month: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
          })}
          .
        </HubNotice>
      ) : null}
      {/* Les chiffres du recalcul sont GRISÉS pendant qu'il tourne, jamais
          effacés : un écran vide se lit comme « aucune donnée », et la volée
          coûte une seconde en usage courant, dix à froid. */}
      <div
        className={cn(
          "flex flex-col gap-4",
          windowed.loading && "opacity-50 transition-opacity",
        )}
        aria-busy={windowed.loading}
      >
      <HubNoticeStack items={[webhookFixItem(now), posthogOutageItem(now)]} />
      <HubNotice tone="i">
        <strong>Tunnel corrigé le 29/07.</strong>{" "}L&apos;ordre des étapes était faux
        (les cibles et la 1re alerte étaient placées avant l&apos;offre) : les taux
        séquentiels d&apos;avant cette date ne sont pas comparables à ceux
        d&apos;après. L&apos;activation a désormais sa propre carte, hors du tunnel
        de paiement.
      </HubNotice>

      <div className="row">
        {/* Tunnel séquentiel (taux) */}
        <HubCard style={{ flex: "2 1 600px" }}>
          <HubCardHeader
            title="Tunnel de conversion"
            subtitle="Chemin de paiement, sous-ensemble strict : chaque taux porte sur l'étape juste au-dessus. Monotone par construction."
            info={EXPLAIN.tunnelVsAtteinte}
          />
          {funnel.length > 0 ? (
            <FunnelChart steps={funnel} labels={FUNNEL_LABELS} />
          ) : (
            <p className="jv-analytics-foot">— en attente de la synchro PostHog.</p>
          )}
        </HubCard>

        {/* Atteinte brute à côté */}
        <HubCard style={{ flex: "1 1 360px" }}>
          <HubCardHeader
            title="Atteinte brute (comptage large)"
            subtitle="Personnes distinctes par étape, quel que soit l'ordre. Peut dépasser le tunnel (visiteurs anonymes, étapes non mesurées)."
            info={EXPLAIN.tunnelVsAtteinte}
          />
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Étape</th>
                  <th scope="col" className="nu">
                    <ColLabel
                      label="Atteint, tous chemins"
                      info={EXPLAIN.tunnelVsAtteinte}
                    />
                  </th>
                </tr>
              </thead>
              <tbody>
                {seqSteps.map((s) => {
                  const reach = reachByKey.get(s.key) ?? null;
                  const seq = seqByKey.get(s.key) ?? null;
                  // À l'endroit EXACT de l'écart brut/tunnel : mention + « i » dédié.
                  const gap =
                    s.key === "subscription_completed" &&
                    reach !== null &&
                    seq !== null &&
                    reach !== seq;
                  return (
                    <tr key={s.key}>
                      <td className="jv-analytics-wrap">{REACH_LABELS[s.key] ?? s.key}</td>
                      <td className="nu font-semibold">
                        <span className="inline-flex items-center justify-end gap-1.5">
                          {dash(reach, loc)}
                          {gap ? (
                            <>
                              <span className="dim2 font-normal">
                                (vs {formatNumber(seq, loc)} au tunnel)
                              </span>
                              <InfoDot label="Écart avec le tunnel" side="left">
                                {EXPLAIN.ecartPaye}
                              </InfoDot>
                            </>
                          ) : null}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="jv-analytics-foot">
            L&apos;écart avec le tunnel = les personnes qui atteignent une étape
            sans que les précédentes soient mesurées dans la période (souvent
            anonymes, ou inscrites avant son début).
          </p>
        </HubCard>
      </div>

      <div className="row">
        {/* Où se perdent les checkouts */}
        <HubCard style={{ flex: "1 1 420px" }}>
          <HubCardHeader
            title="Où se perdent les checkouts"
            subtitle="Ventilation des personnes qui ouvrent le checkout sans payer. Chaque personne dans une seule ligne."
            info={EXPLAIN.ouSePerdentCheckouts}
          />
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Motif</th>
                  <th scope="col" className="nu">Personnes</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Détournés vers le gratuit</td>
                  <td className="nu">{formatNumber(loss.divertedFree, loc)}</td>
                </tr>
                <tr>
                  <td>Échec de paiement resté sans suite</td>
                  <td className="nu">{formatNumber(loss.failedPayment, loc)}</td>
                </tr>
                <tr>
                  <td>Disparition sans aucune tentative</td>
                  <td className="nu">{formatNumber(loss.disappeared, loc)}</td>
                </tr>
              </tbody>
              <tfoot>
                <tr>
                  <td>Total (n&apos;ont pas payé)</td>
                  <td className="nu">{formatNumber(loss.total, loc)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="jv-analytics-foot">
            Le détail des échecs (timeout de confirmation contre refus de carte
            réel) n&apos;est pas mesurable : la propriété <code>cause</code>{" "}
            n&apos;est pas émise sur <code>payment_failed</code>. Motif non
            ventilé plutôt qu&apos;inventé.
          </p>
        </HubCard>

        {/* Par appareil + couverture */}
        <HubCard style={{ flex: "1 1 420px" }}>
          <HubCardHeader
            title="Par appareil"
            subtitle="Le webview convertit-il moins que le navigateur natif ?"
            info={EXPLAIN.parAppareil}
          />
          {coverage !== null && coverage < 100 ? (
            <HubNotice tone="w">
              Cette comparaison porte sur <strong>{pct(coverage, loc)}</strong>{" "}
              des checkouts : <code>is_webview</code>{" "}est absent sur le reste, rangé
              en « inconnu » (jamais « natif » par défaut).
            </HubNotice>
          ) : null}
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Contexte</th>
                  <th scope="col" className="nu">Checkouts</th>
                  <th scope="col" className="nu">Payés</th>
                  <th scope="col" className="nu">Taux</th>
                </tr>
              </thead>
              <tbody>
                {devices.map((d) => (
                  <tr key={d.key}>
                    <td>{d.label}</td>
                    <td className="nu">{formatNumber(d.n, loc)}</td>
                    <td className="nu">{formatNumber(d.converted, loc)}</td>
                    <td className="nu font-semibold">{pct(d.rate, loc)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </HubCard>
      </div>

      <div className="row">
        {/* Délai jusqu'au paiement */}
        <HubCard style={{ flex: "1 1 420px" }}>
          <HubCardHeader
            title="Délai jusqu'au paiement"
            subtitle="Chez ceux qui aboutissent, comparé à l'ancien seuil de timeout de l'app."
            info={EXPLAIN.delaiPaiement}
          />
          <div className="tiles">
            <div className="tile">
              <span className="tl">
                <ColLabel label="Médiane" info={EXPLAIN.medianeP90} />
              </span>
              <span className="tv">{formatDuration(delay.medMs)}</span>
            </div>
            <div className="tile">
              <span className="tl">
                <ColLabel label="9 sur 10 sous" info={EXPLAIN.medianeP90} />
              </span>
              <span className="tv">{formatDuration(delay.p90Ms)}</span>
            </div>
            <div className="tile">
              <span className="tl jv-analytics-wrap">Ancien seuil de timeout</span>
              <span className="tv neg">{formatDuration(APP_TIMEOUT_MS)}</span>
            </div>
          </div>
          <p className="jv-analytics-foot">
            Un seuil réglé sous la médiane de succès annonce un échec à la majorité
            des paiements encore en cours.
          </p>
        </HubCard>

        {/* Whop sans accès app — contrôle permanent */}
        <HubCard style={{ flex: "1 1 420px" }}>
          <HubCardHeader
            title="Paiements Whop sans accès applicatif"
            subtitle="Contrôle permanent : tout paiement encaissé doit avoir sa contrepartie dans l'app."
            info={EXPLAIN.whopSansAcces}
          />
          {whopGap === null ? (
            <p className="jv-analytics-foot">— en attente de PostHog et/ou Whop.</p>
          ) : (
            <>
              <div className="kl">
                <span className={cn("big m", whopGap.gap > 0 ? "neg" : "pos")}>
                  {formatNumber(Math.max(0, whopGap.gap), loc)}
                </span>
                <span className="mut text-[14px]">
                  client(s) Whop ({formatNumber(whopGap.whop, loc)} personnes) sans
                  abonnement applicatif ({formatNumber(whopGap.app, loc)} personnes)
                </span>
              </div>
              <p className="jv-analytics-foot">
                Un écart positif veut dire un paiement encaissé sans abonnement
                applicatif correspondant sur la fenêtre. Ce n&apos;est pas forcément
                la faute du webhook : les 12 derniers accès se sont ouverts en 3 à 4
                secondes. Un petit écart vient plutôt d&apos;un décalage de synchro
                ou d&apos;un paiement tout récent. C&apos;est un contrôle de
                cohérence à garder, pas une alarme.
              </p>
            </>
          )}
        </HubCard>
      </div>

      {/* ── D'où vient le trafic ──────────────────────────────────────────
          Le MÊME entonnoir, coupé par géographie puis par langue. Le pays vient
          d'une propriété d'EVENT (GeoIP, posée à l'ingestion) ; la langue d'une
          propriété de PERSONNE, posée par l'app à l'inscription — d'où sa part
          d'« inconnu » massive, affichée en tête de chaque tableau plutôt que
          noyée dans les lignes. Hauteurs libres : le tableau des pays est
          bien plus long que celui des langues. */}
      <div className="row items-start">
        <SegmentFunnelCard
          title="Trafic par pays de connexion"
          subtitle="Le tunnel, coupé par le pays d'où le VISITEUR SE CONNECTE — lu sur l'event PostHog, donc sur l'adresse IP."
          payload={a.funnels.country}
          colonne="Pays"
          split={a.serverSideSplit.rows}
          libelle={isoCountryLabel}
          sansVentes
          note="Une personne qui visite depuis un pays et achète depuis un autre compte dans les deux : les lignes ne s'additionnent pas en un total."
        />
        <SegmentFunnelCard
          title="Trafic par langue"
          subtitle="Même tunnel, coupé par langue d'interface. Collectée depuis toujours, affichée seulement maintenant."
          payload={a.funnels.language}
          colonne="Langue"
          note="La langue est une propriété de PERSONNE, posée à l'inscription : les visiteurs qui n'ont pas fini de s'inscrire restent en « inconnu »."
        />
      </div>

      {/* ── Ventes par pays de FACTURATION ────────────────────────────────
          Tableau SÉPARÉ, et non des colonnes de plus au-dessus. Le pays de
          facturation vient de Whop (adresse collectée pour la TVA), celui du
          trafic vient de l'IP : deux notions, et surtout DEUX POPULATIONS —
          payeurs contre visiteurs. Côte à côte, on finirait par diviser des
          clients par des visiteurs, un taux qui n'aurait aucun sens. */}
      <BillingCountriesCard billing={billing} />

      {/* Activation — hors tunnel de paiement, séparée par type d'inscrit */}
      <HubCard>
        <HubCardHeader
          title="Activation (hors tunnel de paiement)"
          subtitle="Recherche, cible, alerte ne sont PAS sur le chemin de paiement. Un gratuit et un payant ne s'activent pas pareil."
          info={EXPLAIN.activation}
          action={
            <div className="seg jv-analytics-seg" role="group">
              {[
                { key: false, label: "Tous les inscrits" },
                { key: true, label: "Depuis le 28/07" },
              ].map((opt) => (
                <button
                  key={String(opt.key)}
                  type="button"
                  onClick={() => setRecentOnly(opt.key)}
                  disabled={opt.key && !hasRecent}
                  aria-pressed={recentOnly === opt.key}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          }
        />
        <HubNotice tone="w">
          Chiffres d&apos;activation à lire avec prudence. La recherche de compte
          n&apos;existe que depuis le 28/07 (vers 1 h) et le plan gratuit depuis le
          27/07 (vers 16 h) : la plupart des « inscrits sans accès » se sont
          inscrits AVANT, donc leurs 2 recherches sur des centaines de personnes ne
          reflètent pas leur comportement réel. La vue « depuis le 28/07 » ne garde
          que la période où les trois groupes sont comparables.
        </HubNotice>
        <div className="tw">
          <table className="tb">
            <thead>
              <tr>
                <th scope="col">Type</th>
                <th scope="col" className="nu">Personnes</th>
                <th scope="col" className="nu">A cherché</th>
                <th scope="col" className="nu">A ajouté une cible</th>
                <th scope="col" className="nu">1re alerte reçue</th>
              </tr>
            </thead>
            <tbody>
              {activationRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="jv-analytics-mute">
                    {recentOnly
                      ? "— aucun inscrit depuis le 28/07 sur la fenêtre."
                      : "— en attente de la synchro PostHog."}
                  </td>
                </tr>
              ) : (
                activationRows.map((r) => {
                  const sansAcces = r.segment === "sans_acces" || r.segment === "autre";
                  return (
                    <tr key={r.segment}>
                      <td className="font-medium">
                        <span className="inline-flex items-center gap-1.5">
                          {ACTIVATION_SEGMENT_LABELS[r.segment] ?? r.segment}
                          {sansAcces ? (
                            <InfoDot label="Inscrits sans accès">
                              {EXPLAIN.inscritsSansAcces}
                            </InfoDot>
                          ) : null}
                        </span>
                      </td>
                      <td className="nu font-semibold">{formatNumber(r.persons, loc)}</td>
                      <td className="nu">{formatNumber(r.usernameEntered, loc)}</td>
                      <td className="nu">{formatNumber(r.targetAdded, loc)}</td>
                      <td className="nu">{formatNumber(r.firstAlert, loc)}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </HubCard>
    </div>
    </div>
  );
}

/** Libellés d'étapes pour les mentions de couverture. */
const STEP_LABELS: Record<string, string> = {
  $pageview: "visiteurs",
  signup_completed: "inscriptions",
  paywall_viewed: "paywall",
  checkout_started: "checkouts",
  subscription_completed: "clients",
};

/**
 * Une carte « tunnel par segment » — pays, langue, et ce qui viendra.
 *
 * La part d'« inconnu » est affichée EN TÊTE, avant le tableau, parce qu'elle
 * qualifie tout ce qui suit : un classement qui ne l'annonce pas se lit comme
 * une répartition du trafic alors qu'il n'en décrit qu'une fraction. Mesuré en
 * prod sur la langue : 84 % des visiteurs y sont « inconnu ».
 *
 * Aucun TOTAL n'est affiché, volontairement. Le pays vient de l'event : une
 * personne qui visite depuis la France et achète depuis la Belgique compte dans
 * les deux lignes, donc leur somme dépasse le nombre réel de personnes.
 */
function SegmentFunnelCard({
  title,
  subtitle,
  payload,
  colonne,
  note,
  split,
  libelle,
  sansVentes,
}: {
  title: string;
  subtitle: string;
  payload: SegmentPayload;
  colonne: string;
  note: string;
  /** Répartition client/serveur — seulement pour le découpage géographique. */
  split?: readonly SplitRow[];
  /**
   * Traduction du libellé de segment. ⚠️ NE PAS passer `isoCountryLabel` à la carte
   * des LANGUES : « fr » y rendrait « France » et « en » « EN ». Les deux
   * vocabulaires se ressemblent et ne veulent pas dire la même chose.
   */
  libelle?: (s: string) => string;
  /**
   * Retire les colonnes VENTES (clients, taux) de ce tableau, et dit pourquoi.
   *
   * Un seul drapeau porte les deux, délibérément : on ne peut pas retirer la
   * colonne sans que l'écran l'explique. Sinon la question revient dans trois
   * mois et personne ne retrouve la raison.
   *
   * Le cas : le pays de connexion vient de l'IP, or `subscription_completed` est
   * émis à 91,5 % côté SERVEUR — la colonne « clients » n'y couvrait que 8,5 %
   * des clients réels. À côté du tableau de facturation, qui en couvre 99,4 %,
   * elle n'apportait rien et invitait à la comparaison qu'on cherche à éviter.
   */
  sansVentes?: boolean;
}) {
  const loc = useIntlLocale();
  const { rows, unknownShare, unknownVisitors } = buildSegmentRows(payload);
  // Les events SERVEUR sont exclus du découpage par pays : ils portent l'IP du
  // datacenter, pas celle du visiteur. Nécessaire — avant filtre, l'Indonésie
  // absorbait 86 % des inscriptions du site sur une ligne à 58 visiteurs — mais
  // pas gratuit : une étape émise uniquement côté serveur voit sa colonne se
  // vider. On le DIT, plutôt que d'afficher un zéro qui se lirait comme une
  // mesure.
  const couverture = clientCoverage(split ?? []);
  const vides = couverture.filter((c) => c.unmeasurable);
  // Couverture client de l'étape de souscription — sert la mention ci-dessous.
  const ventesCouverture =
    couverture.find((c) => c.event === "subscription_completed")?.share ?? null;
  const partielles = couverture.filter(
    (c) =>
      !c.unmeasurable &&
      c.share !== null &&
      c.share < 0.99 &&
      // La souscription a sa propre mention quand la colonne est retirée : la
      // citer deux fois donnerait deux explications du même fait.
      !(sansVentes && c.event === "subscription_completed"),
  );
  const nommes = rows.filter((r) => r.key !== UNKNOWN_SEGMENT);
  return (
    <HubCard style={{ flex: "1 1 460px" }}>
      <HubCardHeader title={title} subtitle={subtitle} />
      {rows.length === 0 ? (
        <p className="jv-analytics-foot">— en attente de la synchro PostHog.</p>
      ) : (
        <>
          {unknownShare !== null && unknownShare > 0 ? (
            <p className="text-[14px] leading-relaxed text-[var(--jv-tx2)]">
              <strong className="font-semibold text-[var(--jv-tx)] tabular-nums">
                {pctFromFraction(unknownShare, loc)}
              </strong>{" "}
              des visiteurs ne sont pas attribués (
              {formatNumber(unknownVisitors, loc)} en « inconnu ») — ce
              classement ne décrit que le reste.
            </p>
          ) : null}
          {nommes.length === 0 ? (
            /* Tout est en « inconnu » — cas réel de `source`, à 100 %. Un
               tableau vide sous ses en-têtes se lit comme une panne ; la
               phrase dit ce qui se passe. */
            <p className="jv-analytics-foot">
              Aucun segment identifié : la totalité du trafic est en
              « inconnu ».
            </p>
          ) : (
            <div className="tw">
              <table className="tb">
                <thead>
                  <tr>
                    <th scope="col">{colonne}</th>
                    <th scope="col" className="nu">Visiteurs</th>
                    <th scope="col" className="nu">Inscrits</th>
                    <th scope="col" className="nu">Checkouts</th>
                    {sansVentes ? null : (
                      <>
                        <th scope="col" className="nu">Clients</th>
                        <th scope="col" className="nu">Taux</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {nommes.map((r) => (
                    <tr key={r.key}>
                      <td className="font-medium">{libelle ? libelle(r.key) : r.key}</td>
                      <td className="nu">{formatNumber(r.visit, loc)}</td>
                      <td className="nu">{formatNumber(r.signup, loc)}</td>
                      <td className="nu">{formatNumber(r.checkout, loc)}</td>
                      {sansVentes ? null : (
                        <>
                          <td className="nu font-semibold">{formatNumber(r.subs, loc)}</td>
                          <td className="nu dim2">
                            {r.rate === null ? "—" : pctFromFraction(r.rate, loc)}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="jv-analytics-foot">{note}</p>
          {sansVentes ? (
            <p className="jv-analytics-foot">
              Pas de colonne « clients » ici, volontairement. Ce pays vient de
              l&apos;adresse IP, or l&apos;event de souscription part
              {ventesCouverture !== null
                ? ` à ${pctFromFraction(1 - ventesCouverture, loc)} `
                : " majoritairement "}
              du serveur, dont l&apos;adresse est celle du datacenter :
              {ventesCouverture !== null
                ? ` seuls ${pctFromFraction(ventesCouverture, loc)} des clients y seraient visibles.`
                : " la colonne ne couvrirait qu'une fraction des clients."}{" "}
              Les ventes se lisent dans « Ventes par pays de facturation », qui
              les couvre presque toutes — et les deux tableaux ne se comparent
              pas, ce ne sont pas les mêmes personnes.
            </p>
          ) : null}
          {vides.length > 0 ? (
            <HubNotice tone="w">
              Non mesurable par {colonne.toLowerCase()} :{" "}
              {vides.map((c) => STEP_LABELS[c.event] ?? c.event).join(", ")} —
              ces étapes ne sont émises que côté serveur, dont l&apos;adresse
              est celle du datacenter. La colonne reste vide plutôt que fausse.
            </HubNotice>
          ) : null}
          {partielles.length > 0 ? (
            <p className="jv-analytics-foot">
              Mesuré côté navigateur :{" "}
              {partielles
                .map(
                  (c) =>
                    `${STEP_LABELS[c.event] ?? c.event} ${pctFromFraction(c.share, loc)}`,
                )
                .join(" · ")}{" "}
              — le reste part du serveur et est exclu du découpage.
            </p>
          ) : null}
        </>
      )}
    </HubCard>
  );
}

/**
 * VENTES PAR PAYS DE FACTURATION — le pendant Whop du tableau de trafic.
 *
 * Tableau SÉPARÉ, délibérément. Le pays vient ici de l'adresse que Whop collecte
 * pour la TVA ; celui du trafic vient de l'adresse IP. Deux notions, et surtout
 * deux POPULATIONS : les payeurs d'un côté, les visiteurs de l'autre. Réunis
 * dans un même tableau, quelqu'un finirait par diviser les uns par les autres.
 *
 * La couverture est annoncée en tête, comme sur le tableau de trafic — c'est
 * elle qui qualifie tout ce qui suit.
 */
function BillingCountriesCard({ billing }: { billing: BillingCountriesData | undefined }) {
  const loc = useIntlLocale();
  if (billing === undefined || billing.rows.length === 0) {
    return (
      <HubCard>
        <HubCardHeader
          title="Ventes par pays de facturation"
          subtitle="Clients, renouvellements et revenu, par pays de l'adresse de facturation Whop."
        />
        <p className="jv-analytics-foot">— en attente de la synchro Whop.</p>
      </HubCard>
    );
  }
  const couverture =
    billing.clients > 0 ? billing.clientsWithCountry / billing.clients : null;
  return (
    <HubCard>
      <HubCardHeader
        title="Ventes par pays de facturation"
        subtitle="Clients, renouvellements et revenu, par pays de l'adresse que Whop collecte pour la TVA — pas par pays de connexion."
      />
      {couverture !== null ? (
        <p className="text-[14px] leading-relaxed text-[var(--jv-tx2)]">
          <strong className="font-semibold text-[var(--jv-tx)] tabular-nums">
            {pctFromFraction(couverture, loc)}
          </strong>{" "}
          des clients ont un pays de facturation (
          {formatNumber(billing.clientsWithCountry, loc)} sur{" "}
          {formatNumber(billing.clients, loc)}) ·{" "}
          {formatNumber(billing.withCountry, loc)} paiements sur{" "}
          {formatNumber(billing.payments, loc)}.
        </p>
      ) : null}
      {/* Montants ramenés à la devise du revenu au taux du projet : le dire. */}
      <MixedCurrencyNotice
        mixed={billing.mixedCurrency}
        conversions={billing.conversions}
        currency={billing.currency}
        currencies={billing.currencies}
      />
      <div className="tw">
        <table className="tb">
          <thead>
            <tr>
              <th scope="col">Pays de facturation</th>
              <th scope="col" className="nu">Clients</th>
              <th scope="col" className="nu">Renouvellements</th>
              <th scope="col" className="nu">Échecs</th>
              <th scope="col" className="nu">Revenu net</th>
            </tr>
          </thead>
          <tbody>
            {billing.rows.map((r) => (
              <tr key={r.country ?? "(sans pays)"}>
                <td className="font-medium">{isoCountryLabel(r.country)}</td>
                <td className="nu">{formatNumber(r.clients, loc)}</td>
                <td className="nu">{formatNumber(r.renewals, loc)}</td>
                <td className={cn("nu", r.failures === 0 && "dim2")}>
                  {formatNumber(r.failures, loc)}
                </td>
                <td className="nu font-semibold">
                  {r.net === null ? "—" : formatMoney(r.net, billing.currency ?? undefined, loc)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="jv-analytics-foot">
        Un client est rattaché au pays de son PREMIER paiement encaissé — la
        même ancre que « client acquis » ailleurs dans le hub. Ces lignes ne se
        comparent pas à celles du trafic : ce ne sont pas les mêmes personnes.
      </p>
    </HubCard>
  );
}
