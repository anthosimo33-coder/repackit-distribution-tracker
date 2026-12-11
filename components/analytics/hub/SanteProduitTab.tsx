"use client";

import { Fragment, useMemo } from "react";
import { cn } from "@/lib/utils";
import { formatNumber } from "@/lib/format";
import {
  firstSearchVerdict,
  frictionStepEmitted,
  isScanFailure,
  MIN_SAMPLE_SIZE,
  SCAN_REASON_LABELS as REASON_LABELS,
  SCAN_RESULT_LABELS,
  scansByReason as ventilerScans,
  SEARCH_RESULT_LABELS as RESULT_LABELS,
  searchOutcome,
} from "@/lib/analytics-hub";
import {
  HubCard,
  HubCardHeader,
  HubNotice,
  RecalculRetryButton,
  ColLabel,
  SampleBadge,
  pct,
  formatDuration,
} from "./HubPrimitives";
import { EXPLAIN } from "./explanations";
import type { ProductAnalyticsData } from "./types";
import type { WindowedAnalyticsState } from "./useWindowedAnalytics";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Onglet SANTÉ PRODUIT (B2) — fiabilité des scans (avec le DÉTAIL PAR RAISON, plus
 * utile que le taux global), résultats de recherche, latence perçue, points de
 * friction. Le scan de détection produit la valeur du produit : s'il échoue en
 * silence, l'utilisateur croit qu'il ne s'est rien passé.
 */

export function SanteProduitTab({
  analytics: cron,
  windowed,
}: {
  analytics: ProductAnalyticsData;
  /**
   * Agrégats RECALCULÉS sur la période choisie. `data` absent = on sert le cache
   * du cron (90 jours), soit parce que la période couvre tout, soit parce que le
   * recalcul n'est pas revenu.
   */
  windowed: WindowedAnalyticsState;
}) {
  // Pendant un recalcul, les chiffres précédents restent affichés, grisés (même
  // règle que Parcours) : un écran vidé se lit comme « aucune donnée ».
  const loc = useIntlLocale();
  const analytics = useMemo(
    () =>
      windowed.data ? { ...cron, ...windowed.data.sante } : cron,
    [cron, windowed.data],
  );
  // Fiabilité des scans ventilée par DÉCLENCHEMENT (`reason`) : baseline /
  // scheduled_light / scheduled_full / manual_refresh (émis depuis le 28/07).
  // scheduled_full est le scan qui détecte les désabonnements → mis en évidence.
  // Le détail par result (réussi / erreur) reste sous chaque déclenchement.
  const scansByReason = useMemo(
    () => ventilerScans(analytics.scanReliability.rows),
    [analytics.scanReliability.rows],
  );

  // Résultats de recherche. Les gens sans accès sont BLOQUÉS par le paywall avant
  // que la recherche s'exécute : ce n'est pas un trou de mesure, c'est un choix
  // produit. Tant que le dev n'émet pas result « paywalled », on les DÉDUIT
  // (handle_submitted − handle_search_result) ; dès qu'il l'émet, la ligne est
  // MESURÉE (elle apparaît directement dans searchResults).
  const search = useMemo(
    () => ({
      rows: analytics.searchResults.rows,
      ...searchOutcome(analytics.searchResults.rows, analytics.instrumentation.events),
    }),
    [analytics],
  );

  // Ventilation de la friction par ÉTAPE d'onboarding : émise ? (point 10).
  const stepRows = analytics.frictionByStep.rows;
  const stepEmitted = frictionStepEmitted(stepRows);

  // Première recherche APRÈS paiement — la demande la plus importante. Exploitable
  // = `found` (un vrai résultat) ; private / not_found / error = un mur. Le paywall
  // bloquant la recherche avant paiement, le 1er handle_search_result d'un payant est
  // déjà post-accès (cf. requête firstSearchAfterPay).
  const fsp = useMemo(() => {
    const d = analytics.firstSearchAfterPay;
    return {
      ...d,
      // Le verdict de la carte : le MÊME module que l'outil MCP `sante_produit`.
      ...firstSearchVerdict(d),
      instrStartLabel:
        d.instrStartMs !== null
          ? new Date(d.instrStartMs).toLocaleString("fr-FR", {
              day: "numeric",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
              timeZone: "UTC",
            }) + " UTC"
          : null,
    };
  }, [analytics.firstSearchAfterPay]);

  const exploitableBas = (fsp.exploitableRate ?? 100) < 60;

  return (
    <div className="flex flex-col gap-4">
      {windowed.error !== null ? (
        <HubNotice tone="r">
          <strong>Recalcul sur la période impossible.</strong> {windowed.error}{" "}
          Les chiffres ci-dessous portent donc sur toute la profondeur, pas sur la
          période choisie. <RecalculRetryButton onClick={windowed.retry} />
        </HubNotice>
      ) : null}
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
      <div
        className={cn(
          "flex flex-col gap-4",
          windowed.loading && "opacity-50 transition-opacity",
        )}
        aria-busy={windowed.loading}
      >
      {/* Réussite de la première recherche après paiement — la demande la plus importante */}
      <HubCard>
        <HubCardHeader
          title="Réussite de la première recherche après paiement"
          subtitle="Là où un client neuf se décide : ce qu'il obtient à sa toute première recherche, une fois payé."
          info={EXPLAIN.premiereRecherche}
        />
        {fsp.paid === 0 ? (
          <p className="jv-analytics-foot">— en attente de subscription_completed.</p>
        ) : (
          <>
            <HubNotice tone={fsp.sampleSufficient ? "i" : "w"}>
              {!fsp.sampleSufficient ? (
                <>
                  <strong>Échantillon insuffisant.</strong>{" "}
                </>
              ) : null}
              Le taux porte sur <strong>{formatNumber(fsp.searched, loc)}</strong>{" "}
              payant(s) qui ont cherché
              {/* La phrase disait « sous le seuil » à 488 payants : le seuil
                  n'était lu que pour la couleur, jamais pour le texte. */}
              {fsp.sampleSufficient
                ? "."
                : `, sous le seuil de ${MIN_SAMPLE_SIZE} : à lire comme une tendance, pas un chiffre stable.`}
              {fsp.paidExcluded > 0 && fsp.instrStartLabel ? (
                <>
                  {" "}
                  <strong>{formatNumber(fsp.paidExcluded, loc)}</strong>{" "}payant(s) sont
                  exclus du calcul : ils ont payé avant que la recherche soit
                  instrumentée ({fsp.instrStartLabel}), donc leur absence de
                  recherche n&apos;est pas mesurable et ne veut pas dire
                  qu&apos;ils n&apos;ont pas cherché.
                </>
              ) : null}
            </HubNotice>

            <div className="tiles c4">
              <div className="tile">
                <span className="tl jv-analytics-wrap">Payés (période mesurable)</span>
                <span className="tv">{formatNumber(fsp.paid, loc)}</span>
                {fsp.paidExcluded > 0 ? (
                  <span className="jv-analytics-hint">
                    +{formatNumber(fsp.paidExcluded, loc)} avant instrumentation
                  </span>
                ) : null}
              </div>
              <div className="tile">
                <span className="tl jv-analytics-wrap">Ont cherché après</span>
                <span className="tv">{formatNumber(fsp.searched, loc)}</span>
              </div>
              <div
                className={cn(
                  "tile",
                  exploitableBas ? "jv-analytics-par-r" : "jv-analytics-par-g",
                )}
              >
                <span className="tl jv-analytics-wrap">Résultat exploitable</span>
                <span className={cn("tv", exploitableBas ? "neg" : "pos")}>
                  {pct(fsp.exploitableRate, loc)}
                </span>
                <span className="jv-analytics-hint">
                  {formatNumber(fsp.found, loc)} sur {formatNumber(fsp.searched, loc)} trouvés
                </span>
                <SampleBadge
                  n={fsp.searched}
                  conclusive={fsp.sampleSufficient}
                  className="self-start"
                />
              </div>
              <div className="tile">
                <span className="tl jv-analytics-wrap">Délai médian accès→recherche</span>
                <span className="tv">
                  {formatDuration(
                    fsp.medDelaySec !== null ? fsp.medDelaySec * 1000 : null,
                  )}
                </span>
                <span className="jv-analytics-hint">
                  9 sur 10 :{" "}
                  {formatDuration(
                    fsp.p90DelaySec !== null ? fsp.p90DelaySec * 1000 : null,
                  )}
                </span>
              </div>
            </div>

            {fsp.results.length > 0 ? (
              <div className="tw">
                <table className="tb">
                  <thead>
                    <tr>
                      <th scope="col">Résultat de la 1re recherche</th>
                      <th scope="col" className="nu">Clients</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fsp.results.map((r) => (
                      <tr key={r.result}>
                        <td className={r.result === "found" ? "pos font-medium" : undefined}>
                          {RESULT_LABELS[r.result] ?? r.result}
                          {r.result === "found" ? " (exploitable)" : null}
                        </td>
                        <td className="nu">{formatNumber(r.persons, loc)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            <HubNotice tone="i">
              Le taux de résiliation dans l&apos;heure qui suit un échec n&apos;est
              pas mesurable ici : <code>subscription_cancelled</code>{" "}ne se rattache{" "}
              {fsp.cancelJoinable > 0 ? (
                <>
                  qu&apos;à <strong>{formatNumber(fsp.cancelJoinable, loc)}</strong>{" "}de ces
                  payants mesurables
                </>
              ) : (
                "à aucun de ces payants mesurables"
              )}{" "}
              (les vraies résiliations vivent côté Whop, non rattachables à la
              personne PostHog). Pour comparer échec et succès, il faut émettre{" "}
              <code>subscription_cancelled</code>{" "}de façon fiable côté app.
            </HubNotice>
          </>
        )}
      </HubCard>

      {/* Fiabilité des scans — détail par raison */}
      <HubCard>
        <HubCardHeader
          title="Fiabilité des scans"
          subtitle="Le scan de détection produit la valeur du produit. Le détail par raison est plus parlant que le taux global."
          info={EXPLAIN.fiabiliteScans}
        />
        {scansByReason.length === 0 ? (
          <p className="jv-analytics-foot">— en attente de scan_completed.</p>
        ) : (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Déclenchement · résultat</th>
                  <th scope="col" className="nu">Exécutés</th>
                  <th scope="col" className="nu">Taux d&apos;échec</th>
                </tr>
              </thead>
              <tbody>
                {scansByReason.map((s) => (
                  <Fragment key={s.reason}>
                    <tr className={cn("jv-analytics-par-grp", s.isUnfollowScan && "v")}>
                      <td>
                        <span className="inline-flex flex-wrap items-center gap-2">
                          {REASON_LABELS[s.reason] ?? s.reason}
                          {s.isUnfollowScan ? (
                            <span className="tg v">détecte les désabonnements</span>
                          ) : null}
                        </span>
                      </td>
                      <td className="nu">{formatNumber(s.runs, loc)}</td>
                      <td className={cn("nu", (s.rate ?? 0) > 15 && "neg")}>
                        {pct(s.rate, loc)}
                      </td>
                    </tr>
                    {s.results.map((r) => (
                      <tr key={`${s.reason}-${r.result}`}>
                        <td
                          className={cn(
                            "jv-analytics-par-sub",
                            isScanFailure(r.result) && "neg",
                          )}
                        >
                          {SCAN_RESULT_LABELS[r.result] ?? r.result}
                        </td>
                        <td className="nu text-[var(--jv-tx2)]">{formatNumber(r.runs, loc)}</td>
                        <td className="nu dim2">
                          {pct(s.runs > 0 ? Math.round((r.runs / s.runs) * 1000) / 10 : null, loc)}
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="jv-analytics-foot">
          <code>scheduled_full</code>{" "}est le scan planifié complet : c&apos;est lui
          qui détecte les désabonnements, donc le plus important à garder fiable. Taux
          d&apos;échec = échecs / exécutés.
        </p>
      </HubCard>

      <div className="row">
        {/* Résultats de recherche */}
        <HubCard style={{ flex: "1 1 420px" }}>
          <HubCardHeader
            title="Résultats de recherche"
            subtitle="Ce que les gens obtiennent quand ils cherchent un compte."
            info={EXPLAIN.resultatsRecherche}
          />
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Résultat</th>
                  <th scope="col" className="nu">Personnes</th>
                </tr>
              </thead>
              <tbody>
                {search.rows.map((r) => (
                  <tr key={r.result}>
                    <td>{RESULT_LABELS[r.result] ?? r.result}</td>
                    <td className="nu">{formatNumber(r.persons, loc)}</td>
                  </tr>
                ))}
                {!search.measured &&
                search.deducedPaywalled !== null &&
                search.deducedPaywalled > 0 ? (
                  <tr>
                    <td className="jv-analytics-wrap font-semibold text-[var(--jv-warn)]">
                      Bloqués par le paywall avant résultat{" "}
                      <span className="dim2 font-normal">(déduit)</span>
                    </td>
                    <td className="nu font-semibold text-[var(--jv-warn)]">
                      {formatNumber(search.deducedPaywalled, loc)}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <p className="jv-analytics-foot">
            Ces personnes ont saisi un nom, puis le hard paywall les intercepte avant
            que la recherche s&apos;exécute : un choix produit, pas un trou de mesure.
            Déduit par <code>handle_submitted</code>{" "}−{" "}
            <code>handle_search_result</code>{" "}tant que le dev n&apos;émet pas result «{" "}
            paywalled », mesuré ensuite.
          </p>
        </HubCard>

        {/* Latence perçue */}
        <HubCard style={{ flex: "1 1 420px" }}>
          <HubCardHeader
            title="Latence perçue"
            subtitle="Temps d'attente du scan, par taille de compte."
            info={EXPLAIN.latencePercue}
          />
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Étape</th>
                  <th scope="col" className="nu">
                    <ColLabel label="Médiane" info={EXPLAIN.medianeP90} />
                  </th>
                  <th scope="col" className="nu">
                    <ColLabel label="9 sur 10" info={EXPLAIN.medianeP90} />
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Recherche du compte</td>
                  <td colSpan={2} className="nu dim2">
                    non mesurable (pas de durée émise)
                  </td>
                </tr>
                {analytics.scanLatency.rows.map((r) => (
                  <tr key={r.bucket}>
                    <td>{`Scan ${r.bucket}`}</td>
                    <td className="nu">{formatDuration(r.medianMs)}</td>
                    <td className={cn("nu", (r.p90Ms ?? 0) > 60_000 && "neg font-semibold")}>
                      {formatDuration(r.p90Ms)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="jv-analytics-foot">
            Si la durée ne croît pas avec la taille du compte, c&apos;est de la
            file d&apos;attente, pas du volume.
          </p>
        </HubCard>
      </div>

      {/* Points de friction */}
      <HubCard>
        <HubCardHeader
          title="Points de friction"
          subtitle="Clics répétés au même endroit en quelques secondes — le signal de frustration le plus fiable."
          info={EXPLAIN.pointsFriction}
        />
        {analytics.friction.rows.length === 0 ? (
          <p className="jv-analytics-foot">— aucun rageclick sur la fenêtre.</p>
        ) : (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Page</th>
                  <th scope="col" className="nu">Personnes</th>
                </tr>
              </thead>
              <tbody>
                {analytics.friction.rows.map((r) => (
                  <tr key={r.page}>
                    <td className="tabular-nums">{r.page}</td>
                    <td className="nu">{formatNumber(r.persons, loc)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Ventilation par étape d'onboarding — provisionnée, en attente d'émission. */}
        {stepEmitted ? (
          <div className="flex flex-col gap-2">
            <p className="text-[12px] font-medium uppercase tracking-[.07em] text-[var(--jv-tx3)]">
              Friction d&apos;onboarding par étape
            </p>
            <div className="tw">
              <table className="tb">
                <thead>
                  <tr>
                    <th scope="col">Étape</th>
                    <th scope="col" className="nu">Personnes</th>
                  </tr>
                </thead>
                <tbody>
                  {stepRows.map((r) => (
                    <tr key={r.step}>
                      <td>{r.step}</td>
                      <td className="nu">{formatNumber(r.persons, loc)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <HubNotice tone="i">
            Sur <code>/onboarding</code>, on ne sait pas QUELLE étape frustre : les
            9 écrans partagent la même adresse, de la saisie du handle jusqu&apos;au
            paywall. Ça change tout, entre la saisie du handle et le paywall.
            Impossible de trancher tant que l&apos;app n&apos;émet pas le numéro
            d&apos;étape (<code>onboarding_step</code>{" "}sur le rageclick). La
            ventilation par étape est prête et s&apos;allumera d&apos;elle-même dès
            que la propriété sera émise.
          </HubNotice>
        )}
      </HubCard>
      </div>
    </div>
  );
}
