"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useLocale, useTranslations } from "next-intl";
import { SearchIcon } from "lucide-react";
import {
  chargerEmojis,
  chercher,
  lireRecents,
  noterRecent,
  ONGLET_RECENTS,
  ONGLETS,
  SECTIONS,
  type EmojiLigne,
} from "@/lib/emoji/palette";

/**
 * TOUS LES EMOJIS — la palette de la messagerie de l'admin (maquette des
 * emojis, 14/12/2026, états 2 et 8) : une recherche, les récents, les emojis
 * par famille, et les onglets en bas pour sauter d'une famille à l'autre.
 *
 * Choisir un emoji le passe en tête des récents et ferme la palette (c'est
 * l'écran parent qui la ferme, dans `onChoisir`). Échap ou un clic à côté la
 * ferment aussi.
 */
export function PaletteEmojis({
  onChoisir,
  onFermer,
  style,
  pourReagir = false,
  testId,
}: {
  onChoisir: (emoji: string) => void;
  onFermer: () => void;
  style?: CSSProperties;
  /** Réagir à un message (sinon : écrire une réponse). Seule la position change. */
  pourReagir?: boolean;
  testId?: string;
}) {
  const t = useTranslations("admin.common.Messagerie");
  const locale = useLocale();
  const [emojis, setEmojis] = useState<EmojiLigne[] | null>(null);
  const [recents] = useState(lireRecents);
  const [q, setQ] = useState("");
  const [onglet, setOnglet] = useState<string>(ONGLET_RECENTS);
  const racine = useRef<HTMLDivElement>(null);
  const defile = useRef<HTMLDivElement>(null);
  const champ = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let vivant = true;
    void chargerEmojis().then((e) => {
      if (vivant) setEmojis(e);
    });
    return () => {
      vivant = false;
    };
  }, []);

  // Un clic à côté ferme. `pointerdown` : avant que le clic n'atteigne un
  // autre bouton (celui qui l'a ouverte la referme lui-même).
  useEffect(() => {
    const dehors = (e: PointerEvent) => {
      const cible = e.target as Element | null;
      if (!racine.current || !cible || racine.current.contains(cible)) return;
      if (cible.closest("[data-palette-ouvre]")) return;
      onFermer();
    };
    document.addEventListener("pointerdown", dehors);
    return () => document.removeEventListener("pointerdown", dehors);
  }, [onFermer]);

  // Au clavier, on cherche tout de suite (pas sur téléphone : le clavier
  // couvrirait la palette).
  useEffect(() => {
    if (window.matchMedia("(hover: hover)").matches) champ.current?.focus({ preventScroll: true });
  }, []);

  const libelle = (e: EmojiLigne) => (locale.startsWith("fr") ? e[2] : e[3]);
  const choisir = (emoji: string) => {
    noterRecent(emoji);
    onChoisir(emoji);
  };
  const trouves = emojis && q.trim() !== "" ? chercher(emojis, q) : null;

  const allerA = (cle: string) => {
    setQ("");
    setOnglet(cle);
    requestAnimationFrame(() => {
      const zone = defile.current;
      const section = zone?.querySelector<HTMLElement>(`[data-section="${cle}"]`);
      if (zone && section) zone.scrollTop = section.offsetTop - zone.offsetTop;
    });
  };

  // L'onglet allumé suit la famille qu'on voit en faisant défiler.
  const suivre = () => {
    const zone = defile.current;
    if (!zone || trouves) return;
    let courant: string = ONGLET_RECENTS;
    for (const s of zone.querySelectorAll<HTMLElement>("[data-section]")) {
      if (s.offsetTop - zone.offsetTop <= zone.scrollTop + 8) courant = s.dataset.onglet ?? courant;
    }
    setOnglet(courant);
  };

  const grille = (liste: readonly (string | EmojiLigne)[]) => (
    <div className="jvm-pgrille">
      {liste.map((x) => {
        const e = typeof x === "string" ? x : x[0];
        const nom = typeof x === "string" ? (emojis?.find((l) => l[0] === x) ?? null) : x;
        return (
          <button
            key={e}
            type="button"
            className="jvm-pe"
            aria-label={nom ? libelle(nom) : e}
            title={nom ? libelle(nom) : undefined}
            onClick={() => choisir(e)}
            data-testid="palette-emoji"
          >
            {e}
          </button>
        );
      })}
    </div>
  );

  return (
    <div
      ref={racine}
      className="jvm-palette"
      data-sens={pourReagir ? "reaction" : "saisie"}
      style={style}
      role="dialog"
      aria-label={t("tousEmojis")}
      data-testid={testId}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          // La messagerie ne se ferme pas avec : seulement la palette.
          e.preventDefault();
          onFermer();
        }
      }}
    >
      <label className="jvm-pcherche">
        <SearchIcon strokeWidth={2.2} />
        <input
          ref={champ}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && trouves && trouves[0]) {
              e.preventDefault();
              choisir(trouves[0][0]);
            }
          }}
          placeholder={t("chercherEmoji")}
          aria-label={t("chercherEmoji")}
          data-testid="palette-recherche"
        />
      </label>
      <div ref={defile} className="jvm-pdefile" onScroll={suivre}>
        {trouves && trouves.length === 0 && <p className="jvm-pvide">{t("aucunEmoji", { q: q.trim() })}</p>}
        {trouves && trouves.length !== 0 && grille(trouves)}
        {!trouves && (
          <>
            <section data-section={ONGLET_RECENTS} data-onglet={ONGLET_RECENTS}>
              <h4 className="jvm-pcat">{t("recents")}</h4>
              {grille(recents)}
            </section>
            {emojis &&
              SECTIONS.map((g) => (
                <section key={g.id} data-section={g.cle} data-onglet={g.onglet}>
                  <h4 className="jvm-pcat">{t("groupe", { id: String(g.id) })}</h4>
                  {grille(emojis.filter((e) => e[1] === g.id))}
                </section>
              ))}
          </>
        )}
      </div>
      <div className="jvm-ponglets" role="tablist">
        {ONGLETS.map((o) => (
          <button
            key={o.cle}
            type="button"
            role="tab"
            aria-selected={!trouves && onglet === o.cle}
            aria-label={o.id === null ? t("recents") : t("groupe", { id: String(o.id) })}
            onClick={() => allerA(o.cle)}
          >
            {o.cle}
          </button>
        ))}
      </div>
    </div>
  );
}
