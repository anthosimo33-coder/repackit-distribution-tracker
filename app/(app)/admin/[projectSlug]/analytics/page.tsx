"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import {
  useProjectQuerySafeEnVeille,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { convexErrorMessage } from "@/lib/convex-error";
import { Loader2Icon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { useProject } from "@/components/project/ProjectProvider";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { PaysTab } from "@/components/analytics/hub/PaysTab";
import { windowToMs } from "@/lib/market-window";
import { PeriodPicker } from "@/components/analytics/hub/PeriodPicker";
import {
  clampWindow,
  dataRangeOf,
  parisDayKey,
  presetWindow,
  type AnalyticsWindow,
} from "@/lib/analytics-window";
import {
  attributionDaily,
  windowedAttribution,
} from "@/lib/attribution-window";
import { useWindowedAnalytics } from "@/components/analytics/hub/useWindowedAnalytics";
import { fenetreUnitaire } from "@/convex/unitEconomics";
import { OverviewTab } from "@/components/analytics/hub/OverviewTab";
import { ParcoursTab } from "@/components/analytics/hub/ParcoursTab";
import { AcquisitionTab } from "@/components/analytics/hub/AcquisitionTab";
import { SanteProduitTab } from "@/components/analytics/hub/SanteProduitTab";
import { OffresTab } from "@/components/analytics/hub/OffresTab";
import { FiabiliteTab } from "@/components/analytics/hub/FiabiliteTab";
import { RetentionTab } from "@/components/analytics/hub/RetentionTab";
import {
  HubEmptyState,
  HubNotice,
  InfoDot,
  LastSyncIndicator,
  SyncFailureNotice,
} from "@/components/analytics/hub/HubPrimitives";
import { SyncOrbCard } from "@/components/analytics/hub/OverviewMaquette";
import { useVuesGagnees } from "@/components/analytics/hub/useVuesGagnees";
import { PermissionGate } from "@/components/project/PermissionGate";
import { syncStatus } from "@/convex/posthogSyncStatus";

/**
 * HUB ANALYTICS (ADMIN) — données PRODUIT, distinct des surfaces créateurs.
 * Structure en 6 onglets (maquette v3) : Vue d'ensemble, Parcours, Acquisition,
 * Santé produit, Offres & tests, Fiabilité. Chaque carte AFFICHE les agrégats de
 * la phase A ; elle ne calcule pas. Jamais un 0 trompeur — un tiret et la raison.
 */

/** « 2026-12-09 » → « 9 décembre » (jour civil de Paris, formaté en UTC). */
function jourMois(jour: string, loc: string): string {
  return new Date(`${jour}T12:00:00Z`).toLocaleDateString(loc, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
}

/** Squelette de la page tant que l'agrégat produit n'est pas arrivé : la
 *  silhouette des deux premiers rangs de la Vue d'ensemble. */
function SqueletteHub({ label }: { label: string }) {
  return (
    <div className="flex flex-col gap-4" aria-busy="true" aria-label={label}>
      <div className="jv-analytics-sk h-11 w-[min(100%,620px)] rounded-full" />
      <div className="row">
        <div className="card" style={{ flex: "2 1 600px", height: 470 }}>
          <div className="jv-analytics-sk h-full w-full" />
        </div>
        <div className="card" style={{ flex: "1 1 340px", height: 470 }}>
          <div className="jv-analytics-sk h-full w-full" />
        </div>
      </div>
    </div>
  );
}

function AnalyticsPageContenu() {
  const t = useTranslations("admin.analytics.Refonte.page");
  const loc = useIntlLocale();
  const { project } = useProject();
  // Onglet ouvert : contrôlé, pour que les liens des cartes de la Vue
  // d'ensemble (« Détail », « Voir l'acquisition »…) ouvrent le bon onglet.
  const [onglet, setOnglet] = useState("overview");
  const ouvrirOnglet = (v: string) => {
    setOnglet(v);
    document
      .getElementById("jv-analytics-onglets")
      ?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  // ── NEUF AGRÉGATS INDÉPENDANTS, NEUF SORTS INDÉPENDANTS ───────────────────
  // `useProjectQuery` LANCE quand une query échoue, et React démonte alors tout
  // l'arbre : le 2026-09-08, `getReliability` a échoué cinq fois d'affilée en
  // production et les SIX onglets disparaissaient avec — un écran noir pour un
  // agrégat manquant sur neuf. La variante `Safe` rend l'échec sous forme de
  // valeur (cf useProjectQuerySafe) : la page se rend, l'agrégat absent est
  // NOMMÉ, et le reste continue de servir.
  //
  // ── EN VEILLE, ET SEULEMENT SUR LES ONGLETS QUI LES AFFICHENT ─────────────
  // Chaque agrégat lit des tables entières, et chaque écriture dans ces tables
  // le relance tant qu'il est abonné : le 25/11, un hub resté ouvert a fait
  // ~800 exécutions de chaque query (getReliability 7,7 Gio). Un agrégat ne
  // tourne donc que si un onglet qui l'affiche est ouvert (`sur(...)`), et tout
  // s'arrête quand l'onglet du navigateur est caché depuis une minute (cf
  // useProjectQuerySafeEnVeille). La valeur déjà lue reste affichée au retour.
  // ⚠️ Un onglet qui se met à lire un agrégat doit être ajouté à sa liste.
  const sur = (...onglets: string[]) => ({ actif: onglets.includes(onglet) });
  // L'agrégat produit porte la structure de la page : tous les onglets.
  const analyticsQ = useProjectQuerySafeEnVeille(api.posthogSync.getProductAnalytics, {});
  const attributionQ = useProjectQuerySafeEnVeille(
    api.analyticsHub.getAttribution,
    {},
    sur("overview", "acquisition", "offres", "retention"),
  );
  const revenueQ = useProjectQuerySafeEnVeille(
    api.analyticsHub.getRevenueBreakdown,
    {},
    sur("overview", "acquisition", "offres"),
  );
  const reliabilityQ = useProjectQuerySafeEnVeille(
    api.analyticsHub.getReliability,
    {},
    sur("overview", "parcours", "fiabilite"),
  );
  const viewCountersQ = useProjectQuerySafeEnVeille(
    api.analyticsHub.getViewCounters,
    {},
    sur("overview", "acquisition"),
  );
  const natureRewardsQ = useProjectQuerySafeEnVeille(
    api.analyticsHub.getNatureRewards,
    {},
    sur("acquisition"),
  );
  const dayDetailQ = useProjectQuerySafeEnVeille(
    api.analyticsHub.getDayDetail,
    {},
    sur("overview"),
  );
  const billingQ = useProjectQuerySafeEnVeille(
    api.analyticsHub.getBillingCountries,
    {},
    sur("parcours"),
  );
  /**
   * Les agrégats qui ont ÉCHOUÉ, nommés. Sans cette liste, la page se rendrait
   * avec des tirets partout et on croirait à une absence de données — alors que
   * la donnée existe et que c'est la lecture qui n'a pas abouti. Les deux se
   * corrigent très différemment.
   */
  const agregatsEnEchec = [
    ["Produit (PostHog)", analyticsQ] as const,
    ["Acquisition", attributionQ] as const,
    ["Revenu", revenueQ] as const,
    ["Fiabilité", reliabilityQ] as const,
    ["Compteurs de vues", viewCountersQ] as const,
    ["Récompenses en nature", natureRewardsQ] as const,
    ["Détail par jour", dayDetailQ] as const,
    ["Pays de facturation", billingQ] as const,
  ].filter(([, q]) => q.status === "error");
  const analytics = analyticsQ.data;
  // Cause et âge réel des chiffres quand la dernière synchro PostHog a échoué :
  // l'en-tête et le bandeau lisent le même état.
  const syncState = useMemo(
    () =>
      analytics?.configured
        ? syncStatus(analytics.errors, analytics.aggregateCount)
        : undefined,
    [analytics],
  );
  const attribution = attributionQ.data;
  const revenue = revenueQ.data;
  const reliability = reliabilityQ.data;
  const viewCounters = viewCountersQ.data;
  const natureRewards = natureRewardsQ.data;
  const dayDetail = dayDetailQ.data;
  const billing = billingQ.data;
  const requestSync = useProjectMutation(api.posthogSync.requestPosthogSync);
  const [syncing, setSyncing] = useState(false);
  const [now] = useState(() => Date.now());
  const dataRange = useMemo(
    () =>
      dataRangeOf(
        (analytics?.overview.daily ?? []).map((d) => parisDayKey(d.ts)),
      ),
    [analytics],
  );
  // Fenêtre d'analyse : bornes de JOURS Europe/Paris, inclusives. `choix` est ce
  // que l'utilisateur a pris dans le sélecteur (préréglage ou dates libres) ;
  // tant qu'il n'a rien choisi, la fenêtre vaut les 30 DERNIERS JOURS de données.
  // Pourquoi 30 et non « tout » : les verdicts de l'onglet Pays et les taux de
  // conversion ont besoin d'assez de volume, et « tout » mélange des périodes
  // que des changements d'offre ont rendues incomparables. `null` tant que la
  // série quotidienne n'est pas chargée — on n'invente pas de fenêtre.
  const [choix, setWindow] = useState<AnalyticsWindow | null>(null);
  const window = useMemo(
    () => choix ?? (dataRange ? presetWindow("30d", dataRange) : null),
    [choix, dataRange],
  );
  // Rétention : la période réduit les clients à leur COHORTE D'ACQUISITION,
  // côté serveur. C'est une requête Convex (notre base), pas PostHog : elle est
  // réactive et coûte une lecture, aucune latence à masquer.
  const churnQ = useProjectQuerySafeEnVeille(
    api.analyticsHub.getChurn,
    window ? { from: window.from, to: window.to } : {},
    sur("retention"),
  );
  const churn = churnQ.data;
  // L'attribution FENÊTRÉE, dérivée UNE fois pour tous les onglets qui la lisent
  // (Acquisition, Rétention). Sans ce point unique, chaque onglet referait le
  // filtrage à sa façon — et deux écrans finiraient par montrer deux coûts pour
  // la même période, ce que le hub et l'écran Paiements ont déjà fait pour le
  // revenu Whop.
  const windowedAttr = useMemo(() => {
    if (!attribution) return undefined;
    const w = clampWindow(
      window ?? { from: "0000-01-01", to: "9999-12-31" },
      dataRangeOf((analytics?.overview.daily ?? []).map((d) => parisDayKey(d.ts))),
    );
    const daily = attributionDaily(analytics?.overview.daily ?? []);
    const win = windowedAttribution(
      attribution.rows,
      attribution.costs.promoBonusByDay,
      daily,
      w,
    );
    return {
      ...attribution,
      // La fenêtre VOYAGE avec les coûts qu'elle a filtrés. Sans elle, un écran
      // qui divise ces coûts par un dénominateur non fenêtré produit un chiffre
      // faux que rien ne peut détecter — c'est ce qui est arrivé au coût
      // d'acquisition de l'onglet Rétention (#167).
      costWindow: w,
      rows: win.rows,
      soloDays: win.soloDays,
      creators: win.creators,
      costs: {
        ...attribution.costs,
        promo: win.costs.promo,
        promoBonus:
          win.costs.bonus === null
            ? null
            : Math.round(win.costs.bonus * 100) / 100,
      },
    };
  }, [attribution, analytics, window]);

  const effectiveWindow = useMemo(
    () => clampWindow(window ?? { from: "0000-01-01", to: "9999-12-31" }, dataRange),
    [window, dataRange],
  );

  // « Ce que rapporte un client » (Vue d'ensemble) se lit sur 4 semaines au
  // moins (cf fenetreUnitaire) : la COHORTE de ces 4 semaines, tout ce qu'elle a
  // payé depuis. Même query que l'onglet Rétention ; quand la période choisie
  // couvre déjà 4 semaines, les arguments sont identiques et Convex ne la lit
  // qu'une fois.
  const unitWindow = useMemo(
    () => fenetreUnitaire(effectiveWindow, dataRange),
    [effectiveWindow, dataRange],
  );
  const unitCohortQ = useProjectQuerySafeEnVeille(
    api.analyticsHub.getChurn,
    unitWindow ? { from: unitWindow.from, to: unitWindow.to } : "skip",
    sur("overview"),
  );
  // Nommée avec les autres : sans elle, la valeur d'un client tomberait à « — »
  // sans que rien ne dise que c'est la lecture qui a échoué.
  const echecs: { nom: string; error: string }[] = [
    ...agregatsEnEchec.map(([nom, q]) => ({ nom, error: q.status === "error" ? q.error : "" })),
    ...(unitCohortQ.status === "error"
      ? [{ nom: "Cohorte des 4 semaines", error: unitCohortQ.error }]
      : []),
  ];

  // Onglet PARCOURS : ses agrégats PostHog n'ont pas de jour, ils se
  // RECALCULENT côté serveur (cf useWindowedAnalytics). Appelé ICI, au niveau de
  // la page, pour deux raisons : la préchauffe démarre à l'ouverture du hub et
  // non au premier clic sur l'onglet, et la fenêtre passée est la fenêtre
  // BORNÉE aux données réelles — la même que les autres onglets, sinon deux
  // écrans afficheraient deux périodes sous le même libellé.
  const windowedAnalytics = useWindowedAnalytics(effectiveWindow, dataRange);
  // L'ARGENT suit le sélecteur SANS recalcul PostHog : ce sont des lignes
  // Convex filtrables sur n'importe quelle plage (paidAt, datePubli). Seuls les
  // agrégats PostHog ont besoin de la volée à la demande ci-dessus.
  // `Safe` comme ses voisines : un agrégat qui échoue ne doit pas emporter les
  // huit onglets (incident du 2026-09-08).
  const marketBounds = useMemo(
    () => (effectiveWindow ? windowToMs(effectiveWindow) : null),
    [effectiveWindow],
  );
  // Pas de `skip` quand la fenêtre est nulle : cet agrégat ne dépend PAS de
  // PostHog (lignes Whop + moteur de paie), et `dataRange` l'est. Sur un projet
  // sans données produit, sauter la requête laissait l'onglet sur « Chargement… »
  // pour toujours — vu à l'écran avant d'être vu dans un test. Sans bornes, la
  // query rend toute la profondeur.
  const marketPnlQ = useProjectQuerySafeEnVeille(
    api.marketPnl.getMarketPnl,
    marketBounds ? { from: marketBounds.from, to: marketBounds.to } : {},
    sur("pays"),
  );
  // Les marchés composés (« Serbie + Croatie »). Query à part et non un champ de
  // `getMarketPnl` : ils changent au rythme des gens, pas de la période, et une
  // création ne doit pas faire recalculer tout l'agrégat de rentabilité.
  // `Safe` comme ses voisines : un échec de lecture des marchés ferait au pire
  // retomber l'onglet sur la maille par pays, jamais disparaître la page.
  const marketGroupsQ = useProjectQuerySafeEnVeille(
    api.marketGroups.listMarketGroups,
    {},
    sur("overview", "pays"),
  );
  // Vues gagnées de la période (cartes « Vues gagnées » et « Vues par pays »).
  const vues = useVuesGagnees(effectiveWindow);
  // Le lien de parrainage de chaque créateur (all-time) — colonne de la table
  // « Efficacité promo par créateur ».
  const conversionsQ = useProjectQuerySafeEnVeille(
    api.conversionSync.readConversionAllTime,
    {},
    sur("overview"),
  );

  const onSync = async () => {
    setSyncing(true);
    try {
      const r = await requestSync({});
      toast[r.scheduled ? "success" : "info"](
        r.scheduled
          ? "Actualisation PostHog lancée — les cartes se mettront à jour d'elles-mêmes."
          : "PostHog n'est pas configuré sur ce projet.",
      );
    } catch (e) {
      toast.error(convexErrorMessage(e));
    } finally {
      setSyncing(false);
    }
  };

  const sousTitre =
    effectiveWindow === null
      ? project.name
      : effectiveWindow.from === effectiveWindow.to
        ? t("sousTitreJour", { projet: project.name, jour: jourMois(effectiveWindow.from, loc) })
        : t("sousTitre", {
            projet: project.name,
            du: jourMois(effectiveWindow.from, loc),
            au: jourMois(effectiveWindow.to, loc),
          });

  const indicateurSynchro = (
    <LastSyncIndicator
      computedAt={analytics?.computedAt ?? null}
      now={now}
      sync={syncState}
    />
  );
  const synchroImpossible = syncing || analytics?.configured !== true;
  // La carte orbe de la Vue d'ensemble porte « Actualiser » ; sur les autres
  // onglets (et tant que les onglets ne sont pas là), le bouton est dans
  // l'en-tête. Un seul exemplaire à l'écran à la fois.
  const orbeVisible = analytics !== undefined && onglet === "overview";
  const orbe = (
    <SyncOrbCard
      onSync={onSync}
      syncing={syncing}
      disabled={synchroImpossible}
      indicator={indicateurSynchro}
      style={{ flex: "0.8 1 200px" }}
    />
  );

  return (
    <div className="main">
      <AdminPageHeader
        title="Analytics"
        subtitle={sousTitre}
        actions={
          <>
            {/* Sélecteur de période global (B4) — filtre les KPI de conversion. */}
            <PeriodPicker
              window={effectiveWindow}
              range={dataRange}
              onChange={setWindow}
            />
            {/* Dire ce qui NE suit PAS est aussi important que de fenêtrer le
                reste : un sélecteur qui ne fait rien sur un onglet, sans le dire,
                se lit comme un chiffre à jour. Les onglets restants lisent des
                agrégats PostHog sans dates ; les fenêtrer veut dire les
                RECALCULER (cf convex/analyticsWindowed), pas les trancher —
                Parcours vient de passer, les autres suivront. */}
            <InfoDot label={t("periode")} className="ib sm" side="bottom">
              <p>
                Conversions ancrées sur l&apos;inscription · revenu sur le paiement ·
                vues sur la publication.
              </p>
              <p className="mt-2">
                La période s&apos;applique à Vue d&apos;ensemble, Acquisition,
                Parcours, Santé produit, Offres &amp; tests et Rétention (par cohorte
                d&apos;acquisition). Fiabilité reste sur toute la profondeur
                disponible.
              </p>
            </InfoDot>
            {orbeVisible ? null : (
              <>
                <button
                  type="button"
                  className="ol"
                  onClick={onSync}
                  disabled={synchroImpossible}
                  style={synchroImpossible ? { opacity: 0.55, cursor: "not-allowed" } : undefined}
                >
                  {syncing ? (
                    <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCwIcon className="size-4" aria-hidden="true" />
                  )}
                  Actualiser
                </button>
                {indicateurSynchro}
              </>
            )}
          </>
        }
      />

      {/* L'agrégat PRODUIT porte la structure de la page (onglets, série
          quotidienne) : s'il manque, il n'y a pas de demi-page à montrer. On
          distingue tout de même « pas encore arrivé » de « n'a pas pu se
          lire » — un squelette éternel est le pire des deux écrans. */}
      {analyticsQ.status === "error" ? (
        <HubNotice tone="w">
          <strong>Les données produit n&apos;ont pas pu être chargées.</strong>{" "}
          {analyticsQ.error} Les autres pages restent accessibles ; réessaie dans
          un instant.
        </HubNotice>
      ) : analytics === undefined ? (
        <SqueletteHub label={t("chargement")} />
      ) : (
        <>
          {!analytics.configured ? (
            <HubNotice>
              <strong>PostHog n&apos;est pas configuré sur ce projet.</strong>{" "}
              Aucun appel n&apos;est effectué et les cartes produit restent vides.
              L&apos;acquisition (vues, coûts, jours solo) fonctionne malgré tout :
              elle vient de Jarvia.
            </HubNotice>
          ) : null}
          {/* Un agrégat qui n'a pas pu se lire — la page ne meurt plus avec lui
              (cf useProjectQuerySafe), mais elle doit DIRE ce qui manque. */}
          {echecs.length > 0 ? (
            <HubNotice tone="w">
              <strong>
                {echecs.length === 1
                  ? "Un agrégat n'a pas pu être chargé"
                  : `${echecs.length} agrégats n'ont pas pu être chargés`}
                {" : "}
                {echecs.map((e) => e.nom).join(", ")}.
              </strong>{" "}
              Les cartes qui en dépendent affichent un tiret ; le reste de la
              page est à jour. Détail : {echecs[0].error}
            </HubNotice>
          ) : null}
          {syncState ? (
            <SyncFailureNotice sync={syncState} apiKeyEnvVar={analytics.apiKeyEnvVar} />
          ) : null}

          {/* Les onglets du hub = le contrôle segmenté de la maquette. */}
          <Tabs
            value={onglet}
            onValueChange={(v) => setOnglet(String(v))}
            className="gap-4"
          >
            <TabsList
              id="jv-analytics-onglets"
              className="jv-analytics-tabs max-w-full scroll-mt-4 justify-start overflow-x-auto"
            >
              {(
                [
                  ["overview", "Vue d'ensemble"],
                  ["parcours", "Parcours"],
                  ["acquisition", "Acquisition"],
                  ["sante", "Santé produit"],
                  ["offres", "Offres & tests"],
                  ["retention", "Rétention"],
                  ["pays", "Pays"],
                  ["fiabilite", "Fiabilité"],
                ] as const
              ).map(([v, label]) => (
                <TabsTrigger key={v} value={v} className="flex-none">
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="overview">
              <OverviewTab
                analytics={analytics}
                revenue={revenue}
                reliability={reliability}
                attribution={attribution}
                viewCounters={viewCounters}
                dayDetail={dayDetail}
                window={effectiveWindow}
                unitWindow={unitWindow}
                unitCohort={
                  unitCohortQ.status === "error"
                    ? null
                    : unitCohortQ.data?.configured
                      ? unitCohortQ.data.renewals
                      : unitCohortQ.data === undefined
                        ? undefined
                        : null
                }
                dataRange={dataRange}
                now={now}
                vues={vues}
                creators={
                  attributionQ.status === "error"
                    ? null
                    : (windowedAttr?.creators ?? attribution?.creators)
                }
                conversions={
                  conversionsQ.status === "error" ? null : conversionsQ.data
                }
                marketGroups={marketGroupsQ.data}
                orbe={orbeVisible ? orbe : null}
                onOnglet={ouvrirOnglet}
              />
            </TabsContent>

            <TabsContent value="parcours">
              {analytics.configured ? (
                <ParcoursTab
                  analytics={analytics}
                  reliability={reliability}
                  billing={billing}
                  windowed={windowedAnalytics}
                  now={now}
                />
              ) : (
                <NotConfigured />
              )}
            </TabsContent>

            <TabsContent value="acquisition">
              {attribution === undefined ? (
                <div className="card jv-analytics-sk" style={{ height: 320 }} />
              ) : (
                <AcquisitionTab
                  attribution={windowedAttr ?? attribution}
                  viewCounters={viewCounters}
                  natureRewards={natureRewards}
                  revenueCurrency={revenue?.currency}
                />
              )}
            </TabsContent>

            <TabsContent value="sante">
              {analytics.configured ? (
                <SanteProduitTab
                  analytics={analytics}
                  windowed={windowedAnalytics}
                />
              ) : (
                <NotConfigured />
              )}
            </TabsContent>

            <TabsContent value="offres">
              <OffresTab
                analytics={analytics}
                revenue={revenue}
                attribution={attribution}
                windowed={windowedAnalytics}
                now={now}
              />
            </TabsContent>

            <TabsContent value="retention">
              {churn === undefined ? (
                <div className="card jv-analytics-sk" style={{ height: 320 }} />
              ) : (
                <RetentionTab
                  // Fenêtrée À NOUVEAU, mais seulement parce que `churn` l'est
                  // aussi désormais, sur la MÊME période : les deux côtés du
                  // coût par client portent enfin sur la même population. La
                  // garde de lib/retention-cost vérifie que les deux fenêtres
                  // coïncident et rend un tiret sinon.
                  attribution={windowedAttr ?? attribution}
                  churn={churn}
                  clientWindow={window}
                  dataRange={dataRange}
                  now={now}
                  cancelReasons={
                    analytics.configured
                      ? { flow: analytics.cancelFlow, server: analytics.cancelServer }
                      : null
                  }
                />
              )}
            </TabsContent>

            <TabsContent value="pays">
              <PaysTab
                pnl={marketPnlQ.data}
                groups={marketGroupsQ.data}
                traffic={
                  windowedAnalytics.data?.funnels.countryPersons ??
                  analytics?.funnels.countryPersons
                }
                error={marketPnlQ.error}
              />
            </TabsContent>

            <TabsContent value="fiabilite">
              {reliability === undefined ? (
                <div className="card jv-analytics-sk" style={{ height: 320 }} />
              ) : (
                <FiabiliteTab reliability={reliability} now={now} />
              )}
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}

function NotConfigured() {
  return (
    <HubEmptyState
      icon={SettingsIcon}
      title="PostHog non configuré"
      description="Relie ce projet à son projet PostHog pour alimenter les métriques produit (posthogSync:setPosthogConfigBySlug). Tant que la configuration est absente, aucun appel n'est effectué."
    />
  );
}

/**
 * Garde d'écran : business.read. Le menu ne propose plus cette page à qui n'a pas le
 * bloc, mais son URL répond toujours — sans cette enveloppe, y arriver par un
 * favori déclenche les queries de la page, qui lèvent, et on lit une erreur
 * technique au lieu d'une phrase.
 *
 * ⚠️ Ce n'est PAS la barrière : le serveur refuse déjà chaque appel.
 */
export default function AnalyticsPage() {
  return (
    <PermissionGate bloc="business.read">
      <AnalyticsPageContenu />
    </PermissionGate>
  );
}
