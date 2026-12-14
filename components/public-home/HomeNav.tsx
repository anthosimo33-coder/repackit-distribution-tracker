"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale } from "next-intl";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { ArrowRightIcon, ArrowUpRightIcon, CheckIcon, ChevronDownIcon, XIcon } from "lucide-react";
import { BrandMark } from "@/components/brand/BrandMark";
import { LOCALES, LOCALE_LABELS, type Locale } from "@/i18n/locales";
import { CAREERS_PATH } from "@/lib/careers-roles";
import { writeLocaleCookie } from "@/i18n/locale-cookie";
import { cn } from "@/lib/utils";
import styles from "./home.module.css";

export type HomeNavLabels = {
  main: string;
  home: string;
  studio: string;
  creators: string;
  faq: string;
  signIn: string;
  menu: string;
  menuOpen: string;
  menuClose: string;
  language: string;
  languageCurrent: string;
  /** « On recrute », la pastille verte. */
  hiring: string;
  /** « 4 postes ouverts » : ce que le chiffre de la pastille veut dire, lu à voix haute. */
  hiringRoles: string;
};

/**
 * `home` : l'accueil, ses sections en ancres, la langue au choix.
 * `careers` : les pages carrières, en anglais seulement (les offres le sont pour
 * les quatre pays) — les sections renvoient à l'accueil, la pastille est la
 * page en cours et le choix de langue disparaît, il ne changerait rien.
 * `privacy` : pareil, sauf la pastille, qui reste penchée (ce n'est pas la
 * page en cours).
 */
export type HomeNavPage = "home" | "careers" | "privacy";

/** Sections de la page, dans l'ordre de la barre. */
const SECTIONS = [
  { id: "apps", key: "studio" },
  { id: "studio", key: "creators" },
  { id: "faq", key: "faq" },
] as const;

/** Au-delà, la capsule passe en mode « défilement » : plus opaque, plus basse. */
const SCROLLED_AT = 24;
/** Ligne de lecture : la section active est celle qui traverse ce point. */
const READING_LINE = 0.45;
const DESKTOP = "(min-width: 1024px)";

const FOCUS = "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9d7fe8]";

/**
 * Barre du haut de la page d'accueil publique — la « capsule flottante ».
 *
 * Ordinateur (≥ 1024 px) : une capsule centrée, fixe, qui se resserre et
 * s'opacifie dès qu'on défile ; la section en cours de lecture est marquée.
 * La langue s'ouvre en menu sous son bouton.
 *
 * Téléphone et tablette : la capsule prend la largeur, garde « Se connecter »
 * et un bouton menu. Le menu est une feuille modale (focus piégé, Échap,
 * défilement de la page bloqué) qui porte les sections, la langue et le
 * bouton de connexion.
 *
 * Les libellés viennent du composant serveur : rien à charger ici.
 */
export function HomeNav({
  labels,
  openRoles,
  page = "home",
}: {
  labels: HomeNavLabels;
  /** Nombre de postes ouverts ; 0 → ni pastille, ni chiffre sur le bouton menu. */
  openRoles: number;
  page?: HomeNavPage;
}) {
  const sectionHref = (id: string) => (page === "home" ? `#${id}` : `/#${id}`);
  const [scrolled, setScrolled] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [langOpen, setLangOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  // Défilement : un seul calcul par image, jamais dans le gestionnaire.
  useEffect(() => {
    let raf = 0;
    const measure = () => {
      raf = 0;
      setScrolled(window.scrollY > SCROLLED_AT);
      const line = window.innerHeight * READING_LINE;
      let current: string | null = null;
      for (const { id } of SECTIONS) {
        const rect = document.getElementById(id)?.getBoundingClientRect();
        if (rect && rect.top <= line && rect.bottom > line) current = id;
      }
      setActive(current);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  const menuButton = useRef<HTMLButtonElement | null>(null);
  // Stable : la feuille s'en sert dans un effet, qui ne doit pas se rejouer à
  // chaque rendu de la barre (défilement, section active).
  const closeMenu = useCallback((restoreFocus: boolean) => {
    setMenuOpen(false);
    if (restoreFocus) menuButton.current?.focus();
  }, []);

  return (
    <>
      <div
        className={cn(
          styles.entFade,
          "pointer-events-none fixed inset-x-0 z-40 flex justify-center px-3 transition-[top] duration-300 ease-out motion-reduce:transition-none lg:px-0",
          scrolled ? "top-3 lg:top-4" : "top-3 lg:top-6",
        )}
        style={{ "--d": "1.9s" } as React.CSSProperties}
      >
        <nav
          aria-label={labels.main}
          className={cn(
            "pointer-events-auto flex h-[58px] w-full items-center justify-between rounded-full border pr-[7px] pl-3 backdrop-blur-[16px] backdrop-saturate-[1.4] transition-[height,padding,background-color,border-color,box-shadow] duration-300 ease-out motion-reduce:transition-none lg:w-auto lg:justify-start",
            scrolled
              ? "border-white/[.12] bg-[rgba(16,16,20,.82)] shadow-[0_14px_40px_rgba(0,0,0,.5)] lg:h-[52px] lg:pr-1.5 lg:pl-3"
              : "border-white/10 bg-[rgba(22,22,26,.55)] shadow-[0_10px_30px_rgba(0,0,0,.35)] lg:h-14 lg:bg-[rgba(22,22,26,.45)] lg:pr-2 lg:pl-3.5",
          )}
        >
          <Link
            href="/"
            aria-label={labels.home}
            className={cn(FOCUS, "flex items-center gap-[9px] rounded-full text-[#f4f4f5] lg:gap-2.5", scrolled ? "lg:pr-4" : "lg:pr-[18px]")}
          >
            <BrandMark
              size={28}
              className={cn(
                "rounded-[7px] border border-white/10 transition-[width,height] duration-300 motion-reduce:transition-none",
                scrolled && "lg:size-[26px]!",
              )}
            />
            <span className={cn(styles.display, "text-sm tracking-[.14em]!")}>
              {/* i18n-exempt: nom de la marque — ne se traduit pas. */}
              JARVIA
            </span>
          </Link>

          <Divider />
          <div className="hidden items-center gap-0.5 px-1.5 lg:flex">
            {SECTIONS.map(({ id, key }) => (
              <a
                key={id}
                href={sectionHref(id)}
                aria-current={active === id ? "true" : undefined}
                className={cn(
                  FOCUS,
                  "rounded-full px-3.5 py-2 text-sm font-medium transition-colors duration-200",
                  active === id ? "bg-white/[.09] text-[#f4f4f5]" : "text-[#f4f4f5]/72 hover:text-[#f4f4f5]",
                )}
              >
                {labels[key]}
              </a>
            ))}
          </div>
          {openRoles > 0 ? (
            <Link
              href={CAREERS_PATH}
              aria-label={`${labels.hiring} · ${labels.hiringRoles}`}
              aria-current={page === "careers" ? "page" : undefined}
              className={cn(FOCUS, styles.hiring, "hidden lg:inline-flex")}
            >
              <ArrowUpRightIcon aria-hidden className="size-[15px]" strokeWidth={2.4} />
              {labels.hiring}
              <span aria-hidden className={styles.hiringCount}>
                {openRoles}
              </span>
            </Link>
          ) : null}
          <Divider />
          {page === "home" ? (
            <LanguageMenu labels={labels} open={langOpen} setOpen={setLangOpen} />
          ) : (
            <span aria-hidden className="hidden w-3 lg:block" />
          )}

          <div className="flex items-center gap-1.5">
            <Link
              href="/login"
              // `/login` est une route DYNAMIQUE : son prefetch coûte une
              // invocation serveur et ne ramène rien (cf PrimaryLink).
              prefetch={false}
              className={cn(
                FOCUS,
                styles.btn,
                "inline-flex h-11 items-center gap-2 rounded-full bg-[#f4f4f5] px-4 text-sm font-medium text-[#0a0a0b] hover:bg-white lg:h-10 lg:px-[18px]",
              )}
            >
              {labels.signIn}
              <ArrowRightIcon aria-hidden className={cn(styles.btnArrow, "hidden size-3.5 lg:block")} />
            </Link>
            <button
              ref={menuButton}
              type="button"
              aria-label={openRoles > 0 ? `${labels.menuOpen} · ${labels.hiringRoles}` : labels.menuOpen}
              aria-expanded={menuOpen}
              aria-haspopup="dialog"
              onClick={() => setMenuOpen(true)}
              className={cn(FOCUS, "relative flex size-11 items-center justify-center rounded-full bg-white/[.08] text-[#f4f4f5] hover:bg-white/[.14] lg:hidden")}
            >
              <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M4 9h16M4 15h16" />
              </svg>
              {openRoles > 0 ? (
                <span aria-hidden className={styles.burgerCount}>
                  {openRoles}
                </span>
              ) : null}
            </button>
          </div>
        </nav>
      </div>

      {menuOpen ? (
        <MobileMenu labels={labels} openRoles={openRoles} page={page} onClose={closeMenu} />
      ) : null}
    </>
  );
}

function Divider() {
  return <span aria-hidden className="hidden h-5 w-px bg-white/[.12] lg:block" />;
}

/** Changer de langue : le cookie, puis un nouveau rendu serveur de `/`. */
function useChooseLocale() {
  const current = useLocale() as Locale;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const choose = (next: Locale) => {
    if (next === current) return;
    writeLocaleCookie(next);
    startTransition(() => router.refresh());
  };
  return { current, pending, choose };
}

function LanguageMenu({
  labels,
  open,
  setOpen,
}: {
  labels: HomeNavLabels;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const { current, pending, choose } = useChooseLocale();
  const root = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen]);

  return (
    <div ref={root} className="relative mx-1.5 hidden lg:block">
      <button
        ref={button}
        type="button"
        aria-label={labels.languageCurrent}
        aria-expanded={open}
        aria-controls="home-nav-languages"
        onClick={() => setOpen(!open)}
        className={cn(
          FOCUS,
          styles.mono,
          "flex items-center gap-1.5 rounded-full px-3 py-2.5 transition-colors duration-200",
          open ? "bg-white/[.09] text-[#f4f4f5]" : "text-[#f4f4f5]/72 hover:text-[#f4f4f5]",
          pending && "opacity-60",
        )}
      >
        {current}
        <ChevronDownIcon aria-hidden className={cn("size-3 transition-transform duration-200", open && "rotate-180")} />
      </button>
      {open ? (
        <ul
          id="home-nav-languages"
          aria-label={labels.language}
          className={cn(
            styles.navPop,
            "absolute top-[50px] left-1/2 flex w-[232px] -translate-x-1/2 flex-col gap-0.5 rounded-[18px] border border-white/[.12] bg-[rgba(20,20,24,.92)] p-1.5 shadow-[0_24px_60px_rgba(0,0,0,.55)] backdrop-blur-[18px]",
          )}
        >
          {LOCALES.map((l) => (
            <li key={l}>
              <button
                type="button"
                lang={l}
                aria-pressed={l === current}
                onClick={() => {
                  choose(l);
                  setOpen(false);
                  button.current?.focus();
                }}
                className={cn(
                  FOCUS,
                  "flex h-11 w-full items-center justify-between rounded-xl px-3 text-left text-sm font-medium transition-colors duration-150",
                  l === current ? "bg-white/[.06] text-[#f4f4f5]" : "text-[#f4f4f5]/75 hover:bg-white/[.04] hover:text-[#f4f4f5]",
                )}
              >
                {LOCALE_LABELS[l]}
                {l === current ? (
                  <CheckIcon aria-hidden className="size-4 text-[#9d7fe8]" strokeWidth={2.2} />
                ) : (
                  <span aria-hidden className={cn(styles.mono, "text-[11px] text-[#f4f4f5]/45")}>
                    {l}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function MobileMenu({
  labels,
  openRoles,
  page,
  onClose,
}: {
  labels: HomeNavLabels;
  openRoles: number;
  page: HomeNavPage;
  /** `true` : rendre le focus au bouton menu (fermeture sans navigation). */
  onClose: (restoreFocus: boolean) => void;
}) {
  const { current, pending, choose } = useChooseLocale();
  const sheet = useRef<HTMLDivElement | null>(null);
  const closeButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    closeButton.current?.focus();
    const html = document.documentElement;
    const previous = html.style.overflow;
    html.style.overflow = "hidden";

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose(true);
        return;
      }
      if (e.key !== "Tab" || !sheet.current) return;
      const focusables = sheet.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled])");
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    };
    // Passé à la taille ordinateur, la feuille n'a plus de raison d'être.
    const desktop = window.matchMedia(DESKTOP);
    const onDesktop = () => {
      if (desktop.matches) onClose(false);
    };
    document.addEventListener("keydown", onKey);
    desktop.addEventListener("change", onDesktop);
    return () => {
      html.style.overflow = previous;
      document.removeEventListener("keydown", onKey);
      desktop.removeEventListener("change", onDesktop);
    };
  }, [onClose]);

  return (
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-label={labels.menuClose}
        onClick={() => onClose(true)}
        className={cn(styles.navFade, "fixed inset-0 z-50 cursor-default bg-[rgba(5,5,6,.62)] backdrop-blur-[6px]")}
      />
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-label={labels.menu}
        className={cn(
          styles.navPop,
          "fixed inset-x-3 top-3 z-50 flex max-h-[calc(100dvh-24px)] flex-col overflow-y-auto rounded-[28px] border border-white/[.12] bg-[rgba(20,20,24,.94)] px-5 pt-[7px] pb-5 shadow-[0_30px_80px_rgba(0,0,0,.6)] backdrop-blur-[18px]",
        )}
      >
        <div className="-mr-[13px] flex h-11 items-center justify-between">
          <Link href="/" aria-label={labels.home} onClick={() => onClose(false)} className={cn(FOCUS, "flex items-center gap-[9px] rounded-full text-[#f4f4f5]")}>
            <BrandMark size={28} className="rounded-[7px] border border-white/10" />
            <span className={cn(styles.display, "text-sm tracking-[.14em]!")}>
              {/* i18n-exempt: nom de la marque — ne se traduit pas. */}
              JARVIA
            </span>
          </Link>
          <button
            ref={closeButton}
            type="button"
            aria-label={labels.menuClose}
            onClick={() => onClose(true)}
            className={cn(FOCUS, "flex size-11 items-center justify-center rounded-full bg-white/[.08] text-[#f4f4f5] hover:bg-white/[.14]")}
          >
            <XIcon aria-hidden className="size-[18px]" />
          </button>
        </div>

        <nav aria-label={labels.main} className="mt-4 flex flex-col">
          {SECTIONS.map(({ id, key }, i) => (
            <a
              key={id}
              href={page === "home" ? `#${id}` : `/#${id}`}
              onClick={() => onClose(false)}
              className={cn(
                FOCUS,
                styles.display,
                "flex h-16 items-center justify-between text-[30px] leading-none text-[#f4f4f5]",
                (i < SECTIONS.length - 1 || openRoles > 0) && "border-b border-white/[.08]",
              )}
            >
              {labels[key]}
              <ArrowRightIcon aria-hidden className="size-[18px] text-[#f4f4f5]/40" />
            </a>
          ))}
          {openRoles > 0 ? (
            <Link
              href={CAREERS_PATH}
              onClick={() => onClose(false)}
              aria-label={`${labels.hiring} · ${labels.hiringRoles}`}
              aria-current={page === "careers" ? "page" : undefined}
              className={cn(FOCUS, "flex h-[84px] items-center justify-between rounded-[15px] text-[#f4f4f5]")}
            >
              <span className={cn(styles.hiring, styles.hiringBig, "inline-flex")}>
                <ArrowUpRightIcon aria-hidden className="size-[22px]" strokeWidth={2.4} />
                {labels.hiring}
                <span aria-hidden className={styles.hiringCount}>
                  {openRoles}
                </span>
              </span>
              <ArrowRightIcon aria-hidden className="size-[18px] text-[#f4f4f5]/40" />
            </Link>
          ) : null}
        </nav>

        {page === "home" ? (
          <div role="group" aria-label={labels.language} className="mt-5 grid grid-cols-4 gap-1.5">
            {LOCALES.map((l) => (
              <button
                key={l}
                type="button"
                lang={l}
                aria-label={LOCALE_LABELS[l]}
                aria-pressed={l === current}
                disabled={pending}
                onClick={() => choose(l)}
                className={cn(
                  FOCUS,
                  styles.mono,
                  "h-11 rounded-full transition-colors duration-150",
                  l === current
                    ? "bg-[#f4f4f5] text-[#0a0a0b]"
                    : "border border-white/[.14] text-[#f4f4f5]/70 hover:text-[#f4f4f5]",
                )}
              >
                {l}
              </button>
            ))}
          </div>
        ) : null}

        <Link
          href="/login"
          prefetch={false}
          className={cn(
            FOCUS,
            "mt-5 flex h-[54px] shrink-0 items-center justify-center gap-2.5 rounded-full bg-[#f4f4f5] text-[15px] font-medium text-[#0a0a0b] hover:bg-white",
          )}
        >
          {labels.signIn}
          <ArrowRightIcon aria-hidden className="size-4" />
        </Link>
      </div>
    </>
  );
}
