"use client";

import { useId, useMemo, useState, type CSSProperties } from "react";
import { useTranslations } from "next-intl";
import { AlertTriangleIcon, Loader2Icon, RefreshCwIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatNumber, percentSuffix } from "@/lib/format";
import { formatMoney } from "@/lib/format-rate";
import { computeDelta, type Delta } from "@/lib/analytics-hub";
import { shiftDay, type AnalyticsWindow } from "@/lib/analytics-window";
import { isoCountryLabel } from "@/lib/country-name";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { revenuParOrigine } from "@/convex/unitEconomics";
import type { FunctionReturnType } from "convex/server";
import type { api } from "@/convex/_generated/api";
import { Avatar, ColLabel, DeltaBadge, Fleche, HubCard, dash } from "./HubPrimitives";
import { EXPLAIN } from "./explanations";
import type { VuesGagneesState } from "./useVuesGagnees";
import type { AttributionData, RevenueData } from "./types";

/**
 * LA VUE D'ENSEMBLE DE LA MAQUETTE (Analytics noir / blanc, validée le
 * 10/12/2026) — ses six blocs, alimentés par les vraies données du hub :
 *
 *  - « Vues gagnées » : barres par jour de la période, part estimée hachurée,
 *    moyenne en pointillé (convex/refonteAnalytics, même calcul que l'outil
 *    `vues`) ;
 *  - « Revenu net » : le net Whop de la période, et le net par ORIGINE mois par
 *    mois en matrice de points (premiers paiements / renouvellements) ;
 *  - la carte orbe : la synchro des données produit (Actualiser) ;
 *  - « Vues par pays » : les mêmes vues, ventilées par marché ;
 *  - le récit : la dernière journée complète contre la moyenne des précédentes ;
 *  - « Efficacité promo par créateur » : la table d'acquisition de la période,
 *    avec le lien de parrainage de chacun (conversionSync, all-time).
 *
 * Rien n'est inventé : une donnée absente rend un tiret ou un état d'attente.
 */

// ─── Utilitaires de dates (jours civils de Paris, « AAAA-MM-JJ ») ────────────

/** La clé est déjà un jour de Paris : on la formate en UTC pour ne pas la décaler. */
function dateDe(jour: string): Date {
  return new Date(`${jour}T12:00:00Z`);
}

function capitale(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** « 2026-12-08 » → « mardi 8 décembre ». */
function jourLong(jour: string, loc: string): string {
  return dateDe(jour).toLocaleDateString(loc, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
}

/** « 2026-12-08 » → « 8 décembre ». */
function jourMois(jour: string, loc: string): string {
  return dateDe(jour).toLocaleDateString(loc, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
}

/** Tous les jours de `du` à `au`, bornes comprises. */
function joursDe(du: string, au: string): string[] {
  const out: string[] = [];
  for (let j = du; j <= au && out.length < 400; j = shiftDay(j, 1)) out.push(j);
  return out;
}

/** Graduation « ronde » de l'axe : 0 → `top`, en `pas`. */
function axeRond(max: number): { top: number; pas: number } {
  if (!(max > 0)) return { top: 1, pas: 1 };
  const brut = max / 5;
  const mag = 10 ** Math.floor(Math.log10(brut));
  const pas = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((p) => p >= brut) ?? 10 * mag;
  return { top: pas * Math.ceil(max / pas), pas };
}

// ─── Vues gagnées ────────────────────────────────────────────────────────────

type Barre = { cle: string; label: string; titre: string; vues: number; est: number };

/** Hauteurs du squelette — une silhouette de barres, pas une donnée. */
const SQUELETTE = [34, 52, 40, 46, 55, 30, 70, 62, 76, 84, 86, 62, 100, 80];

export function VuesGagneesCard({
  state,
  style,
}: {
  state: VuesGagneesState;
  style?: CSSProperties;
}) {
  const t = useTranslations("admin.analytics.Refonte.vues");
  const loc = useIntlLocale();
  const data = state.data;
  const [survol, setSurvol] = useState<number | null>(null);

  const barres = useMemo((): Barre[] => {
    if (!data) return [];
    const parJour = new Map(data.parJour.map((j) => [j.jour, j]));
    const jours = joursDe(data.du, data.au).map((jour) => ({
      jour,
      vues: parJour.get(jour)?.vues ?? 0,
      est: parJour.get(jour)?.vuesEstimees ?? 0,
    }));
    // Au-delà d'un mois, une barre par semaine : trente barres de 6 px ne se
    // lisent plus, et la maquette en montre quatorze.
    if (jours.length <= 31) {
      return jours.map((j) => ({
        cle: j.jour,
        label: j.jour.slice(8, 10),
        titre: capitale(jourLong(j.jour, loc)),
        vues: j.vues,
        est: j.est,
      }));
    }
    const out: Barre[] = [];
    for (let i = 0; i < jours.length; i += 7) {
      const lot = jours.slice(i, i + 7);
      out.push({
        cle: lot[0].jour,
        label: `${lot[0].jour.slice(8, 10)}/${lot[0].jour.slice(5, 7)}`,
        titre: t("semaine", { jour: jourMois(lot[0].jour, loc) }),
        vues: lot.reduce((s, j) => s + j.vues, 0),
        est: lot.reduce((s, j) => s + j.est, 0),
      });
    }
    return out;
  }, [data, loc, t]);

  const delta: Delta | null =
    data && data.totalAvant > 0 ? computeDelta(data.total, data.totalAvant) : null;

  const entete = (
    <div className="ch">
      <span className="cti">{t("titre")}</span>
      {data ? (
        <span className="kr">
          <span className="hv">{formatNumber(data.total, loc)}</span>
          {/* i18n-exempt: taille de la pilule, pas du texte */}
          <DeltaBadge delta={delta} pill="sm" />
        </span>
      ) : null}
      <span className="lg">
        <span>
          <i className="k-hi" />
          {t("mesurees")}
        </span>
        <span>
          <i className="k-h" />
          {t("estimees")}
        </span>
      </span>
      {data?.tronquee ? (
        <div className="ca">
          <span className="tg jv-analytics-n">
            {t("tronquee", { n: formatNumber(joursDe(data.du, data.au).length, loc) })}
          </span>
        </div>
      ) : null}
    </div>
  );

  if (state.error !== null) {
    return (
      <HubCard style={style}>
        {entete}
        <div className="jv-analytics-plot-empty">
          <div className="flex flex-col items-center gap-3">
            <span>{state.error}</span>
            <button type="button" className="sp" onClick={state.retry}>
              {t("relancer")}
            </button>
          </div>
        </div>
      </HubCard>
    );
  }

  if (!data) {
    return (
      <HubCard style={style} aria-busy="true">
        {entete}
        <div className="plot" style={{ height: 340 }}>
          <div className="yax" />
          <div
            className="bars"
            style={{ gridTemplateColumns: "repeat(14, minmax(0, 1fr))", gap: 12 }}
          >
            {SQUELETTE.map((h, i) => (
              <span key={i} className="jv-analytics-sk" style={{ height: `${h * 0.8}%` }} />
            ))}
          </div>
        </div>
        <div className="jv-analytics-wait" style={{ marginLeft: 56 }}>
          <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
          {t("lecture")}
        </div>
      </HubCard>
    );
  }

  const n = barres.length;
  const max = Math.max(0, ...barres.map((b) => b.vues));
  if (n === 0 || max === 0) {
    return (
      <HubCard style={style}>
        {entete}
        <div className="jv-analytics-plot-empty">{t("vide")}</div>
      </HubCard>
    );
  }

  const { top, pas } = axeRond(max);
  const graduations: number[] = [];
  for (let v = 0; v <= top + pas / 2; v += pas) graduations.push(v);
  const moyenne = barres.reduce((s, b) => s + b.vues, 0) / n;
  const idxMax = barres.reduce((m, b, i) => (b.vues > barres[m].vues ? i : m), 0);
  const sel = survol ?? idxMax;
  const g = n <= 14 ? 12 : n <= 21 ? 8 : n <= 31 ? 5 : 3;
  const gaps = (n - 1) * g;
  const pas_x = Math.ceil(n / 15);
  const hs = (barres[sel].vues / top) * 100;
  // L'infobulle se pose à GAUCHE de la barre choisie (maquette) ; sur la moitié
  // gauche du graphe, à sa droite, pour ne pas sortir de la carte.
  const aDroite = sel < n / 2;
  const tipStyle: CSSProperties = aDroite
    ? {
        left: `calc((100% - ${gaps}px) * ${((sel + 1) / n).toFixed(4)} + ${sel * g + 12}px)`,
        bottom: `max(8px, calc(${hs.toFixed(1)}% - 64px))`,
      }
    : {
        left: `calc((100% - ${gaps}px) * ${(sel / n).toFixed(4)} + ${sel * g - 12}px)`,
        bottom: `max(8px, calc(${hs.toFixed(1)}% - 64px))`,
        transform: "translateX(-100%)",
      };
  const cols = `repeat(${n}, minmax(0, 1fr))`;

  return (
    <HubCard style={style}>
      {entete}
      <div
        className="plot"
        style={{ height: 340 }}
        role="img"
        aria-label={t("aria", {
          du: jourMois(data.du, loc),
          au: jourMois(data.au, loc),
          total: formatNumber(data.total, loc),
        })}
      >
        <div className="yax" aria-hidden="true">
          {graduations.map((v) => (
            <span key={v} style={{ bottom: `${(v / top) * 100}%` }}>
              {formatNumber(v, loc)}
            </span>
          ))}
        </div>
        <div
          className="bars"
          style={{ gridTemplateColumns: cols, gap: g }}
          onMouseLeave={() => setSurvol(null)}
          aria-hidden="true"
        >
          {barres.map((b, i) => (
            <div
              key={b.cle}
              className={cn("bar", i === sel ? "sel" : b.vues > moyenne ? "hi" : "dim")}
              style={{ height: `${((b.vues / top) * 100).toFixed(1)}%` }}
              onMouseEnter={() => setSurvol(i)}
            >
              {b.est > 0 ? (
                <span
                  className="es"
                  style={{ height: `${((b.est / b.vues) * 100).toFixed(1)}%` }}
                />
              ) : null}
            </div>
          ))}
          <div className="avg" style={{ bottom: `${((moyenne / top) * 100).toFixed(1)}%` }}>
            <span>{t("moyenne", { n: formatNumber(Math.round(moyenne), loc) })}</span>
          </div>
          <span
            className="mk"
            style={{
              left: `calc((100% - ${gaps}px) * ${((sel + 0.5) / n).toFixed(4)} + ${sel * g}px)`,
              bottom: `calc(${hs.toFixed(1)}% + 12px)`,
            }}
          />
          <div className="tip" style={tipStyle}>
            <b>{barres[sel].titre}</b>
            <span className="r">
              <i className="k-sel" />
              {t("tipVues", { n: formatNumber(barres[sel].vues, loc) })}
            </span>
            {barres[sel].est > 0 ? (
              <span className="r">
                <i className="k-h" />
                {t("tipEstimees", { n: formatNumber(barres[sel].est, loc) })}
              </span>
            ) : null}
          </div>
        </div>
      </div>
      <div className="xl jv-analytics-xl" style={{ gridTemplateColumns: cols, gap: g }} aria-hidden="true">
        {barres.map((b, i) => (
          <span key={b.cle} className={i === sel ? "on" : undefined}>
            {i === sel || i % pas_x === 0 ? b.label : ""}
          </span>
        ))}
      </div>
    </HubCard>
  );
}

// ─── Revenu net ──────────────────────────────────────────────────────────────

/** Unité d'un point de la matrice : douze points au plus par colonne. */
function unitePoint(max: number): number {
  const paliers = [10, 20, 25, 50, 100, 200, 250, 500, 1_000, 2_000, 2_500, 5_000, 10_000, 20_000, 25_000, 50_000];
  return paliers.find((u) => max / u <= 12) ?? 100_000;
}

type MoisOrigine = { mois: string; lettre: string; nom: string; nouveaux: number; renouvellements: number };

export function RevenuNetCard({
  revenue,
  net,
  delta,
  ecart,
  jours,
  fin,
  onDetail,
  style,
}: {
  revenue: RevenueData | undefined;
  /** Net de la période (null = indisponible). */
  net: number | null;
  delta: Delta | null;
  /** Écart absolu avec la période d'avant (null = pas de comparaison). */
  ecart: number | null;
  /** Durée de la période, en jours. */
  jours: number;
  /** Dernier jour de la période (borne des mois de la matrice). */
  fin: string | null;
  onDetail: () => void;
  style?: CSSProperties;
}) {
  const t = useTranslations("admin.analytics.Refonte.revenu");
  const loc = useIntlLocale();
  const currency = revenue?.currency ?? undefined;
  const lignes =
    revenue?.configured && !revenue.mixedCurrency ? revenue.dailyNetByOrigin : null;

  // Six mois finissant au mois du dernier jour de la période ; ce dernier mois
  // s'arrête à ce jour-là (points creux : le mois n'est pas fini).
  const mois = useMemo((): MoisOrigine[] => {
    if (lignes === null || fin === null) return [];
    const [y, m] = fin.split("-").map(Number);
    const out: MoisOrigine[] = [];
    for (let k = 5; k >= 0; k--) {
      const d = new Date(Date.UTC(y, m - 1 - k, 1, 12));
      const cle = d.toISOString().slice(0, 7);
      const dernier = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0, 12))
        .toISOString()
        .slice(0, 10);
      const w: AnalyticsWindow = { from: `${cle}-01`, to: dernier < fin ? dernier : fin };
      const o = revenuParOrigine(lignes, w);
      out.push({
        mois: cle,
        lettre: d.toLocaleDateString(loc, { month: "narrow", timeZone: "UTC" }).toUpperCase(),
        nom: d.toLocaleDateString(loc, { month: "long", timeZone: "UTC" }),
        nouveaux: o?.nouveaux ?? 0,
        renouvellements: o?.renouvellements ?? 0,
      });
    }
    return out;
  }, [lignes, fin, loc]);

  const courant = mois.at(-1);
  const moisFini =
    fin !== null &&
    courant !== undefined &&
    shiftDay(fin, 1).slice(0, 7) !== courant.mois;
  const unite = unitePoint(
    Math.max(0, ...mois.map((x) => Math.max(x.nouveaux, x.renouvellements))),
  );
  const sousTitre =
    courant && fin
      ? moisFini
        ? t("mois", { mois: courant.nom })
        : t("moisAu", { mois: courant.nom, jour: String(Number(fin.slice(8, 10))) })
      : "";

  const matrice = (champ: "nouveaux" | "renouvellements", plein: string, creux: string, aria: string) => (
    <div className="dm" role="img" aria-label={aria}>
      {mois.map((x, i) => {
        const nb = Math.round(x[champ] / unite);
        const enCours = i === mois.length - 1 && !moisFini;
        return (
          <span key={x.mois} className="col">
            <em>{x.lettre}</em>
            {Array.from({ length: nb }, (_, k) => (
              <i key={k} className={enCours ? creux : plein} />
            ))}
          </span>
        );
      })}
    </div>
  );

  return (
    <HubCard style={style}>
      <div className="ch">
        <span className="cti">
          <ColLabel label={t("titre")} info={EXPLAIN.revenuNet} />
        </span>
        <div className="ca">
          <button type="button" className="ol" onClick={onDetail}>
            {t("detail")}
            <Fleche up className="s" />
          </button>
        </div>
      </div>
      <div className="kl">
        <span className="kr">
          <span className="big m">{net === null ? "—" : formatMoney(net, currency, loc)}</span>
          <DeltaBadge delta={delta} pill />
        </span>
        {ecart !== null ? (
          <span className="mut">
            <span className={ecart >= 0 ? "pos" : "neg"}>
              {ecart >= 0 ? "+" : "−"}
              {formatMoney(Math.abs(ecart), currency, loc)}
            </span>{" "}
            {t("ecart", { n: formatNumber(jours, loc) })}
          </span>
        ) : null}
      </div>
      {courant ? (
        <div className="subs">
          <div className="sc">
            <span className="t">{t("premiers")}</span>
            <span className="v">{formatMoney(courant.nouveaux, currency, loc)}</span>
            <span className="x">{sousTitre}</span>
            {matrice(
              "nouveaux",
              "a",
              "pa",
              t("ariaPremiers", { de: mois[0].nom, a: courant.nom, unite: formatMoney(unite, currency, loc) }),
            )}
          </div>
          <div className="sc">
            <span className="t">{t("renouvellements")}</span>
            <span className="v">{formatMoney(courant.renouvellements, currency, loc)}</span>
            <span className="x">{sousTitre}</span>
            {matrice(
              "renouvellements",
              "b",
              "pb",
              t("ariaRenouvellements", { de: mois[0].nom, a: courant.nom, unite: formatMoney(unite, currency, loc) }),
            )}
          </div>
        </div>
      ) : null}
    </HubCard>
  );
}

// ─── Carte orbe : la synchro des données produit ─────────────────────────────

export function SyncOrbCard({
  onSync,
  syncing,
  disabled,
  indicator,
  style,
}: {
  onSync: () => void;
  syncing: boolean;
  disabled: boolean;
  indicator: React.ReactNode;
  style?: CSSProperties;
}) {
  const t = useTranslations("admin.analytics.Refonte.orbe");
  return (
    <article className="card orbc" style={style}>
      <div className="orb" aria-hidden="true">
        <svg className="gem" viewBox="0 0 24 24">
          <path d="M12 3l7 6-7 12-7-12zM5 9h14M12 3L9.5 9 12 21M12 3l2.5 6L12 21" />
        </svg>
        <svg className="spk" style={{ left: 22, top: 20 }} viewBox="0 0 24 24">
          <path d="M12 0c.6 6 5.4 11.4 12 12-6.6.6-11.4 6-12 12-.6-6-5.4-11.4-12-12C6.6 11.4 11.4 6 12 0z" />
        </svg>
        <svg className="spk" style={{ right: 24, bottom: 26, width: 9, height: 9 }} viewBox="0 0 24 24">
          <path d="M12 0c.6 6 5.4 11.4 12 12-6.6.6-11.4 6-12 12-.6-6-5.4-11.4-12-12C6.6 11.4 11.4 6 12 0z" />
        </svg>
      </div>
      <h3>{t("titre")}</h3>
      <div className="jv-analytics-orb-act">
        <button type="button" className="wp pp" onClick={onSync} disabled={disabled}>
          {syncing ? (
            <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCwIcon className="size-4" aria-hidden="true" />
          )}
          {t("actualiser")}
        </button>
        {indicator}
      </div>
    </article>
  );
}

// ─── Vues par pays ───────────────────────────────────────────────────────────

/** La carte en points de la maquette : 18 rangs × 30 colonnes (Europe, Maghreb). */
const MASQUE = [
  "##..............####........##",
  "...............###############",
  "..###........####.############",
  "............####.#############",
  "........#...#.##.#############",
  ".......###...##..#############",
  ".......###.###################",
  ".........FFF##################",
  ".........FFFF#########.###..##",
  ".......SSFFF.#######...###.###",
  ".......#SS....####.###########",
  ".......#SS..#.#..#.###########",
  ".......#######........########",
  ".......############.##########",
  "......####################.###",
  ".....################.#####.##",
  "....##################.#######",
  "....###################.#####.",
];

/** Points de chaque pays placé sur la carte [rang, colonne]. */
const POINTS_PAYS: Record<string, [number, number][]> = {
  FR: [[7, 9], [7, 10], [7, 11], [8, 9], [8, 10], [8, 11], [8, 12], [9, 9], [9, 10], [9, 11]],
  ES: [[9, 7], [9, 8], [10, 8], [10, 9], [11, 8], [11, 9]],
  PT: [[10, 7], [11, 7]],
  GB: [[4, 8], [5, 8], [5, 9], [6, 8], [6, 9]],
  IE: [[5, 7], [6, 7]],
  BE: [[7, 12]],
  NL: [[6, 12]],
  DE: [[6, 13], [7, 13], [8, 13]],
  CH: [[9, 13]],
  IT: [[9, 14], [10, 14], [10, 15], [11, 14]],
  AT: [[8, 14]],
  PL: [[6, 15], [7, 15]],
  MA: [[12, 8], [12, 9], [13, 8], [13, 9]],
  DZ: [[13, 11], [13, 12], [14, 11], [14, 12]],
  TN: [[12, 13]],
  SN: [[15, 5], [16, 5]],
  ML: [[15, 8], [16, 8]],
  CI: [[17, 6]],
};

/** Ancre de l'étiquette d'un pays : celles de la maquette pour FR et ES. */
function ancre(code: string): { left: string; top: number } | null {
  if (code === "FR") return { left: "29%", top: 50 };
  if (code === "ES") return { left: "0%", top: 160 };
  const pts = POINTS_PAYS[code];
  if (!pts) return null;
  const [r, c] = pts[0];
  return { left: `${Math.max(0, (c / 30) * 100 - 4).toFixed(1)}%`, top: Math.max(0, r * 13 - 40) };
}

/** Drapeaux dessinés (maquette + feuille du groupe). */
const DRAPEAUX = new Set([
  "FR", "ES", "MX", "BR", "BE", "DE", "IT", "IE", "NL", "AT", "PL", "RO", "RS", "HR", "CO",
  "AR", "PE", "CA", "CI", "SN", "ML", "PT", "DZ", "MA", "TN", "CH", "GB", "US", "CL",
]);

function Drapeau({ code }: { code: string | null }) {
  if (code !== null && DRAPEAUX.has(code)) {
    return <span className={`fl f-${code.toLowerCase()}`} aria-hidden="true" />;
  }
  return (
    <span className="fl jv-analytics-flx" aria-hidden="true">
      {code ?? "—"}
    </span>
  );
}

type MarcheGroupe = { name: string; countries: string[] };

export function VuesParPaysCard({
  state,
  groups,
  onDetail,
  style,
}: {
  state: VuesGagneesState;
  groups: readonly MarcheGroupe[] | undefined;
  onDetail: () => void;
  style?: CSSProperties;
}) {
  const t = useTranslations("admin.analytics.Refonte.pays");
  const loc = useIntlLocale();
  const data = state.data;

  // Chaque ligne : son libellé, ses pays (marché composé → ses membres), sa part.
  const lignes = useMemo(() => {
    if (!data) return [];
    const parNom = new Map((groups ?? []).map((g) => [g.name, g.countries]));
    return data.parMarche.map((m) => {
      const membres = parNom.get(m.libelle);
      const iso = /^[A-Z][A-Z]$/.test(m.cle) ? m.cle : null;
      const pays = membres ?? (iso ? [iso] : []);
      return {
        cle: m.cle,
        libelle: membres
          ? m.libelle
          : iso
            ? isoCountryLabel(iso, loc)
            : t("sansPays"),
        code: pays[0] ?? null,
        pays,
        vues: m.vues,
        part: data.total > 0 ? (m.vues / data.total) * 100 : 0,
      };
    });
  }, [data, groups, loc, t]);

  // La carte : le premier marché brille, le deuxième est violet.
  const allumes = new Map<string, string>();
  lignes.slice(0, 2).forEach((l, i) => {
    for (const p of l.pays) {
      for (const [r, c] of POINTS_PAYS[p] ?? []) {
        if (!allumes.has(`${r}:${c}`)) allumes.set(`${r}:${c}`, i === 0 ? "d f" : "d e");
      }
    }
  });
  const pourcent = (x: number) =>
    `${x.toLocaleString(loc, { maximumFractionDigits: 1, minimumFractionDigits: x < 10 ? 1 : 0 })}${percentSuffix(loc)}`;
  const etiquettes = lignes
    .slice(0, 2)
    .map((l) => ({ l, a: l.code ? ancre(l.code) : null }))
    .filter((x): x is { l: (typeof lignes)[number]; a: { left: string; top: number } } => x.a !== null);

  return (
    <HubCard style={style}>
      <div className="ch">
        <span className="cti">{t("titre")}</span>
        <div className="ca">
          <button type="button" className="ol" onClick={onDetail}>
            {t("detail")}
            <Fleche up className="s" />
          </button>
        </div>
      </div>
      <div className="mapw">
        <div className="map" aria-hidden="true">
          {MASQUE.map((rang, r) => (
            <div key={r} className={r % 2 ? "mr o" : "mr"}>
              {rang.split("").map((ch, c) => {
                const allume = allumes.get(`${r}:${c}`);
                return (
                  <i
                    key={c}
                    className={allume ?? (ch === "." ? "d" : "d l")}
                  />
                );
              })}
            </div>
          ))}
        </div>
        {etiquettes.map(({ l, a }) => (
          <span key={l.cle} className="mp" style={{ left: a.left, top: a.top }} aria-hidden="true">
            <Drapeau code={l.code} />
            {l.code}
            <em>{pourcent(l.part)}</em>
          </span>
        ))}
        <div className="cl">
          {!data ? (
            [0, 1, 2, 3].map((i) => (
              <div key={i} className="cr jv-analytics-sk" style={{ border: 0 }} aria-hidden="true" />
            ))
          ) : lignes.length === 0 ? (
            <p className="jv-analytics-cr-empty">{state.error ?? t("vide")}</p>
          ) : (
            lignes.slice(0, 4).map((l) => (
              <div key={l.cle} className="cr">
                <Drapeau code={l.code} />
                <span className="jv-analytics-crl">{l.libelle}</span>
                <b>{formatNumber(l.vues, loc)}</b>
              </div>
            ))
          )}
        </div>
      </div>
    </HubCard>
  );
}

// ─── Le récit : la dernière journée contre les précédentes ───────────────────

export function RecitRevenuCard({
  revenue,
  window,
  aujourdhui,
  onLien,
  style,
}: {
  revenue: RevenueData | undefined;
  window: AnalyticsWindow | null;
  /** Jour de Paris en cours — une journée pas finie n'est pas racontée. */
  aujourdhui: string;
  onLien: () => void;
  style?: CSSProperties;
}) {
  const t = useTranslations("admin.analytics.Refonte.recit");
  const loc = useIntlLocale();
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const currency = revenue?.currency ?? undefined;

  const serie = useMemo(() => {
    if (!window || !revenue?.configured || revenue.mixedCurrency) return [];
    const hier = shiftDay(aujourdhui, -1);
    const fin = window.to < aujourdhui ? window.to : hier;
    if (fin < window.from) return [];
    const net = new Map((revenue.dailyNet ?? []).map((d) => [d.day, d.net]));
    return joursDe(window.from, fin).map((jour) => ({ jour, net: net.get(jour) ?? 0 }));
  }, [window, revenue, aujourdhui]);

  const n = serie.length;
  const dernier = serie.at(-1);
  const avant = serie.slice(0, -1);
  const moyenne = avant.length > 0 ? avant.reduce((s, d) => s + d.net, 0) / avant.length : null;
  const ratio = dernier && moyenne !== null && moyenne > 0 ? dernier.net / moyenne : null;

  let phrase = t("vide");
  if (dernier) {
    const jour =
      dernier.jour === shiftDay(aujourdhui, -1)
        ? t("hier")
        : t("leJour", { date: jourMois(dernier.jour, loc) });
    const net = formatMoney(dernier.net, currency, loc);
    const nb = formatNumber(avant.length, loc);
    phrase =
      ratio === null
        ? t("seul", { jour, net })
        : ratio >= 1.05
          ? t("plus", {
              jour,
              net,
              n: nb,
              ratio: ratio.toLocaleString(loc, { maximumFractionDigits: 1 }),
            })
          : ratio <= 0.95
            ? t("moins", { jour, net, n: nb, pct: formatNumber(Math.round((1 - ratio) * 100), loc) })
            : t("egal", { jour, net, n: nb });
  }

  // Le tracé de la maquette : courbe de Catmull-Rom sur 420 × 220.
  const trace = useMemo(() => {
    if (n < 2) return null;
    const max = Math.max(...serie.map((d) => d.net), 0) * 1.03 || 1;
    const pts = serie.map((d, i) => ({
      x: 8 + (i * 392) / (n - 1),
      y: 205 - (Math.max(0, d.net) / max) * 185,
    }));
    const f = (x: number) => x.toFixed(1);
    let line = `M${f(pts[0].x)} ${f(pts[0].y)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] ?? pts[i];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[i + 2] ?? p2;
      line += ` C${[
        p1.x + (p2.x - p0.x) / 6,
        p1.y + (p2.y - p0.y) / 6,
        p2.x - (p3.x - p1.x) / 6,
        p2.y - (p3.y - p1.y) / 6,
        p2.x,
        p2.y,
      ]
        .map(f)
        .join(" ")}`;
    }
    const last = pts[pts.length - 1];
    return {
      line,
      area: `${line} L${f(last.x)} 220 L${f(pts[0].x)} 220 Z`,
      x: (last.x / 420) * 100,
      y: (last.y / 220) * 100,
    };
  }, [serie, n]);

  return (
    <article className="card narr" style={{ minHeight: 380, ...style }}>
      <h3>{phrase}</h3>
      <button type="button" className="ol" onClick={onLien}>
        {t("lien")}
        <Fleche up className="s" />
      </button>
      {trace && dernier ? (
        <div className="lnw">
          <svg viewBox="0 0 420 220" aria-hidden="true">
            <defs>
              <pattern id={`dp${uid}`} width="7" height="7" patternUnits="userSpaceOnUse">
                <circle cx="3.5" cy="3.5" r="1.4" fill="#9D7FE8" />
              </pattern>
              <linearGradient id={`fd${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#FFFFFF" stopOpacity=".95" />
                <stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
              </linearGradient>
              <mask id={`mk${uid}`}>
                <rect width="420" height="220" fill={`url(#fd${uid})`} />
              </mask>
              <filter id={`bl${uid}`} x="-20%" y="-50%" width="140%" height="200%">
                <feGaussianBlur stdDeviation="5" />
              </filter>
            </defs>
            <path d={trace.area} fill={`url(#dp${uid})`} mask={`url(#mk${uid})`} />
            <path d={trace.line} className="ln-glow" filter={`url(#bl${uid})`} />
            <path d={trace.line} className="ln" />
          </svg>
          <span
            className="mk"
            style={{ left: `${trace.x.toFixed(2)}%`, top: `${trace.y.toFixed(2)}%`, marginTop: -6 }}
          />
          <div
            className="tip"
            style={{
              right: `calc(${(100 - trace.x).toFixed(2)}% + 16px)`,
              bottom: `calc(${(100 - trace.y).toFixed(2)}% + 14px)`,
            }}
          >
            <b>{capitale(jourLong(dernier.jour, loc))}</b>
            <span className="r">
              <i className="k-hi" />
              {t("tip", { net: formatMoney(dernier.net, currency, loc) })}
            </span>
          </div>
        </div>
      ) : null}
    </article>
  );
}

// ─── Efficacité promo par créateur ───────────────────────────────────────────

type Conversions = FunctionReturnType<typeof api.conversionSync.readConversionAllTime>;
type Cle = "nom" | "videos" | "mediane" | "hits" | "promo";

export function EfficacitePromoCard({
  creators,
  conversions,
  onAcquisition,
}: {
  creators: AttributionData["creators"];
  /** undefined = en lecture ; null = aucune donnée de parrainage. */
  conversions: Conversions | undefined;
  onAcquisition: () => void;
}) {
  const loc = useIntlLocale();
  const t = useTranslations("admin.analytics.Refonte.efficacite");
  const [tri, setTri] = useState<{ cle: Cle; desc: boolean }>({ cle: "promo", desc: true });

  const liens = useMemo(() => {
    const m = new Map<string, NonNullable<Conversions>["display"]["rows"][number]>();
    for (const r of conversions?.display.rows ?? []) {
      if (r.kind === "creator" || r.kind === "no-ref") m.set(r.creatorId, r);
    }
    return m;
  }, [conversions]);

  const lignes = useMemo(() => {
    const val = (c: AttributionData["creators"][number]): number | string =>
      tri.cle === "nom"
        ? c.creatorName.toLocaleLowerCase()
        : tri.cle === "videos"
          ? c.videos
          : tri.cle === "mediane"
            ? (c.medianViews ?? -1)
            : tri.cle === "hits"
              ? c.hitCount
              : c.promoViews;
    return [...creators].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      const r = x < y ? -1 : x > y ? 1 : 0;
      return tri.desc ? -r : r;
    });
  }, [creators, tri]);

  const entete = (cle: Cle, label: string, nu = true) => {
    const actif = tri.cle === cle;
    return (
      <th
        scope="col"
        className={cn(nu && "nu", actif && "on")}
        aria-sort={actif ? (tri.desc ? "descending" : "ascending") : undefined}
      >
        <button
          type="button"
          className="so"
          onClick={() =>
            setTri((p) => (p.cle === cle ? { cle, desc: !p.desc } : { cle, desc: cle !== "nom" }))
          }
        >
          {label}
          <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d={
                actif
                  ? tri.desc
                    ? "M12 5v14M6 13l6 6 6-6"
                    : "M12 19V5M6 11l6-6 6 6"
                  : "M8 9l4-4 4 4M8 15l4 4 4-4"
              }
            />
          </svg>
        </button>
      </th>
    );
  };

  const lien = (creatorId: string) => {
    if (conversions === undefined) return <span className="dim2">—</span>;
    const r = liens.get(creatorId);
    if (!r) return <span className="dim2">—</span>;
    if (r.kind === "no-ref") {
      return (
        <span className="st w">
          <AlertTriangleIcon className="i" aria-hidden="true" />
          {t("aucunLien")}
        </span>
      );
    }
    if (r.kind !== "creator") return <span className="dim2">—</span>;
    const ventes = r.sales ?? 0;
    return (
      <span className={cn("tg", ventes > 0 ? "g" : "jv-analytics-n")}>
        {t("ventes", {
          ref: r.ref,
          n: ventes,
          montant: formatMoney(r.revenue ?? 0, r.currency ?? undefined, loc),
        })}
      </span>
    );
  };

  return (
    <HubCard>
      <div className="ch">
        <span className="cti">{t("titre")}</span>
        <span className="mut">{t("compte", { n: creators.length })}</span>
        <div className="ca">
          <button type="button" className="lnk" onClick={onAcquisition}>
            {t("lien")}
            <Fleche up className="s" />
          </button>
        </div>
      </div>
      <div className="tw">
        <table className="tb">
          <thead>
            <tr>
              {entete("nom", t("createur"), false)}
              {entete("videos", t("videos"))}
              {entete("mediane", t("mediane"))}
              {entete("hits", t("hits"))}
              {entete("promo", t("vuesPromo"))}
              <th scope="col">{t("parrainage")}</th>
            </tr>
          </thead>
          <tbody>
            {lignes.map((c) => (
              <tr key={c.creatorId}>
                <td>
                  <span className="who">
                    <Avatar nom={c.creatorName} />
                    {c.creatorName}
                  </span>
                </td>
                <td className="nu">{formatNumber(c.videos, loc)}</td>
                <td className="nu">{dash(c.medianViews, loc)}</td>
                <td className={cn("nu", c.hitCount === 0 && "dim2")}>{formatNumber(c.hitCount, loc)}</td>
                <td className="nu">{formatNumber(c.promoViews, loc)}</td>
                <td>{lien(c.creatorId)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </HubCard>
  );
}
