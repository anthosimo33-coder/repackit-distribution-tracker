"use client";

import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { formatNumber, formatDate } from "@/lib/format";
import {
  buildCoherenceChecks,
  FRESHNESS_SOURCE_LABELS,
  isFreshnessStale,
  NOT_MEASURABLE,
  SERIES_BREAKS,
  type CoherenceStatus,
} from "@/lib/analytics-hub";
import { coherenceInputsFrom } from "@/lib/coherence-inputs";
import { HubCard, HubCardHeader, KpiTile, dash } from "./HubPrimitives";
import { EXPLAIN } from "./explanations";
import type { ReliabilityData } from "./types";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Onglet FIABILITÉ (C1) — état de l'instrumentation, contrôles de cohérence, ce
 * qui n'est pas mesurable (avec la raison), fraîcheur par source. La query
 * getReliability fournit les chiffres bruts ; les contrôles sont composés ici
 * par le module pur (buildCoherenceChecks), côté client.
 */

/** Statut de la maquette (`.st`) : la couleur ne porte que le sens. */
function Statut({
  ton,
  children,
  title,
}: {
  ton: "ok" | "w" | "r" | "n";
  children: React.ReactNode;
  title?: string;
}) {
  return (
    <span className={cn("st", ton)} title={title}>
      {ton === "ok" || ton === "n" ? <i aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

function StatusBadge({ status }: { status: CoherenceStatus }) {
  if (status === "ok") return <Statut ton="ok">OK</Statut>;
  if (status === "info") return <Statut ton="n">info</Statut>;
  return <Statut ton="r">écart</Statut>;
}

export function FiabiliteTab({
  reliability,
  now,
}: {
  reliability: ReliabilityData;
  now: number;
}) {
  const loc = useIntlLocale();
  const checks = useMemo(() => {
    const c = reliability.coherence;
    return buildCoherenceChecks(coherenceInputsFrom(c));
  }, [reliability.coherence]);
  const doublons = reliability.membershipDuplicates.duplicates.length;

  return (
    <div className="flex flex-col gap-4">
      {/* État de l'instrumentation */}
      <HubCard>
        <HubCardHeader
          title="État de l'instrumentation"
          subtitle="Chaque event du contrat, son volume et sa santé. Une carte qui dépend d'un event manquant affiche son état, pas un zéro."
        />
        <div className="tw">
          <table className="tb">
            <thead>
              <tr>
                <th scope="col">Event</th>
                <th scope="col" className="nu">Personnes</th>
                <th scope="col" className="nu">Première émission</th>
                <th scope="col" className="nu">État</th>
              </tr>
            </thead>
            <tbody>
              {reliability.instrumentation.events.map((e) => (
                <tr key={e.name}>
                  <td className="font-mono text-[13.5px] text-[var(--jv-tx2)]">{e.name}</td>
                  <td className="nu">{e.persons === 0 ? "—" : formatNumber(e.persons, loc)}</td>
                  <td className="nu text-[var(--jv-tx2)]">
                    {e.firstSeenMs === null ? "—" : formatDate(e.firstSeenMs)}
                  </td>
                  <td className="nu">
                    {e.persons === 0 ? (
                      e.notYetEmitted ? (
                        <Statut ton="n">attendu, absent</Statut>
                      ) : (
                        <Statut ton="r">absent</Statut>
                      )
                    ) : e.note ? (
                      <Statut ton="w" title={e.note}>
                        à surveiller
                      </Statut>
                    ) : (
                      <Statut ton="ok">sain</Statut>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {/* Comptes internes exclus — VENUE de la Vue d'ensemble : c'est une
            donnée de fiabilité qu'on relit une fois par mois, pas un indicateur
            de pilotage quotidien. Elle remplace ici le paragraphe qui répétait
            les mêmes nombres sous le tableau d'instrumentation. */}
        <div className="tiles c2">
          {reliability.instrumentation.props.length > 0 ? (
            <div className="tile">
              <span className="tl">Propriétés sondées</span>
              <div className="flex flex-wrap gap-1.5">
                {reliability.instrumentation.props.map((p) => (
                  <span
                    key={p.key}
                    className={cn(
                      "tg max-w-full whitespace-normal [overflow-wrap:anywhere]",
                      p.present > 0 ? "g" : "jv-analytics-n",
                    )}
                    title={`${p.present} events (sur ${p.onEvent})`}
                  >
                    {p.key} · {p.present > 0 ? `émise (${formatNumber(p.present, loc)})` : "absente"}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
          <KpiTile
            label="Comptes internes exclus"
            value={dash(reliability.internalExcluded.persons, loc)}
            delta={null}
            hint={`sur ${formatNumber(reliability.internalExcluded.totalPersons, loc)} personnes PostHog · ${dash(
              reliability.whopInternalExcluded, loc,
            )} abonnement(s) Whop (compte de test de l'admin)`}
            info={EXPLAIN.comptesInternes}
          />
        </div>
      </HubCard>

      <div className="row">
        {/* Contrôles de cohérence */}
        <HubCard style={{ flex: "1.3 1 520px" }}>
          <HubCardHeader
            title="Contrôles de cohérence"
            subtitle="Vérifiés à chaque synchro. Un écart remplace les chiffres au lieu de les afficher."
            info={EXPLAIN.gardeFous}
          />
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Contrôle</th>
                  <th scope="col">Détail</th>
                  <th scope="col" className="nu">État</th>
                </tr>
              </thead>
              <tbody>
                {checks.map((c) => (
                  <tr key={c.key}>
                    <td className="jv-analytics-wrap sm:min-w-[10.5rem]">{c.label}</td>
                    <td className="jv-analytics-wrap text-[14px] text-[var(--jv-tx3)] [overflow-wrap:anywhere]">
                      {c.detail || "—"}
                    </td>
                    <td className="nu">
                      <StatusBadge status={c.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Règle de lecture du contrôle croisé — issue du diagnostic du 28/07/2026
              (11 vs 8) : les deux séries étaient déjà en jour Paris ; l'écart
              venait d'events REJOUÉS un autre jour et d'un paiement remboursé,
              pas d'un décalage de minuit. Décomposition relevée ce jour-là :
              6 appariés + 3 rejoués du 27/07 + 3 remboursés + 1 sans
              membership_id, moins 2 (trois de ces abonnements appartiennent à
              UNE personne), face à 6 appariés + 2 paiements sans event. */}
          <p className="jv-analytics-foot">
            <strong>Clients/jour PostHog vs Whop</strong> — Whop fait foi pour les
            ventes (il encaisse). Depuis le 28/07, chaque abonnement PostHog porte
            son identifiant Whop : un écart se décompose en events rejoués un autre
            jour, abonnements sans paiement abouti, ou paiements sans event.
            L&apos;alerte ne sonne que sur ce qui reste inexpliqué (≥ 3 = écart, 2 =
            à surveiller) ; un ±1 autour de minuit est attendu.
          </p>
        </HubCard>

        {/* Ruptures de série — datées, documentées, non corrigées. */}
        <HubCard style={{ flex: "1 1 380px" }}>
          <HubCardHeader
            title="Ruptures de série connues"
            subtitle="À lire avant de comparer deux périodes qui traversent l'une de ces dates. Documentées, pas corrigées : la date est connue, le biais est borné à une transition."
          />
          <ul className="flex flex-col">
            {SERIES_BREAKS.map((b) => (
              <li
                key={b.since + b.what}
                className="border-t border-[var(--jv-line)] py-3 text-[14px] leading-relaxed text-[var(--jv-tx2)] first:border-t-0 first:pt-0"
              >
                <span className="tg v mr-1.5">depuis le {b.since}</span>
                {b.what}. {b.effect}
              </li>
            ))}
          </ul>
        </HubCard>
      </div>

      <div className="row">
        {/* Ce qui n'est pas mesurable */}
        <HubCard style={{ flex: "1.3 1 520px" }}>
          <HubCardHeader
            title="Ce qui n'est pas mesurable"
            subtitle="Affiché plutôt que masqué : un trou caché fait décider sur du vide."
          />
          <div className="tw">
            <table className="tb">
              <tbody>
                {/* MESURÉ, celui-là — les autres lignes disent pourquoi une chose
                    est hors de portée ; celle-ci CHIFFRE le trou. Une assignation
                    sans date de post sort du taux à l'heure des DEUX côtés de la
                    fraction : elle n'est ni ponctuelle ni en retard, elle est
                    invisible. Au relevé du 2026-08-14 : 51 sur 202. */}
                <tr>
                  <td className="jv-analytics-wrap align-top font-medium">
                    Assignations sans date de post
                  </td>
                  <td className="jv-analytics-wrap text-[14px] text-[var(--jv-tx3)]">
                    {reliability.publicationCoverage.total === 0 ? (
                      "aucune assignation"
                    ) : (
                      <>
                        <strong
                          className={
                            reliability.publicationCoverage.unplanned > 0
                              ? "text-[var(--jv-warn)]"
                              : "pos"
                          }
                        >
                          {formatNumber(reliability.publicationCoverage.unplanned, loc)}
                        </strong>{" "}
                        sur {formatNumber(reliability.publicationCoverage.total, loc)} —
                        hors du taux à l&apos;heure, des deux côtés de la fraction
                      </>
                    )}
                  </td>
                </tr>
                {NOT_MEASURABLE.map((x) => (
                  <tr key={x.what}>
                    <td className="jv-analytics-wrap align-top font-medium">{x.what}</td>
                    <td className="jv-analytics-wrap text-[14px] text-[var(--jv-tx3)]">
                      {x.why}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </HubCard>

        {/* Fraîcheur des données */}
        <HubCard style={{ flex: "1 1 380px" }}>
          <HubCardHeader
            title="Fraîcheur des données"
            subtitle="Chaque source avec sa dernière synchro. Une donnée périmée est signalée avant d'être lue, au-delà du seuil de SA cadence : 12 h pour PostHog et Whop, 30 h pour les vues (un relevé par nuit, à 23 h 30)."
          />
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Source</th>
                  <th scope="col" className="nu">Dernière synchro</th>
                  <th scope="col" className="nu">État</th>
                </tr>
              </thead>
              <tbody>
                {reliability.freshness.map((f) => {
                  const stale = isFreshnessStale(f.source, f.lastSyncMs, now);
                  return (
                    <tr key={f.source}>
                      <td>{FRESHNESS_SOURCE_LABELS[f.source] ?? f.source}</td>
                      <td className="nu text-[var(--jv-tx2)]">
                        {f.lastSyncMs === null ? "—" : formatDate(f.lastSyncMs)}
                      </td>
                      <td className="nu">
                        {stale ? <Statut ton="w">périmé</Statut> : <Statut ton="ok">frais</Statut>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </HubCard>
      </div>

      {/* Contrôle « N abonnements pour M personnes » */}
      <HubCard>
        <HubCardHeader
          title="Abonnements par personne"
          subtitle="Une personne peut avoir plusieurs abonnements côté Whop : ici on le vérifie, avec le détail des concernés."
        />
        {reliability.membershipDuplicates.memberships === 0 ? (
          <p className="jv-analytics-foot">
            — en attente de la synchro des memberships Whop (l&apos;identifiant
            utilisateur se remplit au prochain cron).
          </p>
        ) : (
          <>
            <div className="kr">
              <span className="mut">
                <b className="hv text-[var(--jv-tx)]">
                  {formatNumber(reliability.membershipDuplicates.memberships, loc)}
                </b>{" "}
                abonnements
              </span>
              <span className="mut">
                pour{" "}
                <b className="hv text-[var(--jv-tx)]">
                  {formatNumber(reliability.membershipDuplicates.users, loc)}
                </b>{" "}
                personnes
              </span>
              <span className={cn("tg", doublons > 0 ? "a" : "g")}>
                {doublons > 0 ? `${formatNumber(doublons, loc)} avec plusieurs` : "une par personne"}
              </span>
            </div>
            {doublons > 0 ? (
              <div className="tw">
                <table className="tb">
                  <thead>
                    <tr>
                      <th scope="col">Personne (utilisateur Whop)</th>
                      <th scope="col" className="nu">Abonnements</th>
                      <th scope="col">Détail</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reliability.membershipDuplicates.duplicates.map((d) => (
                      <tr key={d.whopUserId}>
                        <td className="font-mono text-[13px] text-[var(--jv-tx2)]">
                          {d.whopUserId}
                        </td>
                        <td className="nu font-semibold">{formatNumber(d.count, loc)}</td>
                        <td className="jv-analytics-wrap font-mono text-[12px] text-[var(--jv-tx3)]">
                          {d.membershipIds.join(", ")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </>
        )}
      </HubCard>
    </div>
  );
}
