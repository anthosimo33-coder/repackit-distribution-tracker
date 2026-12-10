"use client";

import { useMemo, useState } from "react";
import {
  formatPostWindow,
  formatWindowStart,
  compareByWindowStart,
} from "@/convex/postWindow";
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameMonth,
  isToday,
  startOfMonth,
  startOfWeek,
  subMonths,
} from "date-fns";
import {
  Building2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  PinIcon,
  UserRoundIcon,
} from "lucide-react";
import { teinteAvatar } from "@/components/creators/CreatorAvatar";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { useIsCompact } from "@/lib/use-media-query";
import {
  calendarStatus,
  isOnPublicationCalendar,
  isSameLocalDay,
  onTimeTally,
  type CalendarStatus,
} from "@/lib/calendar-status";
import {
  CALENDAR_STATUS_META,
  type CalendarStatusVisual,
} from "@/components/calendar/calendar-status-meta";
import { countryFlag } from "@/lib/countries";
import { useLabel } from "@/lib/use-label";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { dateFnsLocale, WEEKDAY_KEYS } from "@/lib/date-fns-locale";


/** Ligne d'assignment minimale attendue par le calendrier (sous-ensemble du
 *  retour listAssignments — passer la row complète est compatible). */
export type CalendarAssignmentRow = {
  _id: Id<"assignments">;
  creatorId: string;
  creatorName: string;
  /** Fuseau de la créatrice — `null`/absent = inconnu ⇒ repli sur Paris. */
  creatorTimezone?: string | null;
  formatName: string | null;
  scriptCampaignName?: string | null;
  postDate?: number;
  /** Créneau horaire (#56) — heure de début sur la vignette, créneau complet au survol. */
  postWindow?: { startMin: number; endMin: number };
  postedAt: number | null;
  /** Statut de PRODUCTION — une mission abandonnée ne figure plus au calendrier. */
  status: string;
  // Compte GÉRÉ par l'équipe (dénormalisé) → marqueur géré/créatrice sur la pastille.
  managedByAdmin?: boolean;
  // Cibles (1 vidéo → N posts) : plateforme + compte (handle + pays) + URL publiée.
  targets: {
    platform: string;
    accountHandle: string | null;
    country?: string | null;
    publishedUrl?: string | null;
  }[];
};

/** Filtre de STATUT CALENDRIER (brique B) partagé depuis la page. */
export type CalendarStatusFilter = CalendarStatusVisual | "all";

const ON_TIME_THRESHOLD = 0.8; // sous ce taux → alerte visuelle.

function rowLabel(r: CalendarAssignmentRow): string {
  return r.scriptCampaignName ?? r.formatName ?? "—";
}

/** Handle affiché préfixé « @ » (les handles sont stockés sans). */
function atHandle(h: string | null): string | null {
  if (!h) return null;
  return h.startsWith("@") ? h : `@${h}`;
}

/**
 * Vue CALENDRIER de pilotage (brique C + améliorations), fusionnée dans la page
 * Assignments. Place chaque assignment AYANT une date de post (postDate) sur son
 * jour. La pastille montre, AVANT le clic : la créatrice (pastille couleur), le
 * STATUT calendrier (couleur + icône), le COMPTE ciblé (drapeau pays + @handle,
 * pour distinguer FR/US), un marqueur GÉRÉ (équipe) vs CRÉATRICE, et un accès
 * rapide au lien de la publication si publiée. En tête : rappel « aujourd'hui » +
 * stats. Un filtre de statut calendrier (depuis la page) restreint l'affichage.
 * Stats/rappel restent calculés sur les rows FILTRÉES (créateur/format), pas sur le
 * filtre de statut (qui ne fait que masquer des pastilles). Clic sur un post → onOpen.
 */
export function AssignmentsCalendar({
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
  const twd = useTranslations("calendar.weekday");
  const tLabel = useLabel();
  const [currentMonth, setCurrentMonth] = useState(() => new Date(now));
  // Sous 768 px, une case de la grille fait ~46 px de large : la vignette
  // détaillée (nom + @compte + drapeau) y devient une colonne de pictogrammes
  // illisibles. La grille passe alors en DENSITÉ (numéro + pastilles de statut)
  // et le détail du jour s'ouvre dans un panneau, à pleine largeur.
  const compact = useIsCompact();
  const [dayKey, setDayKey] = useState<string | null>(null);

  // Rows planifiées (avec date de post) + leur statut calendrier. Les missions
  // ABANDONNÉES sortent ici, avant tout : elles gardent leur jour prévu, mais ne
  // sortiront jamais — ni pastille, ni compteur, ni rappel du jour.
  const calendarRows = useMemo(() => rows.filter(isOnPublicationCalendar), [rows]);
  const planned = useMemo(
    () =>
      calendarRows
        .filter((r) => r.postDate != null)
        .map((r) => ({
          row: r,
          status: calendarStatus({
            postDate: r.postDate,
            postedAt: r.postedAt,
            now,
            // Le verdict se prend dans le fuseau de la CRÉATRICE : une
            // publication du 8 au soir à New York n'est pas « en retard » parce
            // qu'il est déjà le 9 à Paris.
            timeZone: r.creatorTimezone,
          }) as Exclude<CalendarStatus, "none">,
        })),
    [calendarRows, now],
  );

  // Filtre de statut calendrier (B) : masque les pastilles hors statut. Les stats
  // et le rappel « aujourd'hui » restent sur l'ensemble `planned` (sinon le taux
  // devient trivial : filtrer « en retard » donnerait 0 % à l'heure).
  const visible = useMemo(
    () =>
      statusFilter === "all"
        ? planned
        : planned.filter((p) => p.status === statusFilter),
    [planned, statusFilter],
  );

  // Le dénominateur vient d'`isPastPost` (convex/calendarStatus) et non d'une
  // somme écrite ici : les notifications de retard affichent le MÊME taux, et
  // deux définitions du « passé » finiraient par ne plus compter la même chose.
  /**
   * Livrables SANS DATE DE PUBLICATION — hors de `planned`, donc absents des
   * quatre compteurs. Sur Snytch : 21 sur 492, dont cinq pas encore publiés,
   * c'est-à-dire du travail qui n'apparaît dans aucune journée et ne pourra
   * donc JAMAIS devenir « en retard ». L'en-tête annonçait 492 pendant que les
   * cartes en totalisaient 471, sans que rien n'explique l'écart.
   */
  const sansDate = useMemo(() => {
    const nus = calendarRows.filter((r) => r.postDate == null);
    return {
      total: nus.length,
      aFaire: nus.filter((r) => r.postedAt == null).length,
    };
  }, [calendarRows]);
  // Les ABANDONNÉES restent comptées dans l'en-tête de la page (« N / M
  // livrables », partagé avec la liste qui les montre) : la note les nomme, pour
  // que l'en-tête retombe sur les cartes + les sans-date, comme pour ces derniers.
  const abandonnees = rows.length - calendarRows.length;

  // LE décompte partagé (convex/calendarStatus.onTimeTally) : les notifications de
  // retard et l'outil MCP `planning` lisent le même, sur les mêmes lignes.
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

  // Rappel ADMIN « aujourd'hui » (pendant du « je poste quoi ? » créatrice) : posts
  // planifiés aujourd'hui et PAS encore publiés (= à publier). Sur `planned` (filtres
  // créateur/format appliqués), indépendant du filtre de statut.
  const todayToPublish = useMemo(
    () =>
      planned.filter(
        ({ row }) => row.postDate != null && isSameLocalDay(row.postDate, now) && row.postedAt == null,
      ).length,
    [planned, now],
  );

  const days = useMemo(() => {
    const gridStart = startOfWeek(startOfMonth(currentMonth), {
      weekStartsOn: 1,
    });
    const gridEnd = endOfWeek(endOfMonth(currentMonth), { weekStartsOn: 1 });
    return eachDayOfInterval({ start: gridStart, end: gridEnd });
  }, [currentMonth]);

  const byDay = useMemo(() => {
    const map = new Map<string, typeof visible>();
    for (const item of visible) {
      const key = format(new Date(item.row.postDate!), "yyyy-MM-dd");
      const arr = map.get(key);
      if (arr) arr.push(item);
      else map.set(key, [item]);
    }
    // ORDRE INTRA-JOUR : une case se lit comme une journée — midi en haut, soir
    // en bas. Sans ce tri l'ordre suivait l'ordre d'arrivée de la liste, qui n'a
    // aucun rapport avec l'heure de publication. Les sans-créneau finissent
    // derniers (pas d'heure ⇒ pas de place dans la chronologie).
    for (const arr of map.values()) {
      arr.sort((x, y) => compareByWindowStart(x.row, y.row));
    }
    return map;
  }, [visible]);

  /** Posts du jour ouvert dans le panneau (téléphone). */
  const dayItems = dayKey ? (byDay.get(dayKey) ?? []) : [];

  const rateAlert = stats.rate != null && stats.rate < ON_TIME_THRESHOLD;
  const statusLabel =
    statusFilter === "all" ? null : tLabel(CALENDAR_STATUS_META[statusFilter].labelKey);

  // Taux sous l'objectif → rouge ; au-dessus → vert. Sans post passé, gris.
  const rateTone = stats.rate == null ? "mut3" : rateAlert ? "neg" : "pos";
  // i18n-exempt: « EEEE d MMMM » est un MASQUE date-fns, pas du texte
  const todayLabel = format(new Date(now), "EEEE d MMMM", { locale: dateFnsLocale(loc) });

  return (
    <div className="flex flex-col gap-4">
      <section className="row">
        {/* Rappel « aujourd'hui » — pendant admin du « je poste quoi ? »
            créateur. La carte dégradée de la maquette (« Verser le dû ») : c'est
            LE geste du jour, il passe avant les statistiques. */}
        <article
          className="mesh"
          style={{ flex: "1 1 300px" }}
          data-testid="calendar-today-reminder"
        >
          <svg className="grain" aria-hidden="true">
            <filter id="jv-missions-grain-today">
              <feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves={3} stitchTiles="stitch" /* i18n-exempt: valeur d'attribut SVG */ />
              <feColorMatrix type="saturate" values="0" />
            </filter>
            <rect width="100%" height="100%" filter="url(#jv-missions-grain-today)" /* i18n-exempt: référence de filtre SVG */ />
          </svg>
          <div className="mh">
            <span className="mic">
              <PinIcon className="size-5" />
            </span>
            <div className="min-w-0">
              <h2>{tA("aujourdhuiTitre")}</h2>
              <p className="first-letter:uppercase">{todayLabel}</p>
            </div>
          </div>
          <div className="mb">
            {todayToPublish > 0 ? (
              // Le nombre et son libellé dans le MÊME bloc : « 3 posts à
              // publier » se lit d'un tenant (et les specs le lisent ainsi).
              <div>
                <div className="mbig">{todayToPublish}</div>
                <p className="jv-missions-mlab">
                  {tA("postAPublier", { todayToPublish: todayToPublish })}
                </p>
              </div>
            ) : (
              <p className="jv-missions-mnone">
                {tA("rienAPublierAujourdHui")}
              </p>
            )}
          </div>
        </article>

        {/* Stats de pilotage — recalculées selon les filtres partagés : la
            carte « Réglé depuis lundi » de la maquette, un grand chiffre (le
            taux) puis trois tuiles. */}
        <article className="card" style={{ flex: "2 1 560px" }}>
          <div className="ch">
            <span className="cti">{tA("tauxALHeure")}</span>
            <div className="ca">
              {/* Le taux passe au rouge sous un seuil — autant dire lequel.
                  Sans cette étiquette, « 65 % » portait un jugement dont la
                  règle n'existait que dans une constante du fichier. */}
              <span className="tg v">
                {tA("objectif", { value: Math.round(ON_TIME_THRESHOLD * 100) })}
              </span>
            </div>
          </div>
          <div className="kl">
            <span className={cn("big m", rateTone)}>
              {stats.rate == null ? "—" : `${Math.round(stats.rate * 100)} %`}
            </span>
            <span className="mut">
              {tA("postPasse", { onTime: stats.onTime, past: stats.past })}
            </span>
          </div>
          <div className="tiles">
            <div className="tile">
              <span className="tl">
                <i className="size-2 rounded-full jv-missions-k-on_time" aria-hidden />
                {tA("aLHeure")}
              </span>
              <span className="tv">{stats.onTime}</span>
            </div>
            <div className="tile">
              {/* Tout ce qui fait baisser le taux : publié un autre jour (en
                  avance OU en retard) et manqué. L'avance y figure à part, sous
                  son nom — c'est le taux strict, pas un retard. */}
              <span className="tl">
                <i className="size-2 rounded-full jv-missions-k-missed" aria-hidden />
                {tA("horsDateManques")}
              </span>
              <span className={cn("tv", stats.late + stats.early + stats.missed > 0 && "neg")}>
                {stats.late + stats.early + stats.missed}
              </span>
              <span className="jv-missions-tsub">
                {tA("horsDateManque", {
                  late: stats.late,
                  early: stats.early,
                  missed: stats.missed,
                })}
              </span>
            </div>
            <div className="tile">
              <span className="tl">
                <i className="size-2 rounded-full jv-missions-k-scheduled" aria-hidden />
                {tA("aVenir")}
              </span>
              <span className="tv">{stats.scheduled}</span>
            </div>
          </div>
        </article>
      </section>

      {/* Grille mensuelle */}
      <section className="card">
        <div className="ch">
          <span className="cti first-letter:uppercase">
            {/* i18n-exempt: « MMMM yyyy » est un MASQUE date-fns, pas du texte — la langue du rendu vient de la locale passée à format(), jamais de cette chaîne. */}
            {format(currentMonth, "MMMM yyyy", { locale: dateFnsLocale(loc) })}
          </span>
          <div className="ca">
            <button
              type="button"
              className="ib sm"
              aria-label={tA("moisPrecedent")}
              onClick={() => setCurrentMonth((m) => subMonths(m, 1))}
            >
              <ChevronLeftIcon className="size-[18px]" />
            </button>
            <button
              type="button"
              className="ib sm"
              aria-label={tA("moisSuivant")}
              onClick={() => setCurrentMonth((m) => addMonths(m, 1))}
            >
              <ChevronRightIcon className="size-[18px]" />
            </button>
          </div>
        </div>

        {/* LÉGENDE — sur les deux formats.
            Elle n'était rendue qu'en compact, au motif que la vignette large
            « porte déjà son icône ET son libellé au survol ». L'icône, oui —
            mais pas le MOT : sur la grande grille, quatre teintes et quatre
            pictogrammes se décodent une vignette à la fois, au survol, sur
            une page qui en affiche plusieurs centaines.
            Et surtout, le marqueur de PROPRIÉTÉ (qui publie : l'équipe ou le
            créateur) n'était expliqué NULLE PART, dans aucun des deux
            formats — alors que c'est lui qui dit à qui incombe le geste. */}
        <div className="lg jv-missions-legend">
          {(
            ["on_time", "early", "late", "missed", "scheduled"] as CalendarStatusVisual[]
          ).map((s) => (
            <span key={s}>
              <i className={CALENDAR_STATUS_META[s].dot} aria-hidden />
              {tLabel(CALENDAR_STATUS_META[s].labelKey)}
            </span>
          ))}
          <span className="sep" aria-hidden />
          <span>
            <UserRoundIcon aria-hidden />
            {tA("compteCreatriceEllePublie")}
          </span>
          <span>
            <Building2Icon aria-hidden />
            {tA("compteGereTuPublies")}
          </span>
        </div>

        <div className={cn("jv-missions-cal", compact && "dense")}>
          {WEEKDAY_KEYS.map((w) => (
            <div key={w} className="jv-missions-wd">
              {twd(w)}
            </div>
          ))}
          {days.map((day) => {
            const key = format(day, "yyyy-MM-dd");
            const items = byDay.get(key) ?? [];
            const inMonth = isSameMonth(day, currentMonth);
            const today = isToday(day);

            // ── Téléphone : la case est un RÉSUMÉ cliquable ────────────────
            // Numéro + une pastille par post (couleur du statut, plafonnées à
            // quatre puis « +N »). On ne cherche plus à lire QUI publie depuis
            // la grille — c'est impossible à 46 px — mais QUAND ça coince.
            if (compact) {
              const shown = items.slice(0, 4);
              return (
                <button
                  key={key}
                  type="button"
                  disabled={items.length === 0}
                  onClick={() => setDayKey(key)}
                  aria-label={
                    items.length === 0
                      ? // i18n-exempt: « d MMMM » est un MASQUE date-fns, pas du texte
                        tA("aucunPost", { value: format(day, "d MMMM", { locale: dateFnsLocale(loc) }) })
                      : // i18n-exempt: « d MMMM » est un MASQUE date-fns, pas du texte
                        tA("post2", { value: format(day, "d MMMM", { locale: dateFnsLocale(loc) }), count: items.length })
                  }
                  className={cn("jv-missions-dm", !inMonth && "out", today && "today")}
                >
                  <span className="jv-missions-dn">{format(day, "d")}</span>
                  {items.length > 0 && (
                    <span className="dots">
                      {shown.map(({ row, status }) => (
                        <i
                          key={row._id}
                          className={CALENDAR_STATUS_META[status].dot}
                          aria-hidden
                        />
                      ))}
                      {items.length > shown.length && (
                        <em>+{items.length - shown.length}</em>
                      )}
                    </span>
                  )}
                </button>
              );
            }

            // Le jour d'aujourd'hui : son numéro en pilule pleine, comme l'axe
            // sélectionné des barres de la maquette.
            return (
              <div
                key={key}
                className={cn("jv-missions-day", !inMonth && "out", today && "today")}
              >
                <span className="jv-missions-dn">{format(day, "d")}</span>
                {/* Vue de pilotage : on affiche TOUS les posts du jour (pas de
                    « +N » tronqué). La case grandit avec son contenu ; un jour
                    très chargé scrolle en interne au-delà d'un plafond confortable
                    (~10 posts) plutôt que d'étirer sans fin la ligne de semaine. */}
                {items.length > 0 && (
                  <div className="jv-missions-posts">
                    {items.map(({ row, status }) => (
                      <CalendarPost
                        key={row._id}
                        row={row}
                        status={status}
                        onOpen={onOpen}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="flex flex-col gap-1.5 border-t border-[var(--jv-line)] pt-4">
          {/* Le jour de référence est épinglé sur Paris, pas sur le fuseau du
              navigateur : les dates de post sont posées à minuit Paris et les
              notifications de retard tournent côté serveur. Dit en clair parce
              qu'un poste réglé sur un autre fuseau voyait AVANT des statuts
              différents — sans cette ligne, le décalage se découvre par un
              ticket. */}
          <p className="jv-missions-note">
            {tA("statutsCalculesEnHeureDe")}
            {sansDate.total > 0 &&
              ` ${tA("sansDate", { total: sansDate.total, aFaire: sansDate.aFaire })}`}
            {abandonnees > 0 && ` ${tA("abandonnees", { total: abandonnees })}`}
          </p>
          <p className="jv-missions-note">
            {tA("visibleCount", {
              count: visible.length,
              status: statusLabel
                ? `« ${statusLabel} »`
                : tA("planifie", { count: visible.length }),
            })}
          </p>
        </div>
      </section>

      {/* Détail d'un JOUR (téléphone) — les vignettes à pleine largeur, lisibles.
          Ouvrir une assignation ferme d'abord ce panneau : deux feuilles
          empilées se recouvrent, et on ne saurait plus laquelle ESC referme. */}
      <Sheet open={dayKey !== null} onOpenChange={(o) => !o && setDayKey(null)}>
        <SheetContent
          side="bottom"
          className="jv jv-missions-dlg max-h-[80vh] gap-0 rounded-t-[28px] p-0"
          data-testid="calendar-day-sheet"
        >
          <SheetHeader className="gap-1 border-b border-[var(--jv-line)] px-6 pt-6 pb-4">
            {/* `capitalize` mettrait une majuscule à CHAQUE mot (« Mardi 8
                Septembre ») : en français, seule la première lettre en prend une. */}
            <SheetTitle className="first-letter:uppercase">
              {dayKey
                ? // i18n-exempt: « EEEE d MMMM » est un MASQUE date-fns, pas du texte
                  format(new Date(`${dayKey}T00:00:00`), "EEEE d MMMM", {
                    locale: dateFnsLocale(loc),
                  })
                : ""}
            </SheetTitle>
            <SheetDescription>
              {tA("postPlanifie", { count: dayItems.length })}
            </SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-6 pt-4 pb-6">
            {dayItems.map(({ row, status }) => (
              <CalendarPost
                key={row._id}
                row={row}
                status={status}
                variant="row"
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
 * Une PASTILLE de post dans une case-jour. Conteneur relatif : le corps est un
 * bouton (ouvre le panneau), et le lien rapide vers la publication est un <a>
 * FRÈRE (un <a> ne peut pas être imbriqué dans un <button>) positionné en haut à
 * droite, avec stopPropagation pour ne pas ouvrir le panneau.
 *
 * Deux tailles, MÊME composant : `chip` dans la grille du mois (46 px de large
 * sur téléphone, d'où la compression à l'extrême) et `row` dans le panneau de
 * jour, à pleine largeur — la mission et le créneau complet y tiennent, et la
 * cible tactile atteint enfin 44 px. Le `title` est le MÊME dans les deux : c'est
 * lui qui identifie une vignette, y compris pour les tests.
 */
function CalendarPost({
  row,
  status,
  onOpen,
  variant = "chip",
}: {
  row: CalendarAssignmentRow;
  status: CalendarStatusVisual;
  onOpen: (id: Id<"assignments">) => void;
  variant?: "chip" | "row";
}) {
  const tr = useTranslations("admin.assignments.CalendarPost");
  const wide = variant === "row";
  const tLabel = useLabel();
  const meta = CALENDAR_STATUS_META[status];
  const managed = row.managedByAdmin === true;
  const Marker = managed ? Building2Icon : UserRoundIcon;
  const published = row.targets.find((t) => t.publishedUrl);
  const accounts = row.targets.map((t) => ({
    flag: countryFlag(t.country),
    label: atHandle(t.accountHandle) ?? t.platform,
  }));
  const creneau = formatPostWindow(row.postWindow);
  const title = `${row.creatorName} · ${rowLabel(row)} · ${tLabel(meta.labelKey)}${
    creneau !== null ? ` ${tr("creneau", { creneau: creneau })}` : ""
  } · ${managed ? tr("compteGereTuPublies") : tr("compteCreatriceEllePublie")}`;

  return (
    <div
      className={cn(
        "jv-missions-pc",
        `s-${status}`,
        wide && "w",
        published?.publishedUrl && "pub",
      )}
    >
      <button type="button" onClick={() => onOpen(row._id)} title={title}>
        <span className="l1">
          {/* Pastille d'IDENTITÉ du créateur : la teinte de son avatar. */}
          <span
            className="dot"
            style={{ background: teinteAvatar(row.creatorName) }}
            aria-hidden
          />
          <meta.Icon className="ic" />
          {/* Heure de DÉBUT seule dans la grille : la vignette est étroite. Le
              créneau COMPLET tient dans le panneau de jour, où la place existe —
              c'est justement l'information qu'on venait chercher en tapant le
              jour. Rien d'affiché sans créneau : pas de tiret, pas d'espace
              réservé. */}
          {(wide ? creneau : formatWindowStart(row.postWindow)) !== null && (
            <span className="h tabular-nums">
              {wide ? creneau : formatWindowStart(row.postWindow)}
            </span>
          )}
          <span className="nm">{row.creatorName}</span>
          {/* Marqueur GÉRÉ (équipe) vs CRÉATEUR — d'un coup d'œil, à qui
              incombe la publication (détail dans le title). */}
          <Marker className="own" aria-hidden />
        </span>
        {/* La MISSION n'a pas sa place dans la grille (elle chasserait le nom),
            mais le panneau de jour se lit pour décider : « quelle campagne, sur
            quel compte ». */}
        {wide && <span className="mi">{rowLabel(row)}</span>}
        {accounts.length > 0 && (
          <span className="acc">
            {accounts.map((acc, i) => (
              <span key={i}>
                {acc.flag && <span aria-hidden>{acc.flag}</span>}
                <b>{acc.label}</b>
              </span>
            ))}
          </span>
        )}
      </button>
      {published?.publishedUrl && (
        <a
          href={published.publishedUrl}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          title={tr("ouvrirLePost", { platform: published.platform })}
          aria-label={tr("ouvrirLePostPublie", { platform: published.platform })}
          className="ext"
        >
          <ExternalLinkIcon />
        </a>
      )}
    </div>
  );
}
