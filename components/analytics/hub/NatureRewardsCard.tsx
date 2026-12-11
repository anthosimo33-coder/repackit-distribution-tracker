"use client";

import { cn } from "@/lib/utils";
import { formatNumber, percentSuffix } from "@/lib/format";
import { formatViews } from "@/lib/format-rate";
import {
  toDisplayAmount,
  convertedValue,
  type CurrencyContext,
} from "@/lib/currency-display";
import { natureClosestPct } from "@/lib/analytics-hub";
import { HubCard, HubCardHeader, HubNotice } from "./HubPrimitives";
import { EXPLAIN } from "./explanations";
import type { NatureRewardsData } from "./types";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * RÉCOMPENSES EN NATURE — iPhone, MacBook, voiture : elles n'ont aucun montant en
 * paie, mais elles coûtent, et jusqu'ici elles n'apparaissaient nulle part dans
 * l'économie du moteur.
 *
 * La carte sépare STRICTEMENT deux natures de chiffre, parce que les confondre
 * ferait passer une promesse lointaine pour de l'argent sorti :
 *  - DÉJÀ DÛ = palier franchi, l'objet est à livrer. C'est une DÉPENSE, et elle
 *    entre dans le coût complet du moteur (jamais dans le coût d'acquisition : un
 *    iPhone n'est pas un coût par client, c'est un engagement pris sur le volume) ;
 *  - ENGAGÉ = palier pas encore franchi. Ce n'est PAS une dépense, ça n'entre dans
 *    aucun coût — mais c'est visible, chiffré et daté par la progression.
 *
 * Les coûts sont les COÛTS RÉELS pour nous (prix d'achat négocié), jamais le prix
 * public ni la valeur perçue par la créatrice. Sans coût renseigné, la ligne
 * affiche un tiret et la carte dit où le saisir — jamais un 0, qui se lirait
 * « gratuit ».
 */

function Amount({
  label,
  value,
  hint,
  valueClass,
}: {
  label: string;
  value: string;
  hint: string;
  valueClass?: string;
}) {
  return (
    <div className="tile">
      <span className="tl">{label}</span>
      <span className={cn("tv", valueClass)}>{value}</span>
      <span className="jv-analytics-hint">{hint}</span>
    </div>
  );
}

export function NatureRewardsCard({
  data,
  fxCtx,
}: {
  data: NatureRewardsData | undefined;
  /** Devises de l'écran — les coûts réels sont saisis en devise de PAIE et
   *  s'affichent, comme tout le hub, dans celle du REVENU. */
  fxCtx: CurrencyContext;
}) {
  // Aucune récompense en nature dans aucune grille → rien à montrer.
  const loc = useIntlLocale();
  if (data === undefined || !data.hasNatureTiers) return null;

  const dueTotal = toDisplayAmount(data.dueTotal, fxCtx);
  const engagedTotal = toDisplayAmount(data.engagedTotal, fxCtx);
  const missing = data.dueMissingCost + data.engagedMissingCost;

  return (
    <HubCard>
      <HubCardHeader
        title="Récompenses en nature"
        subtitle="Un iPhone ou une voiture n'a pas de montant en paie, mais coûte. Ce qui est dû est une dépense ; ce qui est engagé ne l'est pas encore."
        info={EXPLAIN.recompensesNature}
      />

      <div className="tiles c2">
        <Amount
          label="Déjà dû"
          value={
            data.dueTotal === 0 && data.dueMissingCost > 0
              ? "—"
              : convertedValue(dueTotal, loc)
          }
          hint="paliers franchis, objets à livrer · compté dans le coût complet du moteur"
          valueClass={data.dueTotal > 0 ? "neg" : undefined}
        />
        <Amount
          label="Engagé si les paliers tombent"
          value={
            data.engagedTotal === 0 && data.engagedMissingCost > 0
              ? "—"
              : convertedValue(engagedTotal, loc)
          }
          hint="promesses en cours · ce n'est PAS une dépense, aucun coût ne le compte"
          valueClass="text-[var(--jv-tx2)]"
        />
      </div>

      {!data.anyCostConfigured ? (
        <HubNotice tone="w">
          <strong>Aucun coût réel renseigné.</strong> Les récompenses sont listées
          mais pas chiffrées : ouvrez <em>Barèmes</em>, éditez la grille, et
          remplissez « Coût réel » sur chaque palier en nature. Attendu : ce que
          l&apos;objet nous coûte vraiment (prix d&apos;achat négocié), pas son prix
          public. Tant qu&apos;il manque, le coût complet du moteur est sous-estimé.
        </HubNotice>
      ) : missing > 0 ? (
        <HubNotice tone="w">
          <strong>
            {formatNumber(missing, loc)} récompense{missing > 1 ? "s" : ""} sans coût réel
          </strong>{" "}
          — elle{missing > 1 ? "s" : ""} n&apos;entre{missing > 1 ? "nt" : ""} dans
          aucun total ci-dessus. À compléter dans <em>Barèmes</em>, sur le palier
          concerné.
        </HubNotice>
      ) : null}

      <div className="tw">
        <table className="tb">
          <thead>
            <tr>
              <th scope="col">Palier</th>
              <th scope="col">Récompense</th>
              <th scope="col" className="nu">Coût réel</th>
              <th scope="col" className="nu">Dû</th>
              <th scope="col" className="nu">Engagé</th>
              <th scope="col">La plus proche</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => {
              const pct = natureClosestPct(r.closestCumul, r.seuilVues);
              return (
                <tr key={`${r.seuilVues}|${r.libelle ?? ""}`}>
                  <td className="text-[var(--jv-tx2)]">{formatViews(r.seuilVues, loc)} vues</td>
                  <td className="font-medium">{r.libelle ?? "récompense"}</td>
                  <td className="nu">
                    {r.coutReel === null ? (
                      <span
                        className="cursor-help text-[var(--jv-warn)]"
                        title="Coût réel non renseigné : cette récompense n'entre dans aucun total. À saisir dans Barèmes."
                      >
                        —
                      </span>
                    ) : (
                      convertedValue(toDisplayAmount(r.coutReel, fxCtx), loc)
                    )}
                  </td>
                  <td className="nu">
                    {r.dueCount > 0 ? (
                      <span className="neg font-medium">{formatNumber(r.dueCount, loc)}</span>
                    ) : (
                      <span className="dim2">0</span>
                    )}
                  </td>
                  <td className="nu text-[var(--jv-tx2)]">{formatNumber(r.engagedCount, loc)}</td>
                  <td className="text-[var(--jv-tx2)]">
                    {r.closestCreatorName === null || r.closestCumul === null ? (
                      <span className="dim2">—</span>
                    ) : (
                      <span className="inline-flex items-center gap-2">
                        {r.closestCreatorName}{" "}
                        <span className="dim2">{formatViews(r.closestCumul, loc)}</span>{" "}
                        {pct !== null ? (
                          <span className="tg v">{`${formatNumber(pct, loc)}${percentSuffix(loc)}`}</span>
                        ) : null}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </HubCard>
  );
}
