"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AlertTriangleIcon, ExternalLinkIcon, InfoIcon } from "lucide-react";

import { useProjectAction } from "@/components/project/use-project-convex";
import { Skeleton } from "@/components/ui/skeleton";
import { PlatformLabel } from "@/components/PlatformLogo";
import { api } from "@/convex/_generated/api";
import type {
  JourVentesPosts,
  VentesEtPostsParJour,
} from "@/convex/ventesParJourMath";
import { formatNumber } from "@/lib/format";
import { formatMoney, formatMoneyWhole } from "@/lib/format-rate";

/**
 * Détail « Par jour » de la carte Rentabilité : chaque jour, les NOUVELLES
 * ventes Whop, et dessous les vues gagnées ; un clic sur un jour liste les posts
 * qui faisaient les vues ce jour-là.
 *
 * Deux graphes ALIGNÉS plutôt qu'un graphe à deux échelles : des euros et des
 * vues sur deux axes verticaux se lisent l'un dans l'autre, et l'œil compare
 * des hauteurs qui ne veulent rien dire ensemble. Mêmes jours, mêmes marges :
 * le pic de l'un tombe à l'aplomb du pic de l'autre.
 *
 * Calcul à la DEMANDE (une action, cf convex/ventesParJour) : il lit toute la
 * fenêtre de relevés du projet, donc il ne part pas à l'ouverture de la page
 * Paiements, seulement à l'ouverture de cet onglet. Chaque période calculée est
 * gardée le temps de la visite.
 */

const PERIODES = [14, 30, 60, 90] as const;
type Periode = (typeof PERIODES)[number];

/** Une teinte, deux pas : le jour choisi plein, les autres en clair. */
// Couleurs de la refonte noir/blanc (jetons `--jv-*`, rendus dans les deux
// thèmes) : le violet de la maquette pour les ventes, le gris pour les vues.
const VENTES = { on: "var(--jv-v-tx)", off: "var(--jv-k-dim)" };
const VUES = { on: "var(--jv-tx2)", off: "var(--jv-ol-bd)" };
const TICK = { fontSize: 12, fill: "var(--jv-tx3)" };
const GRILLE = "var(--jv-line)";
const MARGE = { top: 4, right: 8, left: 0, bottom: 0 };

type Pret = Extract<VentesEtPostsParJour, { configured: true }>;

/** « 2026-11-10 » → « 10/11 » (axe). Le jour vient du serveur, déjà en Paris. */
function jourCourt(jour: string): string {
  const [, m, d] = jour.split("-");
  return `${d}/${m}`;
}

/** « 2026-11-10 » → « Lundi 10 novembre ». L'UTC neutralise le fuseau du navigateur. */
function jourLong(jour: string, loc: string): string {
  const s = new Date(`${jour}T12:00:00Z`).toLocaleDateString(loc, {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Date de publication (ms) → « 08/11 », jour de Paris. */
function publieLe(ms: number, loc: string): string {
  return new Date(ms).toLocaleDateString(loc, {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Europe/Paris",
  });
}

/** Le jour qu'on ouvre d'abord : celui qui a fait le plus de nouvelles ventes (le plus récent à égalité). */
function jourDuPic(jours: readonly JourVentesPosts[]): string | null {
  let pic: JourVentesPosts | null = null;
  for (const j of jours) {
    if (pic === null || j.nouvelles >= pic.nouvelles) pic = j;
  }
  return pic?.jour ?? null;
}

function InfoBulle({
  active,
  label,
  data,
}: {
  active?: boolean;
  label?: string | number;
  data: Pret;
}) {
  const t = useTranslations("admin.money.VentesParJour");
  const loc = useLocale();
  if (!active || typeof label !== "string") return null;
  const j = data.jours.find((x) => x.jour === label);
  if (!j) return null;
  return (
    // La bulle sombre de la maquette (`.tip2`), posée par Recharts : pas de position absolue.
    <div className="tip2 jv-argent-tip">
      <div className="h">
        <i />
        {jourLong(j.jour, loc)}
      </div>
      <div className="r">
        <b>
          {t("ventesDuJour", { count: j.nouvelles })}
          {j.netNouvelles !== null ? ` · ${formatMoney(j.netNouvelles, data.currency, loc)}` : ""}
        </b>
      </div>
      <div className="r">
        {t("bulleAutres", {
          montant: j.netAutres !== null ? formatMoney(j.netAutres, data.currency, loc) : "—",
        })}
      </div>
      <div className="r">{t("vuesDuJour", { vues: formatNumber(j.vues, loc) })}</div>
    </div>
  );
}

export function VentesParJourPanel() {
  const t = useTranslations("admin.money.VentesParJour");
  const loc = useLocale();
  const charger = useProjectAction(api.ventesParJour.getVentesEtPostsParJour);
  const [periode, setPeriode] = useState<Periode>(30);
  const memoire = useRef(new Map<Periode, VentesEtPostsParJour>());
  const [resultat, setResultat] = useState<{
    periode: Periode;
    data: VentesEtPostsParJour;
  } | null>(null);
  const [erreur, setErreur] = useState<{ periode: Periode; message: string } | null>(null);
  const [jourChoisi, setJourChoisi] = useState<string | null>(null);

  useEffect(() => {
    const deja = memoire.current.get(periode);
    if (deja !== undefined) {
      setResultat({ periode, data: deja });
      return;
    }
    let annule = false;
    charger({ jours: periode })
      .then((data) => {
        memoire.current.set(periode, data);
        if (!annule) setResultat({ periode, data });
      })
      .catch((e: unknown) => {
        if (!annule) {
          setErreur({ periode, message: e instanceof Error ? e.message : String(e) });
        }
      });
    return () => {
      annule = true;
    };
    // `charger` change à chaque rendu (hook projet) : seule la période relance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periode]);

  const lu = resultat !== null && resultat.periode === periode ? resultat.data : null;
  const data = lu !== null && lu.configured ? lu : null;
  const echec = erreur !== null && erreur.periode === periode ? erreur.message : null;

  const jour = useMemo(() => {
    if (data === null) return null;
    const choisi = jourChoisi === null ? undefined : data.jours.find((j) => j.jour === jourChoisi);
    const pic = jourDuPic(data.jours);
    return choisi ?? data.jours.find((j) => j.jour === pic) ?? null;
  }, [data, jourChoisi]);

  const fiches = useMemo(
    () => new Map((data?.posts ?? []).map((p) => [p.publicationId, p])),
    [data],
  );

  const totaux = useMemo(() => {
    if (data === null) return null;
    let nouvelles = 0;
    let netNouvelles = 0;
    let netAutres = 0;
    let vues = 0;
    for (const j of data.jours) {
      nouvelles += j.nouvelles;
      netNouvelles += j.netNouvelles ?? 0;
      netAutres += j.netAutres ?? 0;
      vues += j.vues;
    }
    const r2 = (x: number) => Math.round(x * 100) / 100;
    return { nouvelles, netNouvelles: r2(netNouvelles), netAutres: r2(netAutres), vues };
  }, [data]);

  // Montants inexploitables (deux devises sans taux) : les barres comptent les
  // ventes au lieu de les chiffrer — le compte, lui, reste juste.
  const enMontant = data !== null && !data.mixedCurrency;
  const choisir = (e: { activeLabel?: string | number }) => {
    if (typeof e?.activeLabel === "string") setJourChoisi(e.activeLabel);
  };
  const argent = (n: number | null) =>
    n === null || data === null ? "—" : formatMoney(n, data.currency, loc);

  return (
    <div className="flex flex-col gap-[18px]" data-testid="ventes-par-jour">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="mut text-[14px]">
          {data !== null
            ? t("periode", {
                du: jourLong(data.du, loc).toLowerCase(),
                au: jourLong(data.au, loc).toLowerCase(),
              })
            : t("periodeAttente")}
        </p>
        <div
          role="group"
          aria-label={t("periodeGroupe")}
          className="seg jv-argent-seg"
        >
          {PERIODES.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={periode === p}
              onClick={() => {
                setPeriode(p);
                setJourChoisi(null);
              }}
            >
              {t("jours", { n: p })}
            </button>
          ))}
        </div>
      </div>

      {echec !== null ? (
        <div className="jv-argent-alert a flex items-start gap-2.5">
          <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
          <div>
            <div className="font-semibold">{t("echec")}</div>
            <div className="text-[13px] opacity-90">{echec}</div>
          </div>
        </div>
      ) : lu !== null && !lu.configured ? (
        <p className="mut text-[14px]">{t("nonConfigure")}</p>
      ) : data === null || totaux === null ? (
        <div className="space-y-3">
          <Skeleton className="h-10 w-2/3 rounded-[14px]" />
          <Skeleton className="h-64 w-full rounded-[18px]" />
        </div>
      ) : (
        <>
          <div className="tiles">
            <div className="tile">
              <div className="tl">{t("nouvellesVentes")}</div>
              <div className="tv tabular-nums">
                {formatNumber(totaux.nouvelles, loc)}
                {enMontant && <span className="tg v">{argent(totaux.netNouvelles)}</span>}
              </div>
            </div>
            <div className="tile">
              <div className="tl">{t("autresPaiements")}</div>
              <div className="tv tabular-nums">{enMontant ? argent(totaux.netAutres) : "—"}</div>
            </div>
            <div className="tile">
              <div className="tl">{t("vuesGagnees")}</div>
              <div className="tv tabular-nums">{formatNumber(totaux.vues, loc)}</div>
            </div>
          </div>

          <div className="space-y-1">
            <div className="mut text-[14px] font-medium">
              {enMontant ? t("grapheVentesNet") : t("grapheVentesNombre")}
            </div>
            <div className="h-44 cursor-pointer" data-testid="graphe-ventes">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.jours} margin={MARGE} onClick={choisir}>
                  <CartesianGrid strokeDasharray="3 3" stroke={GRILLE} vertical={false} />
                  <XAxis
                    dataKey="jour"
                    tick={TICK}
                    axisLine={{ stroke: GRILLE }}
                    tickLine={false}
                    tickFormatter={jourCourt}
                    minTickGap={16}
                  />
                  <YAxis
                    tick={TICK}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                    allowDecimals={enMontant}
                    tickFormatter={(x: number) =>
                      enMontant ? formatMoneyWhole(x, data.currency, loc) : formatNumber(x, loc)
                    }
                  />
                  <Tooltip
                    cursor={{ fill: "var(--jv-row-hov)" }}
                    content={(p) => <InfoBulle active={p.active} label={p.label} data={data} />}
                  />
                  <Bar
                    dataKey={enMontant ? "netNouvelles" : "nouvelles"}
                    radius={[6, 6, 0, 0]}
                    maxBarSize={28}
                    isAnimationActive={false}
                  >
                    {data.jours.map((j) => (
                      <Cell key={j.jour} fill={j.jour === jour?.jour ? VENTES.on : VENTES.off} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="space-y-1">
            <div className="mut text-[14px] font-medium">{t("grapheVues")}</div>
            <div className="h-28 cursor-pointer" data-testid="graphe-vues">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.jours} margin={MARGE} onClick={choisir}>
                  <CartesianGrid strokeDasharray="3 3" stroke={GRILLE} vertical={false} />
                  <XAxis
                    dataKey="jour"
                    tick={TICK}
                    axisLine={{ stroke: GRILLE }}
                    tickLine={false}
                    tickFormatter={jourCourt}
                    minTickGap={16}
                  />
                  <YAxis
                    tick={TICK}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                    tickFormatter={(x: number) =>
                      x >= 1000
                        ? t("milliers", { n: formatNumber(Math.round(x / 1000), loc) })
                        : formatNumber(x, loc)
                    }
                  />
                  <Tooltip
                    cursor={{ fill: "var(--jv-row-hov)" }}
                    content={(p) => <InfoBulle active={p.active} label={p.label} data={data} />}
                  />
                  <Bar dataKey="vues" radius={[6, 6, 0, 0]} maxBarSize={28} isAnimationActive={false}>
                    {data.jours.map((j) => (
                      <Cell key={j.jour} fill={j.jour === jour?.jour ? VUES.on : VUES.off} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="mut3 text-[13px]">{t("cliquer")}</p>
          </div>

          {jour !== null && (
            <div className="flex flex-col gap-3 border-t border-[var(--jv-line)] pt-4" data-testid="ventes-jour-detail">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="text-[16px] font-semibold">{jourLong(jour.jour, loc)}</div>
                <div className="mut text-[13.5px]">
                  <span className="font-semibold text-[var(--jv-tx)]">
                    {t("ventesDuJour", { count: jour.nouvelles })}
                    {jour.netNouvelles !== null ? ` · ${argent(jour.netNouvelles)}` : ""}
                  </span>
                  {" · "}
                  {t("autresDuJour", { montant: argent(jour.netAutres) })}
                  {" · "}
                  {t("vuesDuJour", { vues: formatNumber(jour.vues, loc) })}
                </div>
              </div>

              {jour.posts.length === 0 ? (
                <p className="mut text-[14px]">{t("aucuneVue")}</p>
              ) : (
                <div className="tw">
                  <table className="tb">
                    <thead>
                      <tr>
                        <th scope="col">{t("colPost")}</th>
                        <th scope="col" className="hidden sm:table-cell">{t("colFormat")}</th>
                        <th scope="col" className="nu hidden sm:table-cell">
                          {t("colPublie")}
                        </th>
                        <th scope="col" className="nu">{t("colVues")}</th>
                        <th scope="col" className="nu">{t("colPart")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {jour.posts.map((p) => {
                        const f = fiches.get(p.publicationId);
                        const part = jour.vues > 0 ? Math.round((p.vues / jour.vues) * 100) : 0;
                        return (
                          <tr key={p.publicationId}>
                            <td className="align-top">
                              <div className="font-medium">{f?.createatrice ?? "—"}</div>
                              {f?.url ? (
                                <a
                                  href={f.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="mut inline-flex items-center gap-1 text-[13.5px] hover:text-[var(--jv-tx)]"
                                  title={f.titre}
                                >
                                  {f.compte} · <PlatformLabel plateforme={f.plateforme} />
                                  <ExternalLinkIcon className="size-3" />
                                </a>
                              ) : (
                                <span className="mut text-[13.5px]">
                                  {f ? (
                                    <>
                                      {f.compte} · <PlatformLabel plateforme={f.plateforme} />
                                    </>
                                  ) : (
                                    t("postSupprime")
                                  )}
                                </span>
                              )}
                              {/* Sur téléphone, le format passe sous le compte : sa colonne est masquée. */}
                              {f?.format && (
                                <div className="mut3 text-[12.5px] sm:hidden">{f.format}</div>
                              )}
                            </td>
                            <td className="mut hidden align-top sm:table-cell">
                              {f?.format ?? "—"}
                            </td>
                            <td className="nu mut hidden align-top tabular-nums sm:table-cell">
                              {f ? publieLe(f.publieLe, loc) : "—"}
                            </td>
                            <td className="nu align-top tabular-nums">
                              {formatNumber(p.vues, loc)}
                              {p.vuesEstimees > 0 && (
                                <div className="mut3 text-[12px]">
                                  {t("estimeDuPost", { n: formatNumber(p.vuesEstimees, loc) })}
                                </div>
                              )}
                            </td>
                            <td className="nu align-top">
                              <div className="flex items-center justify-end gap-2">
                                <div className="hidden h-1.5 w-12 overflow-hidden rounded-full bg-[var(--jv-pg-track)] sm:block">
                                  <div
                                    className="h-full rounded-full"
                                    style={{ width: `${part}%`, background: VENTES.on }}
                                  />
                                </div>
                                <span className="w-10 text-right tabular-nums">
                                  {t("part", { pct: part })}
                                </span>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {jour.vuesEstimees > 0 && (
                <p className="mut3 text-[13px]">
                  {t("estimeDuJour", {
                    n: formatNumber(jour.vuesEstimees, loc),
                    pct: jour.vues > 0 ? Math.round((jour.vuesEstimees / jour.vues) * 100) : 0,
                  })}
                </p>
              )}
            </div>
          )}

          <p className="jv-argent-note">
            <InfoIcon className="i" aria-hidden />
            <span>{t("avertissement")}</span>
          </p>
        </>
      )}
    </div>
  );
}
