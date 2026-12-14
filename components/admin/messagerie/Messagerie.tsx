"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useLocale, useTranslations } from "next-intl";
import {
  ArrowUpIcon,
  BanIcon,
  CheckIcon,
  ChevronLeftIcon,
  ExternalLinkIcon,
  MailIcon,
  MessageCircleIcon,
  SearchIcon,
  SmileIcon,
  SmilePlusIcon,
  XIcon,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ATTENTE_LONGUE_MS } from "@/convex/inboxModel";
import { MISSION_MESSAGE_MAX } from "@/convex/missionThreadModel";
import { emojiSeul, REACTIONS_RAPIDES } from "@/convex/emojiModel";
import { CreatorAvatar } from "@/components/creators/CreatorAvatar";
import { useConvexError } from "@/lib/use-convex-error";
import { PaletteEmojis } from "./PaletteEmojis";

/**
 * LA MESSAGERIE DE L'ADMIN — bouton en bas à droite de toutes les pages
 * `/admin/<projet>/…` (maquette validée le 14/12/2026, 14 états).
 *
 *  - le bouton compte les fils qui ATTENDENT une réponse, tous projets
 *    confondus (le dernier message est du créateur) ;
 *  - un message qui arrive pendant qu'on travaille s'annonce quelques secondes
 *    au-dessus du bouton ;
 *  - le panneau liste les fils (« À répondre », « Tous les fils »), ouvre une
 *    conversation, et on y répond : la réponse s'affiche sur la mission du
 *    créateur et part par e-mail (`missionThread.sendTeamReply`) ;
 *  - emojis (maquette du 14/12/2026, 13 états) : on réagit au message d'un
 *    créateur (survol, ou appui long sur téléphone) — la réaction compte comme
 *    une réponse et s'affiche sur sa mission, sans e-mail
 *    (`missionThread.reactToMessage`) ; un bouton du champ insère un emoji ; un
 *    message fait seulement d'emojis s'affiche en grand.
 *
 * Origine : le 14/12, une créatrice a écrit deux fois sur ses missions sans que
 * personne ne le voie, faute d'écran qui liste ces messages.
 */

type Fil = FunctionReturnType<typeof api.inbox.listInbox>["fils"][number];
type Message = NonNullable<FunctionReturnType<typeof api.missionThread.getTeamThread>>["messages"][number];
type Ouvert = {
  assignmentId: Id<"assignments">;
  projectId: Id<"projects">;
};

const APERCU_MS = 6_000;
const MIN = 60_000;
const H = 3_600_000;
const J = 86_400_000;

/** « 40 min », « 5 h », « 3 j » : la durée d'une attente, courte. */
function useDuree() {
  const t = useTranslations("admin.common.Messagerie");
  return (ms: number, long = false) => {
    // « Sans réponse depuis 1 min », jamais « depuis à l'instant ».
    if (ms < MIN) return long ? t("minutes", { n: 1 }) : t("instant");
    if (ms < H) return t("minutes", { n: Math.floor(ms / MIN) });
    if (ms < J) return t("heures", { n: Math.floor(ms / H) });
    const n = Math.floor(ms / J);
    return long ? t("jours", { n }) : t("joursCourt", { n });
  };
}

/** Heure de Paris d'un message, et son jour. */
function useDates() {
  const locale = useLocale();
  return useMemo(() => {
    const opts = { timeZone: "Europe/Paris" } as const;
    return {
      heure: new Intl.DateTimeFormat(locale, { ...opts, hour: "2-digit", minute: "2-digit" }),
      jour: new Intl.DateTimeFormat(locale, { ...opts, weekday: "short", day: "numeric", month: "short" }),
      semaine: new Intl.DateTimeFormat(locale, { ...opts, weekday: "short" }),
      date: new Intl.DateTimeFormat(locale, { ...opts, day: "numeric", month: "short" }),
      cle: new Intl.DateTimeFormat("en-CA", opts),
    };
  }, [locale]);
}

/** Le maintenant de l'écran, rafraîchi chaque minute (les « depuis 3 j » bougent). */
function useMaintenant() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), MIN);
    return () => clearInterval(id);
  }, []);
  return now;
}

const cleFil = (f: Pick<Fil, "assignmentId">) => f.assignmentId as string;

export function Messagerie() {
  const t = useTranslations("admin.common.Messagerie");
  const inbox = useQuery(api.inbox.listInbox, {});
  const [ouvert, setOuvert] = useState(false);
  const [onglet, setOnglet] = useState<"attente" | "tous">("attente");
  const [fil, setFil] = useState<Ouvert | null>(null);
  const [apercu, setApercu] = useState<Fil | null>(null);
  const vus = useRef<Map<string, number> | null>(null);

  // Un message qui ARRIVE (pas ceux déjà là au chargement) s'annonce au-dessus
  // du bouton, si la messagerie est fermée.
  useEffect(() => {
    if (!inbox) return;
    const avant = vus.current;
    const maintenant = new Map(inbox.fils.map((f) => [cleFil(f), f.dernierLe ?? 0]));
    vus.current = maintenant;
    if (avant === null || ouvert) return;
    const nouveau = inbox.fils.find(
      (f) => f.aRepondre && (avant.get(cleFil(f)) ?? -1) < (f.dernierLe ?? 0),
    );
    if (nouveau) setApercu(nouveau);
  }, [inbox, ouvert]);

  useEffect(() => {
    if (!apercu) return;
    const id = setTimeout(() => setApercu(null), APERCU_MS);
    return () => clearTimeout(id);
  }, [apercu]);

  // Échap ferme la conversation, puis la messagerie.
  useEffect(() => {
    if (!ouvert) return;
    const onKey = (e: KeyboardEvent) => {
      // Une palette d'emojis ouverte prend Échap pour elle (`preventDefault`).
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (fil) setFil(null);
      else setOuvert(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ouvert, fil]);

  // Personne ne lit les créateurs nulle part (rôle de portail, manager sans le
  // bloc) : pas de bouton du tout.
  if (inbox === undefined || !inbox.lecteur) return null;

  const ouvrirFil = (f: Fil) => {
    setFil({ assignmentId: f.assignmentId, projectId: f.projectId });
    setApercu(null);
    setOuvert(true);
  };

  return (
    <div className="jv" data-testid="messagerie">
      {ouvert && (
        <section className="jvm-panneau" data-ouvert="true" role="dialog" aria-label={t("titre")} data-testid="messagerie-panneau">
          {fil ? (
            <Conversation fil={fil} resume={inbox.fils.find((f) => f.assignmentId === fil.assignmentId) ?? null} onRetour={() => setFil(null)} onFermer={() => setOuvert(false)} />
          ) : (
            <Liste fils={inbox.fils} aRepondre={inbox.aRepondre} onglet={onglet} setOnglet={setOnglet} onOuvrir={ouvrirFil} onFermer={() => setOuvert(false)} />
          )}
        </section>
      )}
      {apercu && !ouvert && <Apercu fil={apercu} onOuvrir={() => ouvrirFil(apercu)} />}
      <button
        type="button"
        className="jvm-fab"
        data-attente={inbox.aRepondre > 0}
        data-ouvert={ouvert}
        aria-label={ouvert ? t("fermer") : t("ouvrir")}
        aria-expanded={ouvert}
        data-testid="messagerie-bouton"
        onClick={() => {
          setApercu(null);
          setOuvert((o) => !o);
        }}
      >
        {ouvert ? <XIcon strokeWidth={2.2} /> : <MessageCircleIcon strokeWidth={2} />}
        {!ouvert && inbox.aRepondre > 0 && (
          <span className="jvm-compte" data-testid="messagerie-compte">{inbox.aRepondre}</span>
        )}
      </button>
    </div>
  );
}

function Visage({ nom, url, petit }: { nom: string; url: string | null; petit?: boolean }) {
  return <CreatorAvatar jv name={nom} avatarUrl={url} className={petit ? "jvm-av s" : "jvm-av"} />;
}

function Apercu({ fil, onOuvrir }: { fil: Fil; onOuvrir: () => void }) {
  const t = useTranslations("admin.common.Messagerie");
  return (
    <button type="button" className="jvm-apercu" onClick={onOuvrir} aria-label={t("nouveau", { nom: fil.creator.name })} data-testid="messagerie-apercu">
      <Visage nom={fil.creator.name} url={fil.creator.photoUrl} petit />
      <span style={{ flex: 1, minWidth: 0 }}>
        <span className="jvm-qui">
          <b>{fil.creator.name}</b>
          <span className="jvm-puce">{fil.projectName}</span>
          <span className="jvm-quand">{t("instant")}</span>
        </span>
        <p>{fil.dernier.text}</p>
      </span>
    </button>
  );
}

function Liste({
  fils,
  aRepondre,
  onglet,
  setOnglet,
  onOuvrir,
  onFermer,
}: {
  fils: Fil[];
  aRepondre: number;
  onglet: "attente" | "tous";
  setOnglet: (o: "attente" | "tous") => void;
  onOuvrir: (f: Fil) => void;
  onFermer: () => void;
}) {
  const t = useTranslations("admin.common.Messagerie");
  const [cherche, setCherche] = useState<string | null>(null);
  const q = (cherche ?? "").trim().toLowerCase();
  const visibles = fils
    .filter((f) => onglet === "tous" || f.aRepondre)
    .filter((f) => q === "" || `${f.creator.name} ${f.projectName}`.toLowerCase().includes(q));

  return (
    <>
      <div className="jvm-tete">
        <div className="jvm-l1">
          <h2>{t("titre")}</h2>
          <button type="button" className="jvm-rond" style={{ marginLeft: "auto" }} aria-label={t("chercher")} onClick={() => setCherche((c) => (c === null ? "" : null))}>
            <SearchIcon strokeWidth={2.2} />
          </button>
          <button type="button" className="jvm-rond jvm-fermer-mobile" aria-label={t("fermer")} onClick={onFermer}>
            <XIcon strokeWidth={2.2} />
          </button>
        </div>
        <div className="jvm-seg" role="tablist">
          <button type="button" role="tab" aria-selected={onglet === "attente"} onClick={() => setOnglet("attente")} data-testid="messagerie-onglet-attente">
            {t("aRepondre")}
            {aRepondre > 0 && <em>{aRepondre}</em>}
          </button>
          <button type="button" role="tab" aria-selected={onglet === "tous"} onClick={() => setOnglet("tous")} data-testid="messagerie-onglet-tous">
            {t("tous")}
          </button>
        </div>
        {cherche !== null && (
          <label className="jvm-cherche">
            <SearchIcon strokeWidth={2.2} />
            <input autoFocus value={cherche} onChange={(e) => setCherche(e.target.value)} placeholder={t("chercher")} aria-label={t("chercher")} />
          </label>
        )}
      </div>
      {visibles.length === 0 ? (
        <div className="jvm-vide" data-testid="messagerie-vide">
          {q !== "" ? (
            <h3>{t("aucunResultat", { q: cherche ?? "" })}</h3>
          ) : onglet === "attente" ? (
            <>
              <div className="jvm-ic">
                <CheckIcon strokeWidth={2.4} />
              </div>
              <h3>{t("videTitre")}</h3>
              {fils.length > 0 && (
                <button type="button" onClick={() => setOnglet("tous")}>
                  {t("voirTous")}
                </button>
              )}
            </>
          ) : (
            <h3>{t("videAucun")}</h3>
          )}
        </div>
      ) : (
        <div className="jvm-liste">
          {visibles.map((f) => (
            <Ligne key={f.assignmentId} fil={f} onOuvrir={() => onOuvrir(f)} />
          ))}
        </div>
      )}
    </>
  );
}

function Ligne({ fil, onOuvrir }: { fil: Fil; onOuvrir: () => void }) {
  const t = useTranslations("admin.common.Messagerie");
  const duree = useDuree();
  const dates = useDates();
  const now = useMaintenant();

  let quand: string;
  let long = false;
  if (fil.aRepondre && fil.depuis !== null) {
    const attente = now - fil.depuis;
    long = attente >= ATTENTE_LONGUE_MS;
    quand = long ? t("depuis", { duree: duree(attente) }) : duree(attente);
  } else {
    const at = fil.dernierLe ?? 0;
    const jour = dates.cle.format(at);
    if (jour === dates.cle.format(now)) quand = dates.heure.format(at);
    else if (jour === dates.cle.format(now - J)) quand = t("hier");
    else if (now - at < 6 * J) quand = dates.semaine.format(at);
    else quand = dates.date.format(at);
  }
  const d = fil.dernier;
  const qui = d.via === "claude" ? t("claude") : d.mine ? t("toi") : (d.author ?? t("equipe"));
  const r = fil.reaction;

  return (
    <button type="button" className="jvm-ligne" onClick={onOuvrir} data-testid="messagerie-fil" data-attente={fil.aRepondre}>
      <Visage nom={fil.creator.name} url={fil.creator.photoUrl} />
      <span className="jvm-corps">
        <span className="jvm-r1">
          <b>{fil.creator.name}</b>
          <span className="jvm-puce">{fil.projectName}</span>
          <span className="jvm-quand" data-long={long}>{quand}</span>
        </span>
        <span className="jvm-r2">
          {r ? (
            <p data-attente={fil.aRepondre}>
              <span className="jvm-de">{t("aReagi", { qui: r.mine ? t("toi") : (r.author ?? t("equipe")), emoji: r.emoji })}</span>
              {r.text}
            </p>
          ) : (
            <p data-attente={fil.aRepondre}>
              {d.from === "team" && <span className="jvm-de">{t("prefixe", { qui })}</span>}
              {d.text}
            </p>
          )}
          {fil.aRepondre && <span className="jvm-point" />}
        </span>
      </span>
    </button>
  );
}

type Envoi = { texte: string; etat: "envoi" | "rate" };

/** Hauteur de la palette (CSS `.jvm-palette`), pour la poser au-dessus ou au-dessous. */
const HAUTEUR_PALETTE = 392;
/** En dessous : la recherche, deux rangées et les onglets ne tiennent plus. */
const HAUTEUR_PALETTE_MIN = 240;
/** Appui long sur téléphone : il ouvre les réactions. */
const APPUI_LONG_MS = 450;

/**
 * Un message du créateur : la barre de réactions au survol (ou à l'appui long),
 * les réactions posées dessous. Sans le droit de répondre, les réactions se
 * lisent seulement.
 */
function MessageCreateur({
  m,
  peut,
  barre,
  bas,
  actif,
  appui,
  paletteOuverte,
  onSurvol,
  onQuitte,
  onAppui,
  onReagir,
  onPlus,
}: {
  m: Message;
  peut: boolean;
  barre: boolean;
  bas: boolean;
  actif: boolean;
  appui: boolean;
  paletteOuverte: boolean;
  onSurvol: (bas: boolean) => void;
  onQuitte: () => void;
  onAppui: () => void;
  onReagir: (emoji: string | null) => void;
  onPlus: (bulle: HTMLElement) => void;
}) {
  const t = useTranslations("admin.common.Messagerie");
  const ref = useRef<HTMLDivElement>(null);
  const minuteur = useRef<number | null>(null);
  const depart = useRef<{ x: number; y: number } | null>(null);
  const annuler = () => {
    if (minuteur.current !== null) window.clearTimeout(minuteur.current);
    minuteur.current = null;
  };
  useEffect(() => () => annuler(), []);
  const mien = m.reactions.find((r) => r.mine)?.emoji ?? null;
  // Trop près du haut du fil, la barre passe sous le message.
  const enBas = () => {
    const el = ref.current;
    const zone = el?.closest(".jvm-fil");
    if (!el || !zone) return false;
    return el.getBoundingClientRect().top - zone.getBoundingClientRect().top < 58;
  };

  return (
    <div
      ref={ref}
      className="jvm-bw"
      data-actif={actif}
      data-appui={appui}
      data-rx={m.reactions.length > 0}
      // Au clavier : Tab sur le message montre la barre.
      tabIndex={peut ? 0 : undefined}
      onMouseEnter={() => peut && onSurvol(enBas())}
      onMouseLeave={onQuitte}
      onFocus={() => peut && onSurvol(enBas())}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onQuitte();
      }}
      onPointerDown={(e) => {
        if (!peut || e.pointerType !== "touch") return;
        depart.current = { x: e.clientX, y: e.clientY };
        annuler();
        minuteur.current = window.setTimeout(() => {
          minuteur.current = null;
          onAppui();
        }, APPUI_LONG_MS);
      }}
      onPointerMove={(e) => {
        const d = depart.current;
        if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 10) annuler();
      }}
      onPointerUp={annuler}
      onPointerCancel={annuler}
      onContextMenu={(e) => {
        if (peut && window.matchMedia("(pointer: coarse)").matches) e.preventDefault();
      }}
      data-testid="messagerie-message"
    >
      {peut && (barre || appui) && !paletteOuverte && (
        <div className="jvm-qb" role="toolbar" aria-label={t("reagir")} data-bas={bas && !appui}>
          {REACTIONS_RAPIDES.map((e) => (
            <button
              key={e}
              type="button"
              className="jvm-q"
              aria-pressed={mien === e}
              aria-label={e}
              onClick={() => onReagir(mien === e ? null : e)}
              data-testid="messagerie-reaction-rapide"
            >
              {e}
            </button>
          ))}
          <span className="jvm-qsep" />
          <button
            type="button"
            className="jvm-q jvm-qplus"
            data-palette-ouvre
            aria-label={t("tousEmojis")}
            aria-expanded={paletteOuverte}
            onClick={() => ref.current && onPlus(ref.current)}
            data-testid="messagerie-reaction-plus"
          >
            <SmilePlusIcon strokeWidth={2} />
          </button>
        </div>
      )}
      <div className="jvm-bulle" data-de="creator" data-grand={emojiSeul(m.text)} data-testid="messagerie-createur">
        {m.text}
      </div>
      {m.reactions.length > 0 && (
        <div className="jvm-rxs">
          {m.reactions.map((r) =>
            peut ? (
              <button
                key={r.emoji}
                type="button"
                className="jvm-rx"
                data-mine={r.mine}
                data-tip={r.mine ? t("retirer") : r.autres.map((n) => n ?? t("equipe")).join(", ")}
                aria-label={r.mine ? t("retirerAria", { emoji: r.emoji }) : t("aussiAria", { emoji: r.emoji })}
                onClick={() => onReagir(r.mine ? null : r.emoji)}
                data-testid="messagerie-reaction"
              >
                {r.emoji}
                {r.n > 1 && <b>{r.n}</b>}
              </button>
            ) : (
              <span key={r.emoji} className="jvm-rx" data-mine={r.mine} data-testid="messagerie-reaction">
                {r.emoji}
                {r.n > 1 && <b>{r.n}</b>}
              </span>
            ),
          )}
        </div>
      )}
    </div>
  );
}

function Conversation({
  fil,
  resume,
  onRetour,
  onFermer,
}: {
  fil: Ouvert;
  resume: Fil | null;
  onRetour: () => void;
  onFermer: () => void;
}) {
  const t = useTranslations("admin.common.Messagerie");
  const errorText = useConvexError();
  const duree = useDuree();
  const dates = useDates();
  const now = useMaintenant();
  const data = useQuery(api.missionThread.getTeamThread, { projectId: fil.projectId, id: fil.assignmentId });
  const repondre = useMutation(api.missionThread.sendTeamReply);
  const reagir = useMutation(api.missionThread.reactToMessage);
  const [texte, setTexte] = useState("");
  const [envoi, setEnvoi] = useState<Envoi | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  // La barre de réactions : au survol (ordinateur) ou à l'appui long (téléphone).
  const [survol, setSurvol] = useState<{ id: string; bas: boolean } | null>(null);
  const [appui, setAppui] = useState<string | null>(null);
  const [paletteReaction, setPaletteReaction] = useState<{ id: string; style: CSSProperties } | null>(null);
  const [paletteSaisie, setPaletteSaisie] = useState(false);
  const basRef = useRef<HTMLDivElement>(null);
  const champ = useRef<HTMLTextAreaElement>(null);
  const nbMessages = data?.messages.length ?? 0;

  useEffect(() => {
    basRef.current?.scrollIntoView({ block: "end" });
  }, [nbMessages, envoi]);

  const envoyer = async (contenu: string) => {
    const propre = contenu.trim();
    if (propre === "" || envoi?.etat === "envoi") return;
    setEnvoi({ texte: propre, etat: "envoi" });
    setErreur(null);
    setTexte("");
    try {
      await repondre({ projectId: fil.projectId, id: fil.assignmentId, text: propre });
      setEnvoi(null);
    } catch (e) {
      setEnvoi({ texte: propre, etat: "rate" });
      setErreur(errorText(e));
    }
  };

  // Une réaction compte comme une réponse : le serveur la pose, la liste et le
  // compteur suivent. Pas d'e-mail.
  const reaction = async (id: string, emoji: string | null) => {
    setSurvol(null);
    setAppui(null);
    setPaletteReaction(null);
    try {
      await reagir({ projectId: fil.projectId, messageId: id as Id<"missionMessages">, emoji });
    } catch (e) {
      toast.error(errorText(e, t("reactionRatee")));
    }
  };

  // La palette se pose au-dessus du message, sinon dessous ; sans la place
  // entière, elle raccourcit du côté le plus grand — le message reste visible.
  const ouvrirPaletteReaction = (id: string, bulle: HTMLElement) => {
    if (paletteReaction?.id === id) {
      setPaletteReaction(null);
      return;
    }
    const panneau = bulle.closest<HTMLElement>(".jvm-panneau");
    if (!panneau) return;
    const p = panneau.getBoundingClientRect();
    const b = bulle.getBoundingClientRect();
    // Les réactions posées débordent sous la bulle : la palette s'écarte d'autant.
    const ecartDessous = bulle.dataset.rx === "true" ? 24 : 10;
    const dessus = b.top - p.top - 10 - 12;
    const dessous = p.bottom - b.bottom - ecartDessous - 12;
    let style: CSSProperties;
    if (dessus >= HAUTEUR_PALETTE) style = { top: b.top - p.top - 10 - HAUTEUR_PALETTE };
    else if (dessous >= HAUTEUR_PALETTE) style = { top: b.bottom - p.top + ecartDessous };
    else if (Math.max(dessus, dessous) >= HAUTEUR_PALETTE_MIN) {
      style = dessus >= dessous ? { top: 12, height: dessus } : { top: b.bottom - p.top + ecartDessous, height: dessous };
    } else style = { top: 12 };
    setPaletteReaction({ id, style });
  };

  // L'emoji choisi s'insère là où on écrit, et la palette se ferme.
  const inserer = (emoji: string) => {
    const el = champ.current;
    const debut = el?.selectionStart ?? texte.length;
    const fin = el?.selectionEnd ?? texte.length;
    const suite = texte.slice(0, debut) + emoji + texte.slice(fin);
    setPaletteSaisie(false);
    if (suite.length > MISSION_MESSAGE_MAX) return;
    setTexte(suite);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(debut + emoji.length, debut + emoji.length);
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    });
  };

  const nom = data?.creator.name ?? resume?.creator.name ?? "";
  const photo = data?.creator.photoUrl ?? resume?.creator.photoUrl ?? null;
  const mission = data?.mission ?? resume?.mission ?? null;
  const statut = mission ? t("statut", { status: mission.status }) : "";
  const ton = mission?.status === "video_rejected" ? "neg" : mission?.status === "published" || mission?.status === "paid" ? "pos" : undefined;
  const langue = t("langue", { code: data?.creator.locale ?? "fr" });
  const attente = data?.etat.aRepondre && data.etat.depuis !== null ? now - data.etat.depuis : null;

  // Les jours, dans l'ordre du fil.
  let jourPrecedent = "";

  return (
    <>
      <div className="jvm-ctete">
        <button type="button" className="jvm-rond" aria-label={t("retour")} onClick={onRetour} data-testid="messagerie-retour">
          <ChevronLeftIcon strokeWidth={2.2} />
        </button>
        <Visage nom={nom} url={photo} petit />
        <span className="jvm-corps">
          <span className="jvm-r1">
            <b>{nom}</b>
            {(data?.projectName ?? resume?.projectName) && <span className="jvm-puce">{data?.projectName ?? resume?.projectName}</span>}
          </span>
          {mission && (
            <span className="jvm-mission">
              <span>{mission.titre ? t("citation", { titre: mission.titre }) : t("sansScript")}</span>
              {statut !== "" && (
                <span className="jvm-statut" data-ton={ton}>
                  {statut}
                </span>
              )}
            </span>
          )}
        </span>
        {data && (
          <Link
            prefetch={false}
            className="jvm-rond"
            href={`/admin/voir/${data.projectSlug}/${data.creator.id}/assignments/${fil.assignmentId}`}
            aria-label={t("ouvrirMission")}
            title={t("ouvrirMission")}
          >
            <ExternalLinkIcon strokeWidth={2.2} />
          </Link>
        )}
        <button type="button" className="jvm-rond jvm-fermer-mobile" aria-label={t("fermer")} onClick={onFermer}>
          <XIcon strokeWidth={2.2} />
        </button>
      </div>
      <div className="jvm-fil" data-testid="messagerie-conversation">
        {data?.messages.map((m) => {
          const jour = dates.cle.format(m.at);
          const separateur = jour !== jourPrecedent ? dates.jour.format(m.at) : null;
          jourPrecedent = jour;
          const qui = m.via === "claude" ? t("claude") : m.mine ? t("toi") : (m.author ?? t("equipe"));
          return (
            <div key={m.id} style={{ display: "contents" }}>
              {separateur && <div className="jvm-jour">{separateur}</div>}
              {m.kind === "rejection" ? (
                <div className="jvm-refus" data-testid="messagerie-refus">
                  <div className="jvm-h">
                    <BanIcon strokeWidth={2.2} />
                    {t("refus")}
                    <span>
                      {qui} · {dates.heure.format(m.at)}
                    </span>
                  </div>
                  <p>{m.text}</p>
                </div>
              ) : (
                <>
                  {m.from === "creator" ? (
                    <MessageCreateur
                      m={m}
                      peut={data?.canReply ?? false}
                      barre={survol?.id === m.id}
                      bas={survol?.id === m.id && survol.bas}
                      actif={survol?.id === m.id || paletteReaction?.id === m.id || appui === m.id}
                      appui={appui === m.id}
                      paletteOuverte={paletteReaction?.id === m.id}
                      onSurvol={(bas) => setSurvol({ id: m.id, bas })}
                      onQuitte={() => setSurvol((o) => (o?.id === m.id ? null : o))}
                      onAppui={() => setAppui(m.id)}
                      onReagir={(emoji) => void reaction(m.id, emoji)}
                      onPlus={(bulle) => ouvrirPaletteReaction(m.id, bulle)}
                    />
                  ) : (
                    <div className="jvm-bulle" data-de="team" data-grand={emojiSeul(m.text)} data-testid="messagerie-equipe">
                      {m.text}
                    </div>
                  )}
                  <div className="jvm-meta" data-de={m.from}>
                    {m.from === "team" ? (
                      <>
                        {qui} · {dates.heure.format(m.at)} · <MailIcon strokeWidth={2} /> {t("parEmail")}
                      </>
                    ) : (
                      dates.heure.format(m.at)
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })}
        {attente !== null && !envoi && (
          <div className="jvm-attend" data-long={attente >= ATTENTE_LONGUE_MS} data-testid="messagerie-attente">
            {t("sansReponse", { duree: duree(attente, true) })}
          </div>
        )}
        {envoi && (
          <>
            <div className="jvm-bulle" data-de="team" data-etat={envoi.etat} data-grand={emojiSeul(envoi.texte)}>
              {envoi.texte}
            </div>
            {envoi.etat === "envoi" ? (
              <div className="jvm-meta" data-de="team">
                <span className="jvm-tourne" />
                {t("envoi")}
              </div>
            ) : (
              <div className="jvm-rate" role="alert" title={erreur ?? undefined}>
                {t("pasEnvoye")}
                <button type="button" onClick={() => void envoyer(envoi.texte)}>
                  {t("reessayer")}
                </button>
              </div>
            )}
          </>
        )}
        <div ref={basRef} />
      </div>
      {appui && (
        <button
          type="button"
          className="jvm-voile"
          aria-label={t("fermerReactions")}
          onClick={() => {
            setAppui(null);
            setPaletteReaction(null);
          }}
        />
      )}
      {paletteReaction && (
        <PaletteEmojis
          pourReagir
          style={paletteReaction.style}
          onChoisir={(emoji) => void reaction(paletteReaction.id, emoji)}
          onFermer={() => setPaletteReaction(null)}
          testId="messagerie-palette-reaction"
        />
      )}
      {data && data.canReply ? (
        <form
          className="jvm-saisie"
          onSubmit={(e) => {
            e.preventDefault();
            void envoyer(texte);
          }}
        >
          {paletteSaisie && (
            <PaletteEmojis
              onChoisir={inserer}
              onFermer={() => setPaletteSaisie(false)}
              testId="messagerie-palette-saisie"
            />
          )}
          <div className="jvm-boite">
            <textarea
              ref={champ}
              rows={1}
              value={texte}
              maxLength={MISSION_MESSAGE_MAX}
              onChange={(e) => {
                setTexte(e.target.value);
                e.target.style.height = "auto";
                e.target.style.height = `${e.target.scrollHeight}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void envoyer(texte);
                }
              }}
              placeholder={t(data.etat.aRepondre ? "placeholderAttente" : "placeholderLibre", { nom, langue })}
              aria-label={t(data.etat.aRepondre ? "placeholderAttente" : "placeholderLibre", { nom, langue })}
              data-testid="messagerie-saisie"
            />
            <button
              type="button"
              className="jvm-emo"
              data-palette-ouvre
              aria-label={t("ajouterEmoji")}
              aria-expanded={paletteSaisie}
              onClick={() => setPaletteSaisie((o) => !o)}
              data-testid="messagerie-emojis"
            >
              <SmileIcon strokeWidth={2} />
            </button>
            <button type="submit" className="jvm-envoyer" disabled={texte.trim() === "" || envoi?.etat === "envoi"} aria-label={t("envoyer")} data-testid="messagerie-envoyer">
              <ArrowUpIcon strokeWidth={2.4} />
            </button>
          </div>
        </form>
      ) : data ? (
        <div className="jvm-lecture">{t("lectureSeule")}</div>
      ) : null}
    </>
  );
}
