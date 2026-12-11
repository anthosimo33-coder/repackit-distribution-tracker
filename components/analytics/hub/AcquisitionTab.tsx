"use client";

import { formatViews } from "@/lib/format-rate";
import { cn } from "@/lib/utils";
import {
  Avatar,
  HubCard,
  HubCardHeader,
  HubEmptyState,
  dash,
} from "./HubPrimitives";
import { EXPLAIN } from "./explanations";
import { UsersIcon } from "lucide-react";
import { NatureRewardsCard } from "./NatureRewardsCard";
import type { CurrencyContext } from "@/lib/currency-display";
import type {
  AttributionData,
  NatureRewardsData,
  ViewCountersData,
} from "./types";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * Onglet ACQUISITION — les trois compteurs de vues (jamais additionnés),
 * l'efficacité par créatrice, et les jours solo (seule attribution honnête sans
 * lien tracké). Toutes ces données sont produites en phase A ; ici on affiche.
 */

/** "YYYY-MM-DD" → "28 juil." (midi local pour éviter tout décalage de fuseau). */
function frDay(day: string): string {
  const d = new Date(`${day}T12:00:00`);
  return d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
}

export function AcquisitionTab({
  attribution,
  viewCounters,
  natureRewards,
  revenueCurrency,
}: {
  attribution: AttributionData;
  viewCounters: ViewCountersData | undefined;
  natureRewards: NatureRewardsData | undefined;
  /** Devise du REVENU — celle dans laquelle tout le hub s'affiche. */
  revenueCurrency: string | null | undefined;
}) {
  const loc = useIntlLocale();
  const fxCtx: CurrencyContext = {
    payCurrency: attribution.payCurrency,
    revenueCurrency,
    fxRateToRevenue: attribution.fxRateToRevenue,
  };
  // Les quatre compteurs, dans l'ordre de l'écran — jamais additionnés.
  const compteurs = viewCounters
    ? ([
        { cle: "totales", label: "Totales", tag: null, value: viewCounters.totales, usage: viewCounters.usage.totales, fort: false },
        { cle: "payables", label: "Payables", tag: null, value: viewCounters.payables, usage: viewCounters.usage.payables, fort: false },
        { cle: "promo", label: "Promo", tag: "non-warmup", value: viewCounters.promo, usage: viewCounters.usage.promo, fort: true },
        { cle: "paliers", label: "Paliers", tag: "rémunéré + promo", value: viewCounters.paliers, usage: viewCounters.usage.paliers, fort: false },
      ] as const)
    : null;

  return (
    <div className="flex flex-col gap-4">
      {/* Récompenses en nature — dû (dépense) vs engagé (promesse). Placée ici :
          ce sont les cumuls de vues de cet onglet qui font tomber les paliers. */}
      <NatureRewardsCard data={natureRewards} fxCtx={fxCtx} />

      {/* Quatre compteurs de vues */}
      <HubCard>
        <HubCardHeader
          title="Vues — quatre compteurs"
          subtitle="Jamais mélangés, jamais additionnés. Chacun a un seul usage."
          info={EXPLAIN.troisCompteurs}
        />
        {compteurs === null ? (
          <p className="jv-analytics-foot">—</p>
        ) : (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Compteur</th>
                  <th scope="col" className="nu">Vues</th>
                  <th scope="col">Sert à</th>
                </tr>
              </thead>
              <tbody>
                {compteurs.map((c) => (
                  <tr key={c.cle}>
                    <td className="font-medium max-sm:whitespace-normal">
                      {c.label}
                      {c.tag ? (
                        <>
                          {" "}
                          <span className="tg jv-analytics-n ml-1">{c.tag}</span>
                        </>
                      ) : null}
                    </td>
                    <td className={cn("nu", c.fort && "font-semibold")}>{formatViews(c.value, loc)}</td>
                    <td className="jv-analytics-wrap text-[14px] text-[var(--jv-tx3)]">{c.usage}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HubCard>

      {/* Efficacité par créatrice */}
      <HubCard>
        <HubCardHeader
          title="Efficacité par créateur"
          subtitle="La médiane prédit la prochaine vidéo, le taux de vidéos à succès prédit le volume du mois. La moyenne ne prédit rien, non calculée."
          info={EXPLAIN.efficaciteCreatrice}
        />
        {attribution.creators.length === 0 ? (
          <HubEmptyState
            compact
            icon={UsersIcon}
            title="Aucune vidéo promo"
            description="Les statistiques par créateur apparaissent dès qu'une vidéo non-warmup est publiée."
          />
        ) : (
          <div className="tw">
            {/* Le nom reste une CELLULE (td), pas un en-tête de ligne : des tests
                lisent les colonnes par leur rang parmi les cellules. */}
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Créateur</th>
                  <th scope="col" className="nu">Vidéos</th>
                  <th scope="col" className="nu">Médiane</th>
                  <th scope="col" className="nu">Hit &gt; 50k</th>
                  <th scope="col" className="nu">Vues promo</th>
                </tr>
              </thead>
              <tbody>
                {attribution.creators.map((c) => (
                  <tr key={c.creatorId}>
                    <td className="max-sm:whitespace-normal">
                      <span className="who">
                        <Avatar nom={c.creatorName} />
                        {c.creatorName}
                      </span>
                    </td>
                    <td className="nu">{c.videos}</td>
                    <td className="nu">{dash(c.medianViews, (n) => formatViews(n, loc))}</td>
                    <td className={cn("nu font-medium", c.hitCount === 0 && "dim2")}>
                      {c.hitCount}/{c.videos}
                    </td>
                    <td className="nu">{formatViews(c.promoViews, loc)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </HubCard>

      {/* Jours solo */}
      <HubCard>
        <HubCardHeader
          title="Jours solo"
          subtitle="Un seul créateur a publié en promo : les inscriptions lui reviennent sans ambiguïté. Sans lien tracké, c'est la seule attribution honnête."
          info={EXPLAIN.joursSolo}
        />
        {!attribution.attributionAvailable ? (
          <p className="jv-analytics-foot">
            — la série quotidienne PostHog n&apos;est pas encore disponible.
          </p>
        ) : attribution.soloDays.length === 0 ? (
          <p className="jv-analytics-foot">
            — aucune publication promo sur la fenêtre.
          </p>
        ) : (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Jour</th>
                  <th scope="col">Créateur</th>
                  <th scope="col" className="nu">Vues promo</th>
                  <th scope="col" className="nu">Visites</th>
                  <th scope="col" className="nu">Inscrits</th>
                  <th scope="col" className="nu">Abonnés</th>
                </tr>
              </thead>
              <tbody>
                {attribution.soloDays.map((d) => (
                  <tr key={d.day}>
                    <td className="text-[var(--jv-tx2)]">{frDay(d.day)}</td>
                    {d.isSolo && d.attribution ? (
                      <>
                        <td className="max-sm:whitespace-normal">
                          <span className="who">
                            <Avatar nom={d.attribution.creatorName} />
                            {d.attribution.creatorName}
                          </span>
                        </td>
                        <td className="nu">{formatViews(d.promoViews, loc)}</td>
                        <td className="nu">{dash(d.attribution.visitors, loc)}</td>
                        <td className="nu">{dash(d.attribution.signups, loc)}</td>
                        <td className="nu font-semibold">{dash(d.attribution.clients, loc)}</td>
                      </>
                    ) : (
                      <>
                        <td className="dim2">{d.creators.length} créateurs</td>
                        <td className="nu dim2">{formatViews(d.promoViews, loc)}</td>
                        <td colSpan={3} className="nu dim2">
                          non attribuable
                        </td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="jv-analytics-foot">
          Étaler les publications au lieu de grouper plusieurs vidéos le même jour
          multiplie ces jours certains, sans rien coûter.
        </p>
      </HubCard>
    </div>
  );
}
