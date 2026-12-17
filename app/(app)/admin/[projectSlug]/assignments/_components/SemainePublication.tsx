"use client";

/**
 * VUE SEMAINE du calendrier de publication — piste A, validée par le fondateur
 * le 10/12/2026 (« le jour passé doit être plus petit, on doit pouvoir scroller
 * dans les missions alors que le jour en grand non »).
 *
 *   - un jour PASSÉ : colonne étroite, en-tête bilan (compte, barre des
 *     statuts, une ligne de verdict), une ligne par post, ce qui a mal tourné
 *     en tête ; quand ça coince, le statut prend la place du visage. Défile.
 *   - AUJOURD'HUI : grande colonne qui ne défile JAMAIS — elle donne sa hauteur
 *     à la rangée (plancher 380 à 620 px selon la charge des autres jours),
 *     cartes complètes en deux groupes, « À publier » puis « Publiés ».
 *   - un jour À VENIR : largeur intermédiaire, pointillés, « N prévus »,
 *     « k par toi ». Défile.
 *   - une semaine SANS aujourd'hui (passée ou à venir) : sept colonnes égales.
 *
 * Le survol d'une ligne compacte montre la fiche courte (campagne, jour prévu,
 * qui publie, lien) avec « Ouvrir la mission » ; un clic sur la ligne l'ouvre
 * directement. Règles pures : `lib/calendrier-semaine`.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { addDays, format, startOfWeek } from "date-fns";
import { useTranslations } from "next-intl";
import { formatWindowStart } from "@/convex/postWindow";
import type { Id } from "@/convex/_generated/dataModel";
import { teinteAvatar } from "@/components/creators/CreatorAvatar";
import { VisageAv } from "@/components/creators/VisageAv";
import { classeDrapeau } from "@/components/analytics/hub/marketVerdictUi";
import { CALENDAR_STATUS_META } from "@/components/calendar/calendar-status-meta";
import { PlatformLabel } from "@/components/PlatformLogo";
import { plannedDayKey } from "@/lib/calendar-status";
import {
  bilanDuJour,
  cleJour,
  genreDuJour,
  hauteurMinRangee,
  trierProblemesEnTete,
  type GenreJour,
  type PostSemaine,
} from "@/lib/calendrier-semaine";
import { countryFlag } from "@/lib/countries";
import { dateFnsLocale, WEEKDAY_KEYS } from "@/lib/date-fns-locale";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useLabel } from "@/lib/use-label";
import { cn } from "@/lib/utils";
import {
  atHandle,
  Ic,
  initiale,
  P_BAS,
  P_CALENDRIER_VIDE,
  P_CREATEUR,
  P_EQUIPE,
  P_SUIVANT,
  P_TEINTE,
  rowLabel,
  useTitrePost,
  type Planifie,
} from "./calendrier-commun";

type Ouvrir = (id: Id<"assignments">) => void;
type Survoler = (p: Planifie | null, el?: HTMLElement) => void;

function versPostSemaine(p: Planifie): PostSemaine {
  return {
    teinte: p.teinte,
    decalage: p.decalage,
    publie: p.row.postedAt != null,
    gere: p.row.managedByAdmin === true,
  };
}

/** Date locale d'une clé `aaaa-mm-jj` (minuit du navigateur, pour l'affichage). */
function dateDeCle(cle: string): Date {
  return new Date(`${cle}T00:00:00`);
}

function Visage({ nom }: { nom: string }) {
  return (
    <VisageAv nom={nom} className="jv-missions-pdp" style={{ background: teinteAvatar(nom) }}>
      {initiale(nom)}
    </VisageAv>
  );
}

function Drapeau({ country }: { country?: string | null }) {
  const cls = classeDrapeau(country);
  if (cls) return <span className={cls} aria-hidden />;
  const emoji = countryFlag(country);
  return emoji ? (
    <span className="emo" aria-hidden>
      {emoji}
    </span>
  ) : null;
}

// Mesures d'une ligne compacte (celles du CSS) : 30 px, 4 px d'écart.
const LIGNE = 30;
const ECART = 4;

/**
 * Défilement d'un corps de colonne : combien de lignes restent sous le pli
 * (« +N ↓ »), et la position du fin curseur (la barre native est masquée :
 * dans 90 px de large, elle mangerait les prénoms).
 */
function useDefilement(n: number) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [etat, setEtat] = useState({ plus: 0, top: 0, h: 0 });
  const mesurer = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const { scrollTop, scrollHeight, clientHeight, offsetTop } = el;
    if (scrollHeight <= clientHeight + 1) {
      setEtat((e) => (e.plus === 0 && e.h === 0 ? e : { plus: 0, top: 0, h: 0 }));
      return;
    }
    const vues = Math.floor((scrollTop + clientHeight + ECART) / (LIGNE + ECART));
    const h = Math.max(28, (clientHeight * clientHeight) / scrollHeight);
    const top = offsetTop + (scrollTop / (scrollHeight - clientHeight)) * (clientHeight - h);
    const suivant = { plus: Math.max(0, n - vues), top, h };
    setEtat((e) => (e.plus === suivant.plus && e.top === suivant.top && e.h === suivant.h ? e : suivant));
  }, [n]);
  useLayoutEffect(() => {
    mesurer();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(mesurer);
    ro.observe(el);
    return () => ro.disconnect();
  }, [mesurer]);
  const descendre = () => {
    const el = ref.current;
    if (el) el.scrollBy({ top: el.clientHeight * 0.8, behavior: "smooth" });
  };
  return { ref, ...etat, mesurer, descendre };
}

export function SemainePublication({
  jours,
  byDay,
  todayKey,
  onOpen,
  todayRef,
  prochain,
  onVoirJour,
  vise,
}: {
  /** Les sept jours affichés, lundi → dimanche. */
  jours: Date[];
  /** Posts visibles par clé de jour (Paris), triés par heure de début. */
  byDay: Map<string, Planifie[]>;
  todayKey: string;
  onOpen: Ouvrir;
  todayRef: RefObject<HTMLDivElement | null>;
  /** Prochain jour qui a des posts après aujourd'hui (journée vide). */
  prochain: { cle: string; total: number } | null;
  onVoirJour: (cle: string) => void;
  /** Colonne mise en évidence après « Voir vendredi ». */
  vise: string | null;
}) {
  const titrePost = useTitrePost();
  const cles = jours.map(cleJour);
  const avecAujourdhui = cles.includes(todayKey);
  const colonnes = cles.map((cle, i) => ({
    cle,
    d: jours[i],
    i,
    genre: genreDuJour(cle, todayKey),
    items: byDay.get(cle) ?? [],
  }));
  const maxCompact = Math.max(
    0,
    ...colonnes.filter((c) => c.genre !== "aujourdhui").map((c) => c.items.length),
  );

  // ── Survol : UNE fiche pour toute la semaine, rendue dans un portail (elle
  // déborde des colonnes, qui coupent ce qui dépasse). Un court délai à la
  // sortie laisse le pointeur passer de la ligne à la fiche.
  const [survol, setSurvol] = useState<{ p: Planifie; rect: DOMRect } | null>(null);
  const minuterie = useRef<ReturnType<typeof setTimeout> | null>(null);
  const annuler = () => {
    if (minuterie.current) clearTimeout(minuterie.current);
    minuterie.current = null;
  };
  const survoler: Survoler = (p, el) => {
    annuler();
    if (p && el) setSurvol({ p, rect: el.getBoundingClientRect() });
    else minuterie.current = setTimeout(() => setSurvol(null), 140);
  };
  useEffect(() => {
    if (!survol) return;
    const fermer = () => setSurvol(null);
    const echap = (e: KeyboardEvent) => e.key === "Escape" && fermer();
    window.addEventListener("scroll", fermer, true);
    window.addEventListener("resize", fermer);
    window.addEventListener("keydown", echap);
    return () => {
      window.removeEventListener("scroll", fermer, true);
      window.removeEventListener("resize", fermer);
      window.removeEventListener("keydown", echap);
    };
  }, [survol]);
  useEffect(() => () => annuler(), []);

  return (
    <>
      <div className="jv-missions-semx">
        <div
          className="jv-missions-sem"
          style={{ minHeight: hauteurMinRangee(maxCompact) }}
          data-testid="calendar-week"
        >
          {colonnes.map((c) =>
            c.genre === "aujourdhui" ? (
              <ColonneAujourdhui
                key={c.cle}
                d={c.d}
                items={c.items}
                onOpen={onOpen}
                colRef={todayRef}
                prochain={prochain}
                onVoirJour={onVoirJour}
                titrePost={titrePost}
                vise={vise === c.cle}
              />
            ) : (
              <ColonneCompacte
                key={c.cle}
                cle={c.cle}
                d={c.d}
                jourSemaine={WEEKDAY_KEYS[c.i]}
                genre={c.genre}
                egale={!avecAujourdhui}
                items={c.items}
                onOpen={onOpen}
                survoler={survoler}
                survole={survol?.p.row._id ?? null}
                titrePost={titrePost}
                vise={vise === c.cle}
              />
            ),
          )}
        </div>
      </div>
      {survol &&
        typeof document !== "undefined" &&
        createPortal(
          <FicheSurvol
            p={survol.p}
            rect={survol.rect}
            garder={annuler}
            lacher={() => survoler(null)}
            onOpen={(id) => {
              setSurvol(null);
              onOpen(id);
            }}
          />,
          document.body,
        )}
    </>
  );
}

// ─────────────────────────────────────────────── jour passé / à venir

function ColonneCompacte({
  cle,
  d,
  jourSemaine,
  genre,
  egale,
  items,
  onOpen,
  survoler,
  survole,
  titrePost,
  vise,
}: {
  cle: string;
  d: Date;
  jourSemaine: (typeof WEEKDAY_KEYS)[number];
  genre: GenreJour;
  egale: boolean;
  items: Planifie[];
  onOpen: Ouvrir;
  survoler: Survoler;
  survole: Id<"assignments"> | null;
  titrePost: (p: Planifie) => string;
  vise: boolean;
}) {
  const tA = useTranslations("admin.assignments.AssignmentsCalendar");
  const twd = useTranslations("calendar.weekday");
  // Un jour passé est un bilan : ce qui a mal tourné d'abord.
  const lignes = genre === "passe" ? trierProblemesEnTete(items) : items;
  const b = bilanDuJour(items.map(versPostSemaine), genre);
  const { ref: corpsRef, plus, top, h, mesurer, descendre } = useDefilement(lignes.length);
  const avenir = genre === "avenir";

  // Barre des statuts : chaque segment pèse son nombre de posts.
  const segments: [string, number][] = avenir
    ? [
        ["ok", b.aLHeure + b.horsDate],
        ["plan", b.aPublier + b.prevus],
      ]
    : [
        ["ok", b.aLHeure],
        ["late", b.horsDate],
        ["ko", b.manques],
        ["plan", b.aPublier + b.prevus],
      ];

  let verdict: ReactNode;
  if (avenir) {
    verdict =
      b.total > 0 ? (
        <span className="jv-missions-is mu">
          <Ic d={P_EQUIPE} />
          <span>{tA("parToi", { count: b.parToi })}</span>
        </span>
      ) : (
        <span className="jv-missions-is mu">{tA("rienDePrevu")}</span>
      );
  } else if (b.verdict === "vide") {
    verdict = <span className="jv-missions-is mu">{tA("aucunPostJour")}</span>;
  } else if (b.verdict === "manque") {
    verdict = (
      <span className="jv-missions-is ko">
        <Ic d={P_TEINTE.ko} />
        <span>{tA("nManques", { count: b.manques })}</span>
      </span>
    );
  } else if (b.verdict === "horsDate") {
    verdict = (
      <span className="jv-missions-is late">
        <Ic d={P_TEINTE.due} />
        <span>{tA("nHorsDate", { count: b.horsDate })}</span>
      </span>
    );
  } else if (b.verdict === "prevu") {
    verdict = (
      <span className="jv-missions-is late">
        <Ic d={P_TEINTE.due} />
        <span>{tA("nAPublier", { count: b.aPublier + b.prevus })}</span>
      </span>
    );
  } else {
    verdict = (
      <span className="jv-missions-is ok">
        <Ic d={P_TEINTE.ok} />
        <span>{tA("aLHeure")}</span>
      </span>
    );
  }

  return (
    <div
      className={cn(
        "jv-missions-col",
        egale ? "eq" : avenir ? "next" : "past",
        egale && !avenir && "past",
        vise && "vise",
      )}
      data-testid={`semaine-jour-${cle}`}
      data-genre={genre}
    >
      <div className="jv-missions-ch">
        <div className="jv-missions-dw">
          {twd(jourSemaine)}
          <b>{format(d, "d")}</b>
        </div>
        <span className="jv-missions-n">
          {b.total} <em>{avenir ? tA("motPrevus", { count: b.total }) : tA("motPosts", { count: b.total })}</em>
        </span>
        <div className="jv-missions-sbar" aria-hidden>
          {segments
            .filter(([, n]) => n > 0)
            .map(([cls, n]) => (
              <i key={cls} className={cls} style={{ flex: n }} />
            ))}
        </div>
        {verdict}
      </div>
      <div
        ref={corpsRef}
        onScroll={mesurer}
        className={cn("jv-missions-sc", plus > 0 && "more")}
      >
        {lignes.map((p) => (
          <LigneCompacte
            key={p.row._id}
            p={p}
            titre={titrePost(p)}
            onOpen={onOpen}
            survoler={survoler}
            survole={survole === p.row._id}
          />
        ))}
      </div>
      {h > 0 && <span className="jv-missions-thumb" style={{ top, height: h }} aria-hidden />}
      {plus > 0 && (
        <button
          type="button"
          className="jv-missions-plus"
          onClick={descendre}
          aria-label={tA("plusBas", { count: plus })}
        >
          +{plus}
          <Ic d={P_BAS} />
        </button>
      )}
    </div>
  );
}

/**
 * UNE mission = UNE ligne. Publié à l'heure : le visage ; manqué : l'alerte à
 * sa place, sur fond rouge ; publié hors date : l'écart (« +1 », « −1 ») à sa
 * place ; prévu : pointillés, et l'immeuble quand c'est l'équipe qui publie.
 * Le nom accessible porte le titre complet du post (le même que dans le mois).
 */
function LigneCompacte({
  p,
  titre,
  onOpen,
  survoler,
  survole,
}: {
  p: Planifie;
  titre: string;
  onOpen: Ouvrir;
  survoler: Survoler;
  survole: boolean;
}) {
  const { row, teinte, decalage } = p;
  let cls: string;
  let tete: ReactNode;
  if (teinte === "ko") {
    cls = "ko";
    tete = <Ic d={P_TEINTE.ko} className="ic" />;
  } else if (teinte === "ok" && decalage !== null && decalage > 0) {
    cls = "late";
    tete = <span className="jv-missions-dt late">+{decalage}</span>;
  } else if (teinte === "ok" && decalage !== null && decalage < 0) {
    cls = "early";
    tete = <span className="jv-missions-dt early">−{-decalage}</span>;
  } else if (teinte === "ok") {
    cls = "ok";
    tete = <Visage nom={row.creatorName} />;
  } else {
    cls = "plan";
    tete = <Visage nom={row.creatorName} />;
  }
  return (
    <button
      type="button"
      className={cn("jv-missions-r", cls, survole && "hov")}
      aria-label={titre}
      onClick={() => onOpen(row._id)}
      onMouseEnter={(e) => survoler(p, e.currentTarget)}
      onMouseLeave={() => survoler(null)}
      onFocus={(e) => survoler(p, e.currentTarget)}
      onBlur={() => survoler(null)}
    >
      {tete}
      <span className="nm">{row.creatorName}</span>
      {cls === "plan" && row.managedByAdmin === true && <Ic d={P_EQUIPE} className="own" />}
    </button>
  );
}

// ─────────────────────────────────────────────── aujourd'hui

function ColonneAujourdhui({
  d,
  items,
  onOpen,
  colRef,
  prochain,
  onVoirJour,
  titrePost,
  vise,
}: {
  d: Date;
  items: Planifie[];
  onOpen: Ouvrir;
  colRef: RefObject<HTMLDivElement | null>;
  prochain: { cle: string; total: number } | null;
  onVoirJour: (cle: string) => void;
  titrePost: (p: Planifie) => string;
  vise: boolean;
}) {
  const loc = useIntlLocale();
  const tA = useTranslations("admin.assignments.AssignmentsCalendar");
  const locale = dateFnsLocale(loc);
  const aPublier = items.filter((p) => p.row.postedAt == null);
  const publies = items.filter((p) => p.row.postedAt != null);

  let vide: ReactNode = null;
  if (items.length === 0) {
    // « Voir vendredi » si le prochain jour chargé est dans la semaine affichée,
    // « Voir lundi 21 décembre » sinon : le bouton dit où il emmène.
    const proche = prochain ? dateDeCle(prochain.cle) : null;
    const dimanche = cleJour(addDays(startOfWeek(d, { weekStartsOn: 1 }), 6));
    const memeSemaine = prochain !== null && prochain.cle <= dimanche;
    vide = (
      <div className="jv-missions-vide">
        <span className="ei">
          <Ic d={P_CALENDRIER_VIDE} />
        </span>
        <b>{tA("rienAPublierTitre")}</b>
        <span>
          {proche && prochain
            ? tA("prochainePublication", {
                // i18n-exempt: masques date-fns, pas du texte
                jour: format(proche, memeSemaine ? "EEEE d" : "EEEE d MMMM", { locale }),
                count: prochain.total,
              })
            : tA("aucunePublicationPrevue")}
        </span>
        {proche && prochain && (
          <button type="button" className="ol" onClick={() => onVoirJour(prochain.cle)}>
            {tA("voirJour", {
              // i18n-exempt: masques date-fns, pas du texte
              jour: format(proche, memeSemaine ? "EEEE" : "EEEE d MMMM", { locale }),
            })}
            <Ic d={P_SUIVANT} className="s" />
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      ref={colRef}
      className={cn("jv-missions-col today", vise && "vise")}
      data-testid="semaine-aujourdhui"
      data-genre="aujourdhui"
    >
      <div className="jv-missions-th">
        <div className="jv-missions-tdh">
          {/* i18n-exempt: masque date-fns, pas du texte */}
          {tA("aujourdhuiJour", { jour: format(d, "EEEE", { locale }) })}
          <b>{format(d, "d")}</b>
        </div>
        <div className="jv-missions-sum">
          {aPublier.length > 0 && (
            <span>
              <i className="jv-missions-sw due" aria-hidden />
              {tA("nAPublier", { count: aPublier.length })}
            </span>
          )}
          {publies.length > 0 && (
            <span>
              <i className="jv-missions-sw ok" aria-hidden />
              {tA("nPublies", { count: publies.length })}
            </span>
          )}
        </div>
      </div>
      {vide}
      {aPublier.length > 0 && (
        <div className="jv-missions-grp">
          <span className="jv-missions-gl">
            {tA("grpAPublier")} <b>{aPublier.length}</b>
          </span>
          <div className="jv-missions-tg">
            {aPublier.map((p) => (
              <CarteAujourdhui key={p.row._id} p={p} titre={titrePost(p)} onOpen={onOpen} />
            ))}
          </div>
        </div>
      )}
      {publies.length > 0 && (
        <div className="jv-missions-grp">
          <span className="jv-missions-gl">
            {tA("grpPublies")} <b>{publies.length}</b>
          </span>
          <div className="jv-missions-tg">
            {publies.map((p) => (
              <CarteAujourdhui key={p.row._id} p={p} titre={titrePost(p)} onOpen={onOpen} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * La CARTE complète d'un post du jour : visage, prénom, heure, qui publie ;
 * drapeau, @compte, statut ; campagne. La carte entière ouvre la mission ; son
 * `title` est le même que dans le mois.
 */
function CarteAujourdhui({ p, titre, onOpen }: { p: Planifie; titre: string; onOpen: Ouvrir }) {
  const tP = useTranslations("admin.assignments.CalendarPost");
  const { row, teinte, decalage } = p;
  const heure = formatWindowStart(row.postWindow);
  const cible = row.targets[0];
  const autres = row.targets.length - 1;
  const marque =
    decalage !== null ? (
      <span className={cn("jv-missions-dt", decalage > 0 ? "late" : "early")}>
        {decalage > 0 ? tP("decalageRetard", { n: decalage }) : tP("decalageAvance", { n: -decalage })}
      </span>
    ) : (
      <Ic d={P_TEINTE[teinte]} className="ic" />
    );
  return (
    <button type="button" title={titre} className={cn("jv-missions-tc", teinte)} onClick={() => onOpen(row._id)}>
      <span className="l1">
        <Visage nom={row.creatorName} />
        <span className="nm">{row.creatorName}</span>
        {heure !== null && <span className="h">{heure}</span>}
        <Ic d={row.managedByAdmin === true ? P_EQUIPE : P_CREATEUR} className="own" />
      </span>
      <span className="l2">
        {cible && <Drapeau country={cible.country} />}
        <b>
          {cible ? (atHandle(cible.accountHandle) ?? <PlatformLabel plateforme={cible.platform} />) : null}
          {autres > 0 && ` +${autres}`}
        </b>
        {marque}
      </span>
      <span className="l3">{rowLabel(row)}</span>
    </button>
  );
}

// ─────────────────────────────────────────────── fiche de survol

const LARGEUR_FICHE = 262;
const TON_STATUT = {
  missed: "r",
  late: "a",
  early: "v",
  on_time: "g",
  scheduled: "",
} as const;

function FicheSurvol({
  p,
  rect,
  garder,
  lacher,
  onOpen,
}: {
  p: Planifie;
  rect: DOMRect;
  garder: () => void;
  lacher: () => void;
  onOpen: Ouvrir;
}) {
  const loc = useIntlLocale();
  const tA = useTranslations("admin.assignments.AssignmentsCalendar");
  const tLabel = useLabel();
  const locale = dateFnsLocale(loc);
  const ref = useRef<HTMLDivElement | null>(null);
  const { row, status, teinte } = p;
  const managed = row.managedByAdmin === true;
  const lien = row.targets.some((t) => !!t.publishedUrl);
  const debut = formatWindowStart(row.postWindow);

  // À droite de la ligne, ou à gauche quand la place manque ; jamais sous le
  // bas de la fenêtre (hauteur mesurée au premier rendu).
  const droite = rect.right + 10 + LARGEUR_FICHE <= window.innerWidth - 12;
  const [top, setTop] = useState(rect.top - 4);
  useLayoutEffect(() => {
    const h = ref.current?.offsetHeight ?? 0;
    setTop(Math.max(12, Math.min(rect.top - 4, window.innerHeight - h - 12)));
  }, [rect]);

  const prevu = row.postDate != null
    ? // i18n-exempt: masque date-fns, pas du texte
      `${format(dateDeCle(plannedDayKey(row.postDate)), "EEEE d", { locale })}${debut ? ` · ${debut}` : ""}`
    : "—";
  const publie =
    row.postedAt != null
      ? // i18n-exempt: masque date-fns, pas du texte
        `${format(new Date(row.postedAt), "EEEE d", { locale })} · ${format(new Date(row.postedAt), "HH:mm")}`
      : null;
  const ton = status === "scheduled" && teinte === "due" ? "a" : TON_STATUT[status];

  return (
    <div
      ref={ref}
      className="jv jv-missions-tip"
      style={{ left: droite ? rect.right + 10 : rect.left - 10 - LARGEUR_FICHE, top }}
      onMouseEnter={garder}
      onMouseLeave={lacher}
      data-testid="calendar-row-tip"
    >
      <div className="t1">
        <Visage nom={row.creatorName} />
        <span className="nm">{row.creatorName}</span>
        <span className={cn("tg", ton)}>{tLabel(CALENDAR_STATUS_META[status].labelKey)}</span>
      </div>
      {row.targets.map((t, i) => (
        <div key={i} className="ln">
          <Drapeau country={t.country} />
          <span className="hd">{atHandle(t.accountHandle) ?? t.platform}</span>
          <b>
            <PlatformLabel plateforme={t.platform} />
          </b>
        </div>
      ))}
      <div className="ln">
        {tA("tipCampagne")}
        <b>{rowLabel(row)}</b>
      </div>
      <div className="ln">
        {tA("tipPrevu")}
        <b>{prevu}</b>
      </div>
      {publie && (
        <div className="ln">
          {tA("tipPublie")}
          <b>{publie}</b>
        </div>
      )}
      <div className="ln">
        <Ic d={managed ? P_EQUIPE : P_CREATEUR} className="s" />
        {managed ? tA("tuPublies") : tA("leCreateurPublie")}
        <b>{lien ? tA("tipLienRecu") : tA("tipPasDeLien")}</b>
      </div>
      <button type="button" className="ol" onClick={() => onOpen(row._id)}>
        {tA("ouvrirLaMission")}
        <Ic d={P_SUIVANT} className="s" />
      </button>
    </div>
  );
}
