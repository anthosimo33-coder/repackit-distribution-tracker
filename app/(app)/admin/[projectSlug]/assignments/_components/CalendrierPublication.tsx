"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameMonth,
  startOfMonth,
  startOfWeek,
  subMonths,
} from "date-fns";
import { useTranslations } from "next-intl";
import {
  compareByWindowStart,
  formatPostWindow,
  formatWindowStart,
} from "@/convex/postWindow";
import type { Id } from "@/convex/_generated/dataModel";
import { teinteAvatar } from "@/components/creators/CreatorAvatar";
import { VisageAv } from "@/components/creators/VisageAv";
import { classeDrapeau } from "@/components/analytics/hub/marketVerdictUi";
import {
  CALENDAR_STATUS_META,
  type CalendarStatusFilter,
  type CalendarStatusVisual,
} from "@/components/calendar/calendar-status-meta";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  calendarStatus,
  isOnPublicationCalendar,
  isSameLocalDay,
  onTimeTally,
  plannedDayKey,
  type CalendarStatus,
} from "@/lib/calendar-status";
import { teinteDePost, type TeinteCalendrier } from "@/lib/calendrier-teinte";
import { countryFlag } from "@/lib/countries";
import { dateFnsLocale, WEEKDAY_KEYS } from "@/lib/date-fns-locale";
import { useIsCompact } from "@/lib/use-media-query";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useLabel } from "@/lib/use-label";
import { cn } from "@/lib/utils";

/**
 * CALENDRIER DE PUBLICATION de la page Assignments (vue « Calendrier ») —
 * retouche du 10/12/2026, d'après la maquette validée par le fondateur.
 *
 * Remplace l'ancien `components/admin/AssignmentsCalendar` : mêmes données, mêmes calculs, mêmes fonctions —
 * rappel du jour, taux à l'heure, navigation mensuelle, filtre de statut,
 * ouverture d'un livrable, panneau du jour sur téléphone. Ce qui change, c'est
 * ce que l'œil lit :
 *   - le JOUR COURANT saute aux yeux : case cerclée (2 px) avec une lueur,
 *     pilule pleine « Aujourd'hui 10 », en-tête de colonne en pilule pleine ;
 *     le noir/blanc pur lui est réservé, les couleurs vont aux statuts ;
 *   - un post PUBLIÉ est une case VERTE en entier, même hors date — l'écart
 *     s'écrit en étiquette (« +1 j » ambre, « −1 j » violette) ; « prévu
 *     aujourd'hui » est ambre, « manqué » rouge, « prévu » neutre en pointillés
 *     (cf `lib/calendrier-teinte`) ;
 *   - la case d'un post : photo du créateur, prénom, heure (si elle existe),
 *     qui publie ; puis drapeau, @compte, statut. La case ENTIÈRE ouvre le
 *     livrable (plus d'icône de lien externe : la fiche porte les liens).
 * Le taux à l'heure reste STRICT (statut calendrier, pas la teinte).
 */

/** Ligne d'assignment minimale attendue par le calendrier (sous-ensemble du
 *  retour de la liste de pilotage — passer la row complète est compatible). */
export type CalendarAssignmentRow = {
  _id: Id<"assignments">;
  creatorId: string;
  creatorName: string;
  /** Fuseau du créateur — `null`/absent = inconnu ⇒ repli sur Paris. */
  creatorTimezone?: string | null;
  formatName: string | null;
  scriptCampaignName?: string | null;
  postDate?: number;
  /** Créneau horaire — heure de début sur la case, créneau complet au survol. */
  postWindow?: { startMin: number; endMin: number };
  postedAt: number | null;
  /** Statut de PRODUCTION — une mission abandonnée ne figure plus au calendrier. */
  status: string;
  /** Compte GÉRÉ par l'équipe (dénormalisé) → marqueur « qui publie ». */
  managedByAdmin?: boolean;
  /** Cibles (1 vidéo → N posts) : plateforme + compte (handle + pays) + URL publiée. */
  targets: {
    platform: string;
    accountHandle: string | null;
    country?: string | null;
    publishedUrl?: string | null;
  }[];
};

/** Filtre de STATUT CALENDRIER partagé depuis la page (statut strict). */
export type { CalendarStatusFilter };

type Planifie = {
  row: CalendarAssignmentRow;
  status: CalendarStatusVisual;
  teinte: TeinteCalendrier;
  decalage: number | null;
};

const ON_TIME_THRESHOLD = 0.8; // sous ce taux → le chiffre passe au rouge.

function rowLabel(r: CalendarAssignmentRow): string {
  return r.scriptCampaignName ?? r.formatName ?? "—";
}

/** Handle affiché préfixé « @ » (les handles sont stockés sans). */
function atHandle(h: string | null): string | null {
  if (!h) return null;
  return h.startsWith("@") ? h : `@${h}`;
}

/** Première lettre en capitale (« décembre 2026 » → « Décembre 2026 »). */
function majuscule(s: string): string {
  return s.charAt(0).toLocaleUpperCase() + s.slice(1);
}

/** Initiale du rond, quand le créateur n'a pas de photo. */
function initiale(nom: string): string {
  const c = nom.trim().charAt(0);
  return c ? c.toUpperCase() : "?";
}

// ── Pictogrammes de la maquette (traits 24 × 24, style `.jv svg.i`) ─────────
function Ic({ d, className }: { d: string; className?: string }) {
  return (
    <svg className={cn("i", className)} viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
const P_CALENDRIER =
  "M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM4 10h16M8 3v4M16 3v4";
const P_PRECEDENT = "M15 6l-6 6 6 6";
const P_SUIVANT = "M9 6l6 6-6 6";
/** Qui publie : le créateur (silhouette) ou l'équipe (immeuble). */
const P_CREATEUR = "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20a7 7 0 0 1 14 0";
const P_EQUIPE =
  "M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 9h4a1 1 0 0 1 1 1v11M8 8h3M8 12h3M8 16h3M3 21h18";
/** Icône de statut, par teinte. */
const P_TEINTE: Record<TeinteCalendrier, string> = {
  ok: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 12.5l2.4 2.4 4.6-5",
  due: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  ko: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 8v5M12 16h.01",
  plan: `${P_CALENDRIER}M12 13v3l2 1`,
};

/** Le grain de la carte « mesh », tel que la maquette le pose. */
function Grain() {
  return (
    <svg className="grain" aria-hidden="true">
      <filter id="jv-missions-grain-today">
        <feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves={3} stitchTiles="stitch" /* i18n-exempt: valeur d'attribut SVG */ />
        <feColorMatrix type="saturate" values="0" />
      </filter>
      <rect width="100%" height="100%" filter="url(#jv-missions-grain-today)" /* i18n-exempt: référence de filtre SVG */ />
    </svg>
  );
}

export function CalendrierPublication({
  rows,
  now,
  onOpen,
  statusFilter = "all",
}: {
  rows: CalendarAssignmentRow[];
  now: number;
  onOpen: (id: Id<"assignments">) => void;
  statusFilter?: CalendarStatusFilter;
}) {
  const loc = useIntlLocale();
  const tA = useTranslations("admin.assignments.AssignmentsCalendar");
  const tP = useTranslations("admin.assignments.CalendarPost");
  const twd = useTranslations("calendar.weekday");
  const tLabel = useLabel();
  const [currentMonth, setCurrentMonth] = useState(() => new Date(now));
  // Sous 768 px, une case de la grille fait ~46 px de large : la case
  // détaillée y devient illisible. La grille passe alors en DENSITÉ (numéro +
  // pastilles de couleur) et le détail du jour s'ouvre dans un panneau.
  const compact = useIsCompact();
  const [dayKey, setDayKey] = useState<string | null>(null);
  const nf = useMemo(() => new Intl.NumberFormat(loc), [loc]);

  // Le jour COURANT, en étiquette de Paris — la même lecture que le rangement
  // des posts (`plannedDayKey`) : une case = un jour prévu, pour tout lecteur.
  const todayKey = plannedDayKey(now);
  const todayRef = useRef<HTMLDivElement | null>(null);
  const scrollAfterRender = useRef(false);

  // Rows planifiées (avec date de post) + statut strict + teinte. Les missions
  // ABANDONNÉES sortent ici, avant tout : ni case, ni compteur, ni rappel.
  const calendarRows = useMemo(() => rows.filter(isOnPublicationCalendar), [rows]);
  const planned = useMemo<Planifie[]>(
    () =>
      calendarRows
        .filter((r): r is CalendarAssignmentRow & { postDate: number } => r.postDate != null)
        .map((r) => {
          // Le verdict se prend dans le fuseau du CRÉATEUR : une publication
          // du 8 au soir à New York n'est pas « en retard » parce qu'il est
          // déjà le 9 à Paris.
          const status = calendarStatus({
            postDate: r.postDate,
            postedAt: r.postedAt,
            now,
            timeZone: r.creatorTimezone,
          }) as Exclude<CalendarStatus, "none">;
          return {
            row: r,
            status,
            ...teinteDePost({
              status,
              postDate: r.postDate,
              postedAt: r.postedAt,
              now,
              timeZone: r.creatorTimezone,
            }),
          };
        }),
    [calendarRows, now],
  );

  // Filtre de statut calendrier : masque les cases hors statut. Les stats et
  // le rappel du jour restent sur l'ensemble `planned` (sinon le taux devient
  // trivial : filtrer « en retard » donnerait 0 % à l'heure).
  const visible = useMemo(
    () => (statusFilter === "all" ? planned : planned.filter((p) => p.status === statusFilter)),
    [planned, statusFilter],
  );

  /**
   * Livrables SANS DATE DE PUBLICATION — hors des compteurs et de la grille,
   * dits en clair sous le calendrier pour que l'en-tête de la page se recoupe.
   */
  const sansDate = useMemo(() => {
    const nus = calendarRows.filter((r) => r.postDate == null);
    return { total: nus.length, aFaire: nus.filter((r) => r.postedAt == null).length };
  }, [calendarRows]);
  // Les ABANDONNÉES restent comptées dans l'en-tête de la page (partagé avec
  // la liste qui les montre) : la note les nomme.
  const abandonnees = rows.length - calendarRows.length;

  // LE décompte partagé (convex/calendarStatus.onTimeTally) : les notifications
  // de retard et l'outil MCP `planning` lisent le même, sur les mêmes lignes.
  const stats = useMemo(
    () =>
      onTimeTally(
        planned.map(({ row }) => ({
          postDate: row.postDate,
          postedAt: row.postedAt,
          timeZone: row.creatorTimezone,
        })),
        now,
      ),
    [planned, now],
  );

  // Rappel « aujourd'hui » : posts prévus aujourd'hui (Paris), à publier et
  // déjà publiés. Sur `planned`, indépendant du filtre de statut.
  const { todayToPublish, todayPublished } = useMemo(() => {
    let aPublier = 0;
    let publies = 0;
    for (const { row } of planned) {
      if (row.postDate == null || !isSameLocalDay(row.postDate, now)) continue;
      if (row.postedAt == null) aPublier++;
      else publies++;
    }
    return { todayToPublish: aPublier, todayPublished: publies };
  }, [planned, now]);

  const days = useMemo(() => {
    const gridStart = startOfWeek(startOfMonth(currentMonth), { weekStartsOn: 1 });
    const gridEnd = endOfWeek(endOfMonth(currentMonth), { weekStartsOn: 1 });
    return eachDayOfInterval({ start: gridStart, end: gridEnd });
  }, [currentMonth]);
  /** Colonne du jour courant dans la grille affichée, ou -1 (autre mois). */
  const todayCol = days.findIndex((d) => format(d, "yyyy-MM-dd") === todayKey) % 7;

  const byDay = useMemo(() => {
    const map = new Map<string, Planifie[]>();
    for (const item of visible) {
      const key = plannedDayKey(item.row.postDate!);
      const arr = map.get(key);
      if (arr) arr.push(item);
      else map.set(key, [item]);
    }
    // ORDRE INTRA-JOUR : midi en haut, soir en bas ; les sans-créneau finissent
    // derniers (pas d'heure ⇒ pas de place dans la chronologie).
    for (const arr of map.values()) arr.sort((x, y) => compareByWindowStart(x.row, y.row));
    return map;
  }, [visible]);

  /** Posts du jour ouvert dans le panneau (téléphone). */
  const dayItems = dayKey ? (byDay.get(dayKey) ?? []) : [];

  // « Voir le jour » / « Aujourd'hui » : la grille revient au mois courant, et
  // « Voir le jour » amène la case du jour à l'écran (le panneau du jour sur
  // téléphone). Le défilement attend le rendu du mois quand il faut en changer.
  const thisMonth = isSameMonth(currentMonth, new Date(now));
  useEffect(() => {
    if (!scrollAfterRender.current) return;
    scrollAfterRender.current = false;
    todayRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [currentMonth]);
  function voirLeJour() {
    if (compact && (byDay.get(todayKey)?.length ?? 0) > 0) {
      setDayKey(todayKey);
      return;
    }
    if (thisMonth) {
      todayRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      scrollAfterRender.current = true;
      setCurrentMonth(new Date(now));
    }
  }

  const rateAlert = stats.rate != null && stats.rate < ON_TIME_THRESHOLD;
  const statusLabel =
    statusFilter === "all" ? null : tLabel(CALENDAR_STATUS_META[statusFilter].labelKey);
  // Taux sous l'objectif → rouge ; au-dessus → vert. Sans post passé, gris.
  const rateTone = stats.rate == null ? "mut3" : rateAlert ? "neg" : "pos";
  // i18n-exempt: « EEEE d MMMM » est un MASQUE date-fns, pas du texte
  const todayLabel = format(new Date(now), "EEEE d MMMM", { locale: dateFnsLocale(loc) });
  const horsDate = stats.late + stats.early + stats.missed;

  return (
    <div className="flex flex-col gap-4">
      <section className="row">
        {/* Rappel « aujourd'hui » — le geste du jour, avant les statistiques. */}
        <article className="mesh" style={{ flex: "1 1 320px" }} data-testid="calendar-today-reminder">
          <Grain />
          <div className="mh">
            <span className="mic">
              <Ic d={P_CALENDRIER} className="l" />
            </span>
            <div className="min-w-0">
              <h2>{tA("aujourdhuiTitre")}</h2>
              <p className="first-letter:uppercase">{todayLabel}</p>
            </div>
          </div>
          <div className="mb">
            <div>
              {todayToPublish > 0 ? (
                // Le nombre et « posts à publier » dans le MÊME bloc : la phrase
                // se lit d'un tenant (lecteurs d'écran, specs). La maquette
                // n'écrit pas « posts » à l'écran : le mot reste pour l'oreille.
                // (Pas de texte riche : les catalogues refusent les balises.)
                <div className="mbig">
                  {nf.format(todayToPublish)}
                  <span className="sr-only"> {tA("motPosts", { count: todayToPublish })}</span>{" "}
                  {tA("aPublierSuffixe")}
                </div>
              ) : (
                <p className="jv-missions-mnone">{tA("rienAPublierAujourdHui")}</p>
              )}
              <span className="mchip">{tA("dejaPublies", { count: todayPublished })}</span>
            </div>
            <button type="button" className="wp" onClick={voirLeJour}>
              {tA("voirLeJour")}
            </button>
          </div>
        </article>

        {/* Taux à l'heure — un grand chiffre, puis trois tuiles dont la pastille
            reprend la couleur de case qu'elles comptent. */}
        <article className="card" style={{ flex: "2 1 560px" }}>
          <div className="ch">
            <span className="cti">{tA("tauxALHeure")}</span>
            <div className="ca">
              {/* Le taux passe au rouge sous un seuil — autant dire lequel. */}
              <span className="tg v">{tA("objectif", { value: Math.round(ON_TIME_THRESHOLD * 100) })}</span>
            </div>
          </div>
          <div className="kl">
            <span className={cn("big m", rateTone)}>
              {stats.rate == null ? "—" : `${Math.round(stats.rate * 100)} %`}
            </span>
            {/* Le détail des hors date suit le décompte des posts passés, sur la
                même ligne : la tuile « Hors date + manqués » garde la hauteur de
                ses voisines (maquette) sans perdre la répartition. */}
            <span className="mut">
              {tA("postsPasses", { onTime: stats.onTime, past: stats.past })}
              {horsDate > 0 && (
                <span className="jv-missions-kd">
                  {tA("horsDateManque", { late: stats.late, early: stats.early, missed: stats.missed })}
                </span>
              )}
            </span>
          </div>
          <div className="tiles">
            <div className="tile">
              <span className="tl">
                <i className="jv-missions-sw ok" aria-hidden />
                {tA("publiesALHeure")}
              </span>
              <span className="tv">{nf.format(stats.onTime)}</span>
            </div>
            <div className="tile">
              {/* Tout ce qui fait baisser le taux : publié un autre jour (en
                  avance OU en retard) et manqué — détaillé sous le taux. */}
              <span className="tl">
                <i className="jv-missions-sw ko" aria-hidden />
                {tA("horsDateManques")}
              </span>
              <span className={cn("tv", horsDate > 0 && "neg")}>{nf.format(horsDate)}</span>
            </div>
            <div className="tile">
              <span className="tl">
                <i className="jv-missions-sw plan" aria-hidden />
                {tA("aVenir")}
              </span>
              <span className="tv">{nf.format(stats.scheduled)}</span>
            </div>
          </div>
        </article>
      </section>

      {/* Grille mensuelle */}
      <section className="card">
        <div className="ch">
          {/* Majuscule posée ici : `.cti` est en inline-flex, où `::first-letter`
              ne s'applique pas (« décembre 2026 » restait en minuscule). */}
          <span className="cti">{majuscule(format(currentMonth, "MMMM yyyy", { locale: dateFnsLocale(loc) }))}</span>
          <div className="ca">
            <button type="button" className="ol" onClick={() => setCurrentMonth(new Date(now))}>
              <Ic d={P_CALENDRIER} className="s" />
              {tA("aujourdhuiTitre")}
            </button>
            <button
              type="button"
              className="ib sm"
              aria-label={tA("moisPrecedent")}
              onClick={() => setCurrentMonth((m) => subMonths(m, 1))}
            >
              <Ic d={P_PRECEDENT} />
            </button>
            <button
              type="button"
              className="ib sm"
              aria-label={tA("moisSuivant")}
              onClick={() => setCurrentMonth((m) => addMonths(m, 1))}
            >
              <Ic d={P_SUIVANT} />
            </button>
          </div>
        </div>

        {/* LÉGENDE des couleurs, en tête — sur les deux formats. L'étiquette
            d'écart se lit avec son mot (« En retard », « En avance ») : c'est
            elle qui distingue désormais les publiés hors date. Le marqueur de
            PROPRIÉTÉ dit à qui incombe le geste. Chaque libellé a son propre
            élément : il se retrouve tel quel (lecteurs d'écran, specs). */}
        <div className="jv-missions-lgx" role="list" aria-label={tA("legende")}>
          <span role="listitem">
            <i className="jv-missions-sw ok" aria-hidden />
            <span>{tA("lgPublie")}</span>
          </span>
          <span role="listitem">
            <span className="jv-missions-dt late" aria-hidden>
              {tP("decalageRetard", { n: 1 })}
            </span>
            <span>{tLabel(CALENDAR_STATUS_META.late.labelKey)}</span>
          </span>
          <span role="listitem">
            <span className="jv-missions-dt early" aria-hidden>
              {tP("decalageAvance", { n: 1 })}
            </span>
            <span>{tLabel(CALENDAR_STATUS_META.early.labelKey)}</span>
          </span>
          <span role="listitem">
            <i className="jv-missions-sw due" aria-hidden />
            <span>{tA("lgAPublierAujourdhui")}</span>
          </span>
          <span role="listitem">
            <i className="jv-missions-sw ko" aria-hidden />
            <span>{tLabel(CALENDAR_STATUS_META.missed.labelKey)}</span>
          </span>
          <span role="listitem">
            <i className="jv-missions-sw plan" aria-hidden />
            <span>{tLabel(CALENDAR_STATUS_META.scheduled.labelKey)}</span>
          </span>
          <span className="sep" aria-hidden />
          <span role="listitem">
            <Ic d={P_CREATEUR} />
            <span>{tA("leCreateurPublie")}</span>
          </span>
          <span role="listitem">
            <Ic d={P_EQUIPE} />
            <span>{tA("tuPublies")}</span>
          </span>
        </div>

        <div className={cn("jv-missions-grille", compact && "dense")}>
          {WEEKDAY_KEYS.map((w, i) => (
            <div key={w} className={cn("jv-missions-wdx", i === todayCol && "now")}>
              {twd(w)}
            </div>
          ))}
          {days.map((day) => {
            const key = format(day, "yyyy-MM-dd");
            const items = byDay.get(key) ?? [];
            const inMonth = isSameMonth(day, currentMonth);
            const today = key === todayKey;
            const past = inMonth && !today && key < todayKey;
            // i18n-exempt: « d MMMM » est un MASQUE date-fns, pas du texte
            const dayLabel = format(day, "d MMMM", { locale: dateFnsLocale(loc) });

            // ── Téléphone : la case est un RÉSUMÉ cliquable ────────────────
            // Numéro + une pastille par post (couleur de la case, plafonnées à
            // quatre puis « +N ») ; le détail s'ouvre dans le panneau du jour.
            if (compact) {
              const shown = items.slice(0, 4);
              const reste = items.length - shown.length;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={items.length === 0}
                  onClick={() => setDayKey(key)}
                  aria-label={
                    items.length === 0
                      ? tA("aucunPost", { value: dayLabel })
                      : tA("post2", { value: dayLabel, count: items.length })
                  }
                  className={cn("jv-missions-jdm", !inMonth && "out", past && "past", today && "today")}
                >
                  <span className="jv-missions-num">{format(day, "d")}</span>
                  {items.length > 0 && (
                    <span className="dots">
                      {shown.map(({ row, teinte }) => (
                        <i key={row._id} className={teinte} aria-hidden />
                      ))}
                      {reste > 0 && <em>+{reste}</em>}
                    </span>
                  )}
                </button>
              );
            }

            return (
              <div
                key={key}
                ref={today ? todayRef : undefined}
                className={cn("jv-missions-jour", !inMonth && "out", past && "past", today && "today")}
              >
                {today ? (
                  // Le jour COURANT : pilule pleine « Aujourd'hui 10 » à la place
                  // du numéro — on sait d'un regard si la grille montre le jour.
                  <span className="jv-missions-tdh">
                    {tA("aujourdhuiTitre")}
                    <b>{format(day, "d")}</b>
                  </span>
                ) : (
                  <span className="jv-missions-num">{format(day, "d")}</span>
                )}
                {/* Vue de pilotage : TOUS les posts du jour, sans « +N » ni
                    défilement interne (13 à 17 posts par jour sur Snytch en
                    décembre : un défilement par case cachait la moitié de la
                    journée). Seul un jour hors norme (~25 posts) défile. */}
                {items.length > 0 && (
                  <div className="jv-missions-posts2">
                    {items.map((p) => (
                      <CasePost key={p.row._id} p={p} onOpen={onOpen} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex flex-col gap-1.5 border-t border-[var(--jv-line)] pt-4">
          {/* Le jour de référence est épinglé sur Paris (dates de post posées à
              minuit Paris, notifications de retard côté serveur) : dit en clair. */}
          <p className="jv-missions-note">
            {tA("statutsCalculesEnHeureDe")}
            {sansDate.total > 0 && ` ${tA("sansDate", { total: sansDate.total, aFaire: sansDate.aFaire })}`}
            {abandonnees > 0 && ` ${tA("abandonnees", { total: abandonnees })}`}
          </p>
          <p className="jv-missions-note">
            {tA("visibleCount", {
              count: visible.length,
              status: statusLabel ? `« ${statusLabel} »` : tA("planifie", { count: visible.length }),
            })}
          </p>
        </div>
      </section>

      {/* Détail d'un JOUR (téléphone) — les cases à pleine largeur. Ouvrir un
          livrable ferme d'abord ce panneau : deux feuilles empilées se
          recouvrent, et on ne saurait plus laquelle ESC referme. */}
      <Sheet open={dayKey !== null} onOpenChange={(o) => !o && setDayKey(null)}>
        <SheetContent
          side="bottom"
          className="jv jv-missions-dlg max-h-[80vh] gap-0 rounded-t-[28px] p-0"
          data-testid="calendar-day-sheet"
        >
          <SheetHeader className="gap-1 border-b border-[var(--jv-line)] px-6 pt-6 pb-4">
            {/* `capitalize` mettrait une majuscule à CHAQUE mot : en français,
                seule la première lettre en prend une. */}
            <SheetTitle className="first-letter:uppercase">
              {dayKey
                ? // i18n-exempt: « EEEE d MMMM » est un MASQUE date-fns, pas du texte
                  format(new Date(`${dayKey}T00:00:00`), "EEEE d MMMM", { locale: dateFnsLocale(loc) })
                : ""}
            </SheetTitle>
            <SheetDescription>{tA("postPlanifie", { count: dayItems.length })}</SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-6 pt-4 pb-6">
            {dayItems.map((p) => (
              <CasePost
                key={p.row._id}
                p={p}
                large
                onOpen={(id) => {
                  setDayKey(null);
                  onOpen(id);
                }}
              />
            ))}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/**
 * La CASE d'un post dans une journée — un seul bouton : la case entière ouvre
 * le livrable. Deux tailles, MÊME composant : la grille du mois, et le panneau
 * du jour (téléphone) où la mission et le créneau complet tiennent. Le `title`
 * est le MÊME dans les deux et ne change pas avec la retouche : il porte le
 * statut STRICT (« En avance », « En retard »…) et identifie une case, y
 * compris pour les tests.
 */
function CasePost({
  p,
  onOpen,
  large = false,
}: {
  p: Planifie;
  onOpen: (id: Id<"assignments">) => void;
  large?: boolean;
}) {
  const tr = useTranslations("admin.assignments.CalendarPost");
  const tLabel = useLabel();
  const { row, status, teinte, decalage } = p;
  const managed = row.managedByAdmin === true;
  const creneau = formatPostWindow(row.postWindow);
  const heure = large ? creneau : formatWindowStart(row.postWindow);
  const title = `${row.creatorName} · ${rowLabel(row)} · ${tLabel(CALENDAR_STATUS_META[status].labelKey)}${
    creneau !== null ? ` ${tr("creneau", { creneau })}` : ""
  } · ${managed ? tr("compteGereTuPublies") : tr("compteCreatriceEllePublie")}`;
  const comptes = row.targets.map((t) => ({
    drapeau: classeDrapeau(t.country),
    emoji: countryFlag(t.country),
    label: atHandle(t.accountHandle) ?? t.platform,
  }));

  // À droite de la 1re ligne de compte : l'étiquette d'écart (publié hors
  // date), sinon l'icône de la teinte.
  const marque =
    decalage !== null ? (
      <span className={cn("jv-missions-dt", decalage > 0 ? "late" : "early")}>
        {decalage > 0
          ? tr("decalageRetard", { n: decalage })
          : tr("decalageAvance", { n: -decalage })}
      </span>
    ) : (
      <Ic d={P_TEINTE[teinte]} className="ic" />
    );

  return (
    <button
      type="button"
      onClick={() => onOpen(row._id)}
      title={title}
      className={cn("jv-missions-post", teinte, large && "w")}
    >
      <span className="l1">
        <VisageAv nom={row.creatorName} className="jv-missions-pdp" style={{ background: teinteAvatar(row.creatorName) }}>
          {initiale(row.creatorName)}
        </VisageAv>
        <span className="nm">{row.creatorName}</span>
        {/* Heure de DÉBUT seule dans la grille (le créneau complet dans le
            panneau du jour). Rien d'affiché sans créneau. */}
        {heure !== null && <span className="h">{heure}</span>}
        <Ic d={managed ? P_EQUIPE : P_CREATEUR} className="own" />
      </span>
      {/* La MISSION n'a pas sa place dans la grille (elle chasserait le nom),
          mais le panneau du jour se lit pour décider. */}
      {large && <span className="mi">{rowLabel(row)}</span>}
      {comptes.length === 0 ? (
        <span className="l2">{marque}</span>
      ) : (
        comptes.map((c, i) => (
          <span key={i} className="l2">
            {c.drapeau ? (
              <span className={c.drapeau} aria-hidden />
            ) : c.emoji ? (
              <span className="emo" aria-hidden>
                {c.emoji}
              </span>
            ) : null}
            <b>{c.label}</b>
            {i === 0 && marque}
          </span>
        ))
      )}
    </button>
  );
}
