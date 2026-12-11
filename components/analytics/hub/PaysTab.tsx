"use client";

import { useMemo, useRef, useState } from "react";
import { ChevronDownIcon, Clock3Icon } from "lucide-react";
import { cn } from "@/lib/utils";
import { HubCard, HubCardHeader, HubNotice, dash, HUB_TABLE_MOBILE } from "./HubPrimitives";
import { classeDrapeau } from "./marketVerdictUi";
import { EXPLAIN } from "./explanations";
import { formatNumber } from "@/lib/format";
import { formatMoney } from "@/lib/format-rate";
import {
  convertedValue,
  rateNote,
  toDisplayAmount,
  type CurrencyContext,
} from "@/lib/currency-display";
import { isoCountryLabel } from "@/lib/country-name";
import { countryFlag } from "@/lib/countries";
import { formatDateFr } from "@/convex/dateFr";
import type {
  MarketRow,
  MarketTrendPoint,
  PlanCountryCell,
} from "@/convex/marketPnl";
import {
  countryTrafficRows,
  shareGap,
  MIN_COUNTRY_SAMPLE,
} from "@/lib/country-traffic";
import { pct, pctFromFraction } from "@/lib/percent";
import {
  deriverMarches,
  lignesEtTotaux,
  serieMensuelle,
  stepsOf,
  type FunnelSegments,
} from "@/convex/marketDerive";
import { MarketComposer } from "./MarketComposer";
import { MarketQuadrant } from "./MarketQuadrant";
import { MarketPayback } from "./MarketPayback";
import { MarketValueCurve } from "./MarketValueCurve";
import { MarketDetailSheet } from "./MarketDetailSheet";
import type { MarketGroup } from "@/convex/marketGroups";
import { MarketDecisionBoard, type DecidedMarket } from "./MarketDecisionBoard";
import { MarketRoiTable } from "./MarketRoiTable";
import { MarketRpmPlot } from "./MarketRpmPlot";
import { useIntlLocale } from "@/lib/use-intl-locale";

/**
 * ONGLET PAYS — ce qu'un marché coûte en créatrices, contre ce qu'il rapporte.
 *
 * ⚠️ DEUX NOTIONS DE PAYS SUR LA MÊME LIGNE, et c'est délibéré : le coût vient
 * du MARCHÉ VISÉ par le compte, le revenu du pays de FACTURATION du client. La
 * ligne les met face à face parce que c'est la décision qu'on prend
 * (« j'investis ici, ça rapporte ça »), pas parce que ce sont les mêmes gens —
 * le pied de carte le dit, et aucune colonne ne divise l'un par l'autre.
 *
 * Le coût est en devise de PAIE : il passe donc par `lib/currency-display`,
 * seule voie autorisée (cf la garde lib/currency-hardcode.test.ts). Poser un
 * coût en dollars à côté d'un revenu en euros a déjà fait lire une marge fausse
 * en prod.
 */

export type MarketPnl = {
  whopConfigured: boolean;
  payCurrency: string | null;
  revenueCurrency: string | null;
  fxRateToRevenue: number | null;
  rows: MarketRow[];
  planCells: PlanCountryCell[];
  trend: MarketTrendPoint[];
  collection: {
    lastAt: number | null;
    fresh: number;
    total: number;
    failing: number;
  };
};



/**
 * Libellé d'un marché : drapeau + nom, ou la ligne « hors marché ».
 *
 * La prop s'appelle `code` et non `country` À DESSEIN : la garde de
 * lib/country-name.test.ts cherche un champ `country` rendu en JSX, et sa
 * détection attrape aussi une déstructuration. Renommer ici coûte un mot ;
 * assouplir la garde lui coûterait ses dents.
 */
function MarketLabel({ code }: { code: string | null }) {
  if (code === null) {
    return <span className="text-[var(--jv-tx3)]">Aucun pays défini</span>;
  }
  // Le drapeau DESSINÉ de la maquette quand il existe, l'emoji sinon.
  const dessin = classeDrapeau(code);
  const flag = dessin ? null : countryFlag(code);
  return (
    <span className="flex items-center gap-2.5">
      {dessin ? <span className={dessin} aria-hidden="true" /> : null}
      {flag ? (
        <span className="jv-analytics-pays-emo" aria-hidden>
          {flag}
        </span>
      ) : null}
      {isoCountryLabel(code)}
    </span>
  );
}




export function PaysTab({
  pnl,
  traffic,
  groups,
  error,
}: {
  pnl: MarketPnl | undefined;
  /** Funnel par pays attribué PAR PERSONNE (cf QUERIES.countryPersons). */
  traffic?: FunnelSegments;
  /** Les marchés composés du projet. `undefined` tant que la query charge. */
  groups?: MarketGroup[];
  /** Message d'échec de lecture — un tiret muet se lirait « pas de données ». */
  error?: string | null;
}) {
  /**
   * PAR PAYS ou PAR MARCHÉ. La maille vit dans l'écran et non en base : c'est
   * une façon de regarder, pas une décision d'équipe. Les marchés composés, eux,
   * sont partagés — c'est la distinction entre ce qu'on compose et ce qu'on
   * consulte.
   */
  const loc = useIntlLocale();
  const [maille, setMaille] = useState<"pays" | "marche">("marche");
  /**
   * LE MARCHÉ OUVERT, partagé par les trois vues. Une seule sélection pour le
   * quadrant, le remboursement, la courbe et le tableau : cliquer une bulle
   * souligne la même ligne ailleurs, et ouvre le même tiroir.
   */
  const [ouvert, setOuvert] = useState<string | null>(null);
  /** Ligne DÉPLIÉE du tableau de décision (créatrices, entonnoir, plans). */
  const [deplie, setDeplie] = useState<string | null>(null);
  /** Analyse détaillée (valeur, survie, trafic, plans, mois) : repliée par défaut. */
  const [analyse, setAnalyse] = useState(false);
  const tableau = useRef<HTMLDivElement>(null);
  const ouvrirLigne = (key: string) => {
    setDeplie(key);
    tableau.current?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
      block: "start",
    });
  };
  const ctx: CurrencyContext = {
    payCurrency: pnl?.payCurrency,
    revenueCurrency: pnl?.revenueCurrency,
    fxRateToRevenue: pnl?.fxRateToRevenue,
  };
  const argent = (n: number | null) => convertedValue(toDisplayAmount(n, ctx), loc);

  /**
   * Marge = revenu − coût, en devise d'AFFICHAGE. Elle n'existe que si le coût
   * a pu être converti : sans taux réglé, soustraire des dollars à des euros
   * produirait un nombre qui ne veut rien dire. `null` ⇒ tiret.
   */
  // Lignes par pays, totaux, marchés et série : convex/marketDerive — les MÊMES
  // fonctions que l'outil MCP `marches`. L'écran n'en garde que l'affichage.
  const { totalCost, totalRevenue, totalMarge } = useMemo(() => lignesEtTotaux(pnl), [pnl]);

  /**
   * LES MARCHÉS DÉRIVÉS — un par pays, ou un par marché composé.
   *
   * La PARTITION (`lib/market-groups`) dit quels pays vont ensemble ;
   * l'AGRÉGATION (`lib/market-aggregate`) somme puis divise une fois. Les deux
   * sont séparées exprès : on peut tester la partition sans fabriquer de
   * chiffres, et l'agrégation sans fabriquer de marchés.
   *
   * Un pays seul et un marché de cinq pays passent par la MÊME dérivation, donc
   * par les mêmes seuils d'effectif. C'est ce qui garantit qu'une valeur affichée
   * pour « Balkans » obéit aux mêmes règles que celle affichée pour la France.
   */
  const marches: DecidedMarket[] = useMemo(
    () =>
      deriverMarches({
        pnl,
        traffic,
        groups: (groups ?? []).map((g) => ({ id: g._id as string, nom: g.name, pays: g.countries })),
        maille,
        libellePays: isoCountryLabel,
        libelleHorsMarche: "Aucun pays défini",
      }),
    [pnl, traffic, groups, maille],
  );

  /**
   * Les pays PRÉSENTS dans les données, pour le composeur. On ne propose pas un
   * pays dont aucune ligne ne parle : composer « Slovénie » alors qu'elle n'a ni
   * coût ni client fabriquerait un marché qui ne s'affiche jamais.
   */
  const paysConnus = useMemo(
    () =>
      (pnl?.rows ?? [])
        .map((r) => r.country)
        .filter((c): c is string => c !== null)
        .sort((a, b) => isoCountryLabel(a).localeCompare(isoCountryLabel(b), "fr")),
    [pnl],
  );


  // Une lecture qui ÉCHOUE et une absence de données se corrigent très
  // différemment : l'écran ne doit pas les afficher pareil.
  if (error) {
    return (
      <HubNotice tone="r">
        La rentabilité par marché n&apos;a pas pu être lue. {error}
      </HubNotice>
    );
  }
  if (pnl === undefined) {
    return (
      <div className="card" aria-busy="true">
        <span className="jv-analytics-wait">Chargement…</span>
        <div className="tiles c4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="jv-analytics-sk h-24" aria-hidden="true" />
          ))}
        </div>
      </div>
    );
  }

  const lignesTrafic = countryTrafficRows(stepsOf(traffic));


  /**
   * La série, agrégée TOUS MARCHÉS : la question du mois est « est-ce que ça
   * s'améliore », pas « où ». Le détail par pays existe déjà au-dessus, et
   * vingt courbes côte à côte ne se lisent pas.
   *
   * L'écart n'est calculé que si le coût a pu être converti — sinon on
   * soustrairait des dollars à des euros.
   */
  const mois = serieMensuelle(pnl);
  const c = pnl.collection;
  const fraicheur = c.total > 0 ? c.fresh / c.total : null;

  return (
    <div className="flex flex-col gap-4">
      {/* ── La fraîcheur du relevé conditionne la colonne coût ───────────────
          Le CPM d'une vidéo court tant que le relevé lui ajoute des vues : un
          coût non mesuré se lit sinon comme un coût faible. Dit ICI, avant les
          chiffres, et pas en note de bas de page. */}
      <HubNotice tone="w" icon={Clock3Icon}>
        <strong>Relevé de vues</strong>{" "}
        <span>
          {c.lastAt === null
            ? "jamais effectué"
            : `dernier passage le ${formatDateFr(c.lastAt)}`}
        </span>
        {fraicheur !== null ? (
          <span>
            {" "}
            · <strong className="tabular-nums">{pct(Math.round(fraicheur * 100), loc)}</strong>{" "}
            des {formatNumber(c.total, loc)} vidéos de la période mesurées à moins
            de 48 h
          </span>
        ) : null}
        {c.failing > 0 ? (
          <span>
            {" "}
            · <strong className="tabular-nums">{formatNumber(c.failing, loc)}</strong>{" "}
            en échec de relevé
          </span>
        ) : null}
      </HubNotice>

      <MarketDecisionBoard
        marches={marches}
        devise={pnl.revenueCurrency}
        onOpen={ouvrirLigne}
      />

      <div ref={tableau} className="scroll-mt-4">
        <HubCard>
          <HubCardHeader
            title="Marché par marché"
            subtitle="Clique un marché : ses créateurs, son entonnoir et les plans vendus."
          />
          <MarketComposer
            groups={groups ?? []}
            countries={paysConnus}
            maille={maille}
            onMaille={setMaille}
          />
          <MarketRoiTable
            marches={marches}
            devise={pnl.revenueCurrency}
            ctx={ctx}
            ouvert={deplie}
            onToggle={(k) => setDeplie((d) => (d === k ? null : k))}
            onDetail={setOuvert}
          />
          <p className="jv-analytics-foot">
            Vues et coûts sur les posts <strong>promo</strong> uniquement, montants
            convertis en euros au taux du projet. Le <strong>coût</strong> suit le
            marché visé par le compte du créateur, le <strong>revenu</strong>{" "}
            le pays de facturation du client : les marchés composés rapprochent les
            deux. La valeur à 30 jours porte sur tous les clients du marché, pas
            seulement ceux de la période.
          </p>
        </HubCard>
      </div>

      <HubCard>
        <HubCardHeader
          title="Ce que coûtent 1 000 vues, ce qu'elles valent"
          subtitle="Chaque bulle est un marché. Clique pour ouvrir sa ligne."
          info={EXPLAIN.marcheRpmAcquisition}
        />
        <MarketRpmPlot
          marches={marches}
          devise={pnl.revenueCurrency}
          onSelect={ouvrirLigne}
        />
      </HubCard>

      <div className="flex flex-col gap-4">
        <button
          type="button"
          onClick={() => setAnalyse((a) => !a)}
          aria-expanded={analyse}
          className="card jv-analytics-pays-toggle"
        >
          <span className="flex min-w-0 flex-col gap-1.5">
            <span className="cti">Analyse détaillée</span>
            <span className="jv-analytics-sub">
              Marge, valeur d&apos;un client dans le temps, remboursement, trafic par
              pays, plans vendus, évolution mensuelle.
            </span>
          </span>
          <span className="ib sm" aria-hidden="true">
            <ChevronDownIcon
              className={cn(
                "size-4 transition-transform motion-reduce:transition-none",
                analyse && "rotate-180",
              )}
            />
          </span>
        </button>
        {analyse ? (
          <div className="flex flex-col gap-4">
            <HubCard>
              <div className="tiles">
                <div className="tile">
                  <span className="tl">Revenu net encaissé</span>
                  <span className="tv text-[26px]">
                    {pnl.whopConfigured
                      ? formatMoney(totalRevenue, pnl.revenueCurrency ?? undefined, loc)
                      : "—"}
                  </span>
                  <span className="jv-analytics-hint">
                    {pnl.whopConfigured
                      ? "Pays de facturation du client"
                      : "Whop n'est pas configuré sur ce projet"}
                  </span>
                </div>
                <div className="tile">
                  <span className="tl">Coût créateurs</span>
                  <span className="tv text-[26px]">{argent(totalCost)}</span>
                  <span className="jv-analytics-hint">
                    Plancher — les vues courent encore. {rateNote(ctx, loc)}
                  </span>
                </div>
                <div className="tile">
                  <span className="tl">Marge</span>
                  <span
                    className={cn(
                      "tv text-[26px]",
                      totalMarge !== null && (totalMarge < 0 ? "neg" : "pos"),
                    )}
                  >
                    {totalMarge === null
                      ? "—"
                      : formatMoney(totalMarge, pnl.revenueCurrency ?? undefined, loc)}
                  </span>
                  <span className="jv-analytics-hint">
                    Paliers et primes de défi compris
                  </span>
                </div>
              </div>
            </HubCard>

            <div className="row">
              <HubCard style={{ flex: "1.15 1 420px" }}>
                <HubCardHeader
                  title="Ce qu'un client coûte, ce qu'il rapporte"
                  subtitle="Chaque bulle est un marché, sa taille ses clients. Clique pour ouvrir son détail."
                  info={EXPLAIN.marcheQuadrant}
                />
                <MarketQuadrant
                  marches={marches}
                  devise={pnl.revenueCurrency}
                  selection={ouvert}
                  onSelect={setOuvert}
                />
              </HubCard>

              <HubCard style={{ flex: "1 1 360px" }}>
                <HubCardHeader
                  title="Remboursé en combien de temps"
                  subtitle="Jours avant que la valeur d'un client rattrape son coût d'acquisition."
                  info={EXPLAIN.marcheRemboursement}
                />
                <MarketPayback
                  marches={marches}
                  selection={ouvert}
                  onSelect={setOuvert}
                />
              </HubCard>
            </div>

            <HubCard>
              <HubCardHeader
                title="La valeur d'un client, jour après jour"
                subtitle="Trait plein : ce qu'il a rapporté. Pointillé : ce qu'il a coûté à acquérir."
                info={EXPLAIN.marcheCourbe}
              />
              <MarketValueCurve
                marches={marches}
                devise={pnl.revenueCurrency}
                selection={ouvert}
                onSelect={setOuvert}
              />
            </HubCard>

            {/* ── TRAFIC ET CONVERSION — une seule source, des personnes ──────────
                Le taux est calculé DANS PostHog, sur les mêmes personnes des deux
                bouts (cf QUERIES.countryPersons). Les parts servent la comparaison
                qui, elle, ne divise jamais deux populations l'une par l'autre. */}
            {lignesTrafic.length > 0 ? (
              <HubCard>
                <HubCardHeader
                  title="D'où vient le trafic, et ce qu'il devient"
                  subtitle="Pays de connexion du visiteur. Une personne est rattachée au pays de ses visites, et ses achats lui sont comptés d'où qu'ils partent."
                />
                <div className="tw">
                  <table className={cn("tb", HUB_TABLE_MOBILE)}>
                    <thead>
                      <tr>
                        <th>Pays de connexion</th>
                        <th className="nu">Visiteurs</th>
                        <th className="nu">Paywall</th>
                        <th className="nu">Checkouts</th>
                        <th className="nu">Clients</th>
                        <th className="nu">Conversion</th>
                        <th className="nu">Part checkouts → clients</th>
                      </tr>
                    </thead>
                    <tbody>
                      {lignesTrafic.map((r) => {
                        const ecart = shareGap(r);
                        return (
                          <tr key={r.country}>
                            <td className="font-medium">
                              <MarketLabel
                                code={r.country === "(inconnu)" ? null : r.country}
                              />
                            </td>
                            <td className="nu">{formatNumber(r.visitors, loc)}</td>
                            <td className="nu">{formatNumber(r.paywall, loc)}</td>
                            <td className="nu">{formatNumber(r.checkouts, loc)}</td>
                            <td className="nu">{formatNumber(r.clients, loc)}</td>
                            <td className="nu font-semibold">
                              {pctFromFraction(r.conversion, loc)}
                            </td>
                            <td className="nu">
                              <span className="text-[var(--jv-tx2)]">
                                {pctFromFraction(r.checkoutShare, loc)} →{" "}
                                {pctFromFraction(r.clientShare, loc)}
                              </span>
                              {ecart !== null ? (
                                <span
                                  className={cn(
                                    "ml-2 font-medium",
                                    ecart < 0 ? "neg" : "pos",
                                  )}
                                >
                                  {/* POINTS, jamais « % » : l'écart entre deux
                                      parts se compte en points. Écrire « 13 % » là
                                      où il y a 13 POINTS est le glissement d'unité
                                      que ce dépôt paie cher (cf lib/pct-units). */}
                                  {ecart > 0 ? "+" : "−"}
                                  {formatNumber(
                                    Math.round(Math.abs(ecart) * 1000) / 10, loc,
                                  )}{" "}
                                  pts
                                </span>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="jv-analytics-foot">
                  La conversion ne s&apos;affiche qu&apos;au-delà de{" "}
                  {MIN_COUNTRY_SAMPLE} visiteurs. La colonne de droite compare la
                  place d&apos;un pays dans les checkouts à sa place dans les
                  clients : un écart négatif dit que son trafic se transforme moins
                  bien que son volume ne le laissait attendre. Ces visiteurs ne sont
                  pas les clients du tableau ci-dessus — l&apos;un compte des
                  connexions, l&apos;autre des adresses de facturation.
                </p>
              </HubCard>
            ) : null}

            {/* ── QUEL PLAN PASSE, ET OÙ ──────────────────────────────────────────
                Entièrement côté Whop : plan et pays y sont complets. Le « taux de
                réussite » est le seul taux mesurable sans croiser deux sources — il
                compare des tentatives de paiement à des encaissements. */}
            {pnl.planCells.length > 0 ? (
              <HubCard>
                <HubCardHeader
                  title="Quel plan passe, et où"
                  subtitle="Paiements encaissés et part des tentatives qui aboutissent. Du moins cher au plus cher."
                />
                <div className="tw">
                  <table className={cn("tb", HUB_TABLE_MOBILE)}>
                    <thead>
                      <tr>
                        <th>Plan</th>
                        <th>Pays</th>
                        <th className="nu">Clients</th>
                        <th className="nu">Encaissés</th>
                        <th className="nu">Réussite</th>
                        <th className="nu">Revenu net</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pnl.planCells.map((c) => {
                        const reussite =
                          c.attempts > 0 ? c.paid / c.attempts : null;
                        return (
                          <tr key={`${c.planId}|${c.country ?? ""}`}>
                            <td>
                              <span className="font-semibold">
                                {formatMoney(
                                  c.price,
                                  pnl.revenueCurrency ?? undefined, loc,
                                )}
                              </span>
                              {/* Le slug vient de l'agrégat A/B ; Whop n'expose
                                  aucun libellé. Absent ⇒ l'identifiant, jamais un
                                  nom inventé. */}
                              <span className="ml-2 text-[13.5px] text-[var(--jv-tx3)]">
                                {c.planLabel ?? c.planId}
                              </span>
                            </td>
                            <td className="font-medium">
                              <MarketLabel code={c.country} />
                            </td>
                            <td className="nu">{formatNumber(c.clients, loc)}</td>
                            <td className="nu">{formatNumber(c.paid, loc)}</td>
                            <td
                              className={cn(
                                "nu font-semibold",
                                reussite !== null &&
                                  reussite < 0.6 &&
                                  "text-[var(--jv-warn)]",
                              )}
                            >
                              {pctFromFraction(reussite, loc)}
                            </td>
                            <td className="nu">
                              {formatMoney(c.net, pnl.revenueCurrency ?? undefined, loc)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="jv-analytics-foot">
                  Le plan qu&apos;une personne peut acheter dépend de son bras de
                  test A/B : une répartition par pays mélange donc la préférence et
                  le tirage. Le taux de réussite, lui, se lit sans cette réserve —
                  il porte sur des gens qui ont déjà choisi.
                </p>
              </HubCard>
            ) : null}

            {/* ── UN MARCHÉ DANS LE TEMPS ─────────────────────────────────────────
                Deux colonnes côte à côte, JAMAIS un ratio mensuel : le retour arrive
                après la dépense (une vidéo d'août encaisse en septembre) et le CPM
                d'une vidéo récente n'a pas fini de courir. */}
            {mois.length > 0 ? (
              <HubCard>
                <HubCardHeader
                  title="Un marché dans le temps"
                  subtitle="Coût des vidéos publiées le mois, contre revenu encaissé le mois. Tous marchés confondus."
                />
                <div className="tw">
                  <table className={cn("tb", HUB_TABLE_MOBILE)}>
                    <thead>
                      <tr>
                        <th>Mois</th>
                        <th className="nu">Coût</th>
                        <th className="nu">Revenu net</th>
                        <th className="nu">Écart</th>
                      </tr>
                    </thead>
                    <tbody>
                      {mois.map((m) => (
                        <tr key={m.month}>
                          <td className="font-medium">{m.month}</td>
                          <td className="nu">{argent(m.cost)}</td>
                          <td className="nu">
                            {formatMoney(
                              m.revenueNet,
                              pnl.revenueCurrency ?? undefined, loc,
                            )}
                          </td>
                          <td
                            className={cn(
                              "nu font-semibold",
                              m.ecart !== null && (m.ecart < 0 ? "neg" : "pos"),
                            )}
                          >
                            {dash(m.ecart, (n) =>
                              formatMoney(n, pnl.revenueCurrency ?? undefined, loc),
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="jv-analytics-foot">
                  L&apos;écart d&apos;un mois n&apos;est pas sa rentabilité : une
                  vidéo publiée en août encaisse encore en septembre, et son CPM
                  continue de courir tant que le relevé lui ajoute des vues. Le mois
                  en cours est un plancher, jamais un solde.
                </p>
              </HubCard>
            ) : null}
          </div>
        ) : null}
      </div>
      <MarketDetailSheet
        marche={marches.find((m) => m.key === ouvert) ?? null}
        ctx={ctx}
        devise={pnl.revenueCurrency}
        onClose={() => setOuvert(null)}
      />
    </div>
  );
}