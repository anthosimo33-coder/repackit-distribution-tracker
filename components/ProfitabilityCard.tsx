"use client";

import { useState } from "react";

import { useProjectQuerySafeEnVeille } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { MixedCurrencyNotice } from "@/components/MixedCurrencyNotice";
import { VentesParJourPanel } from "@/components/VentesParJourPanel";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/format-rate";
import { formatNumber } from "@/lib/format";
import { assembleRevenueAndCosts, profitabilityReport } from "@/lib/profitability";
import { cn } from "@/lib/utils";
import { AlertTriangleIcon, InfoIcon, LockIcon, TrendingUpIcon } from "lucide-react";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * "2026-07" → "juil. 2026" (fr-FR). La clé vient du serveur, déjà découpée en mois
 * EUROPE/PARIS (convex/dateFr `monthKeyParis`) : ici on ne fait que rendre une clé
 * lisible, l'UTC ne sert qu'à neutraliser le fuseau du navigateur sur un 1er du
 * mois — il ne redécoupe rien.
 */
function formatMonth(period: string): string {
  const [y, m] = period.split("-").map(Number);
  if (!y || !m) return period;
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("fr-FR", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** RPM = revenu net / 1000 vues → devise du REVENU (€). */
function formatRpm(rpm: number | null, currency: string | null, loc: string): string {
  return rpm === null ? "—" : formatMoney(rpm, currency, loc);
}

/** Marge dans la devise du revenu ; « — » si non calculable (devises non reliées). */
function formatMargin(margin: number | null, currency: string | null, loc: string): string {
  return margin === null ? "—" : formatMoney(margin, currency, loc);
}

/**
 * Une tuile `.tile` de la maquette. Le libellé et la valeur sont deux DIV
 * frères : l'e2e lit la valeur comme « le div juste après le libellé ».
 */
function Metric({
  label,
  value,
  hint,
  valueClass,
}: {
  label: string;
  value: string;
  hint?: string;
  valueClass?: string;
}) {
  return (
    <div className="tile">
      <div className="tl">{label}</div>
      <div className={cn("tv tabular-nums", valueClass)}>{value}</div>
      {hint && <div className="jv-argent-hint">{hint}</div>}
    </div>
  );
}

/**
 * Rentabilité par projet (rentabilité P3) — REVENU net Whop vs COÛT créateurs →
 * MARGE (mise en avant) + RPM business, avec un toggle « avec / sans les vues non
 * rémunérées ».
 *
 * Le toggle change UNIQUEMENT le DÉNOMINATEUR (les vues) → il recalcule les vues
 * et le RPM (dilué avec, vrai RPM sans), JAMAIS le revenu Whop ni le coût
 * (calcul dérivé côté client via lib/profitability). Rendue uniquement si le
 * projet a un mapping Whop. Cumul (cf query : mois calendaires, même moteur de
 * paie que les Paiements).
 *
 * TROIS queries, recollées ici — le revenu, et le coût en deux lots de
 * créatrices : en une seule, le calcul dépassait la limite d'exécution d'une
 * query sur Snytch (cf convex/profitability « POURQUOI TROIS MORCEAUX »). Et un
 * échec reste DANS la carte : il emportait la page Paiements entière, alors que
 * tout le reste de la page se calculait très bien.
 */
export function ProfitabilityCard() {
  const loc = useIntlLocale();
  const revenueQ = useProjectQuerySafeEnVeille(api.profitability.getProfitabilityRevenue, {});
  // Deux lots : chacun relit les publications et les assignations du projet
  // (~0,1 s fixe), un troisième ne gagnait presque plus rien (mesuré sur la
  // prod Snytch du 2026-10-20).
  const lot1Q = useProjectQuerySafeEnVeille(api.profitability.getProfitabilityCosts, { lot: 0, lots: 2 });
  const lot2Q = useProjectQuerySafeEnVeille(api.profitability.getProfitabilityCosts, { lot: 1, lots: 2 });
  // Défaut = vues RÉMUNÉRÉES seules → le VRAI RPM business. « Non rémunéré » n'est
  // pas « warmup » : un post retiré de la paie à la main en fait partie, et un post
  // warmup explicitement payé n'en fait PAS partie (cf lib/profitability ViewsSplit).
  const [includeUnpaid, setIncludeUnpaid] = useState(false);
  // Le détail : le tableau par mois (défaut), ou les ventes jour par jour à
  // côté des posts qui faisaient les vues — calculé seulement quand on l'ouvre.
  const [detail, setDetail] = useState<"mois" | "jour">("mois");

  const erreur = revenueQ.error ?? lot1Q.error ?? lot2Q.error;
  if (erreur !== null) {
    return (
      <article className="card" data-slot="card">
        <div className="jv-argent-alert a flex items-start gap-2.5">
          <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
          <div>
            <div className="font-semibold">Rentabilité indisponible pour le moment</div>
            <div className="text-[13px] opacity-90">{erreur}</div>
          </div>
        </div>
      </article>
    );
  }
  if (revenueQ.status !== "ok" || lot1Q.status !== "ok" || lot2Q.status !== "ok") {
    return <Skeleton className="h-56 w-full rounded-[28px]" />;
  }
  if (revenueQ.data === null || lot1Q.data === null || lot2Q.data === null) {
    return null;
  }
  const data = assembleRevenueAndCosts(revenueQ.data, [lot1Q.data, lot2Q.data]);

  // Deux devises : revenu Whop (data.currency, €) et paie créatrices (data.payCurrency,
  // $). Le taux effectif relie les deux pour la marge (null → marge non calculée).
  // Tout le calcul passe par `profitabilityReport` — le MÊME que l'outil MCP
  // `rentabilite` : Claude et cette carte ne peuvent pas annoncer deux marges.
  const revenueCurrency = data.currency;
  const payCurrency = data.payCurrency;
  const report = profitabilityReport(data, includeUnpaid);

  const total = report.total;
  const marginPositive = total.margin !== null && total.margin >= 0;

  return (
    <article className="card" data-slot="card">
      <MixedCurrencyNotice
        mixed={data.mixedCurrency}
        present={data.mixedCurrencyPresent}
        conversions={data.conversions}
        currency={data.currency}
        currencies={data.currenciesPresent}
      />
      <div className="ch">
        <span className="cti">
          <TrendingUpIcon className="i l" aria-hidden />
          Rentabilité — cumul
        </span>
        <div className="ca">
          <label className="jv-argent-sw">
            <Switch
              checked={includeUnpaid}
              onCheckedChange={setIncludeUnpaid}
              aria-label="Inclure les vues non facturées"
            />
            Inclure les vues non facturées
          </label>
        </div>
      </div>

      {/* Marge — chiffre central */}
      <div className="kl">
        <div className="mut">Marge</div>
        <div
          className={cn(
            "big m tabular-nums",
            total.margin === null ? "mut3" : marginPositive ? "jv-argent-pos" : "neg",
          )}
        >
          {formatMargin(total.margin, revenueCurrency, loc)}
        </div>
        <div className="mut3 text-[13.5px]">
          {total.margin === null
            ? "revenu et coût dans deux devises : renseigne un taux de change pour la marge"
            : "revenu net − coût créateurs converti"}
        </div>
      </div>

      <div className="tiles jv-argent-tiles4">
        <Metric
          label="Revenu Whop"
          value={formatMoney(total.revenueNet, revenueCurrency, loc)}
          hint="net — après frais Whop"
        />
        <Metric
          label="Coût créateurs"
          value={formatMoney(total.creatorCost, payCurrency, loc)}
          hint="fixe + CPM + bonus"
        />
        <Metric
          label={includeUnpaid ? "RPM dilué" : "RPM business"}
          value={formatRpm(total.rpm, revenueCurrency, loc)}
          hint={
            includeUnpaid
              ? "/ 1000 vues (non facturées incluses)"
              : "/ 1000 vues facturées"
          }
        />
        <Metric
          label="Vues"
          value={formatNumber(total.views, loc)}
          hint={includeUnpaid ? "toutes les vues suivies" : "facturées seulement"}
        />
      </div>

      <p className="jv-argent-note">
        <InfoIcon className="i" aria-hidden />
        <span>
          Vues FACTURÉES&nbsp;: celles réellement payées — arrêtées à J+30 après
          publication, et bornées au plafond de 150&nbsp;$/vidéo. Au-delà, une
          vidéo reste suivie mais ne coûte plus rien, donc elle ne pèse plus au
          dénominateur. Le toggle ne change que les vues (donc le RPM) — le revenu
          Whop net et le coût créateurs sont identiques dans les deux cas. Ce RPM
          se lit donc plus haut que le «&nbsp;RPM encaissé&nbsp;» de l&apos;onglet
          Pays, qui divise le MÊME revenu par toutes les vues de promo, payées ou
          non&nbsp;: ici on mesure ce que rapporte une vue ACHETÉE, là-bas ce que
          rapporte une audience. Les deux ne se comparent pas.
        </span>
      </p>

      <p className="jv-argent-note">
        <LockIcon className="i" aria-hidden />
        <span>
          Un mois cadenassé est FIGÉ&nbsp;: plus aucune de ses vidéos ne peut
          bouger, soit parce que son cycle a été réglé (l&apos;assiette est celle
          du jour du versement), soit parce que sa fenêtre de paie est close. Son
          coût et son RPM sont définitifs. Les autres mois continuent de vivre —
          une vidéo est rémunérée jusqu&apos;à J+30 après sa publication, si bien
          qu&apos;un mois tout juste clos gagne encore des vues facturées pendant
          que son revenu, lui, est arrêté au 31. Deux mois ne se comparent
          qu&apos;une fois cadenassés tous les deux.
        </span>
      </p>

      <div role="group" aria-label="Détail" className="seg jv-argent-seg self-start">
        {(["mois", "jour"] as const).map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={detail === d}
            onClick={() => setDetail(d)}
          >
            {d === "mois" ? "Par mois" : "Par jour"}
          </button>
        ))}
      </div>

        {detail === "jour" && <VentesParJourPanel />}

        {detail === "mois" && data.months.length > 0 && (
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">Mois</th>
                  <th scope="col" className="nu">Revenu net</th>
                  <th scope="col" className="nu">Coût</th>
                  <th scope="col" className="nu">Marge</th>
                  <th scope="col" className="nu">Vues</th>
                  <th scope="col" className="nu">RPM</th>
                </tr>
              </thead>
              <tbody>
                {report.months.map((m) => {
                  const row = m.metrics;
                  return (
                    <tr key={m.period}>
                      <td>
                        <span className="inline-flex items-center gap-1.5">
                          {formatMonth(m.period)}
                          {m.settled && (
                            // `title` plutôt qu'un `aria-label` sur l'icône : il
                            // sert AUSSI de sélecteur e2e stable (getByTitle) et
                            // n'ajoute pas un nom accessible à la cellule, ce qui
                            // ferait matcher la ligne sur « réglé ».
                            <span
                              title="Mois figé : plus aucune de ses vidéos ne peut bouger — cycles réglés, ou fenêtre de paie close. Coût et vues facturées sont définitifs."
                              className="inline-flex"
                            >
                              <LockIcon className="size-3.5 shrink-0 text-[var(--jv-tx3)]" />
                            </span>
                          )}
                        </span>
                      </td>
                      <td className="nu tabular-nums">
                        {formatMoney(row.revenueNet, revenueCurrency, loc)}
                      </td>
                      <td className="nu tabular-nums mut">
                        {formatMoney(row.creatorCost, payCurrency, loc)}
                      </td>
                      <td
                        className={cn(
                          "nu font-medium tabular-nums",
                          row.margin === null ? "dim2" : row.margin >= 0 ? "jv-argent-pos" : "neg",
                        )}
                      >
                        {formatMargin(row.margin, revenueCurrency, loc)}
                      </td>
                      <td className="nu tabular-nums mut">
                        {formatNumber(row.views, loc)}
                      </td>
                      <td className="nu tabular-nums">
                        {formatRpm(row.rpm, revenueCurrency, loc)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
    </article>
  );
}
