"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import styles from "./privacy.module.css";

export type PrivacySection = {
  id: string;
  /** « 01 », affiché devant le titre. */
  n: string;
  /** Le libellé du sommaire. */
  title: string;
  /** Le titre de la section, quand il est plus long que son libellé. */
  heading?: string;
};

/**
 * Le sommaire de `/privacy`.
 *
 * - Ordinateur (≥ 1024 px) : une colonne collée à gauche du texte ; la section
 *   lue est surlignée.
 * - En dessous : une barre « Contents · 02 · When you apply » collée sous la
 *   capsule, qui ouvre la liste dans une feuille (`<dialog>` modal : Échap, focus
 *   piégé et retour du focus sont ceux du navigateur).
 *
 * Les deux sont dans le DOM ; la feuille de style n'en montre qu'un — jamais
 * Tailwind ET le module sur le même élément.
 */
export function PrivacyContents({ sections }: { sections: readonly PrivacySection[] }) {
  const [active, setActive] = useState(sections[0]?.id ?? "");
  const sheet = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const seen = new Map<string, boolean>();
    // Une bande sous la capsule (et sous la barre « Contents » au téléphone) :
    // la section lue est la première qui la touche. Son haut (170 px) passe
    // sous l'arrivée d'un saut de section (scroll-margin 100 / 150 px), pour
    // que la section précédente, qui finit là, n'y soit plus.
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id, e.isIntersecting);
        const first = sections.find((s) => seen.get(s.id));
        if (first) setActive(first.id);
      },
      { rootMargin: "-170px 0px -50% 0px" },
    );
    for (const s of sections) {
      const el = document.getElementById(s.id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, [sections]);

  const current = sections.find((s) => s.id === active) ?? sections[0];
  const close = () => sheet.current?.close();

  return (
    <>
      <nav aria-label="On this page" className={styles.toc}>
        {sections.map((s) => (
          <a
            key={s.id}
            href={`#${s.id}`}
            aria-current={s.id === active ? "location" : undefined}
            className={styles.tocLink}
          >
            <span>{s.n}</span>
            {s.title}
          </a>
        ))}
      </nav>

      <div className={styles.pillBar}>
        <button
          type="button"
          className={styles.pill}
          aria-haspopup="dialog"
          onClick={() => sheet.current?.showModal()}
        >
          <span className={styles.mono}>Contents</span>
          <span className={styles.cur}>
            {current ? `${current.n} · ${current.title}` : null}
          </span>
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </div>

      {/* Un clic sur le fond (hors de la feuille) atteint le <dialog> lui-même : on ferme. */}
      <dialog
        ref={sheet}
        className={styles.sheet}
        aria-labelledby="privacy-contents-t"
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
      >
        <div className={styles.sheetIn}>
          <div className={styles.sheetHead}>
            <p id="privacy-contents-t" className={cn(styles.mono, styles.sheetTitle)}>
              On this page
            </p>
            <button type="button" className={styles.close} aria-label="Close contents" onClick={close}>
              <svg viewBox="0 0 24 24" aria-hidden>
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
          <nav aria-label="Contents">
            {sections.map((s) => (
              <a
                key={s.id}
                href={`#${s.id}`}
                onClick={close}
                aria-current={s.id === active ? "location" : undefined}
                className={styles.sheetLink}
              >
                <span>{s.n}</span>
                {s.title}
                {s.id === active ? <i aria-hidden /> : null}
              </a>
            ))}
          </nav>
        </div>
      </dialog>
    </>
  );
}
