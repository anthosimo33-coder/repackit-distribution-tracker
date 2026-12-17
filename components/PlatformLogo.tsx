import type { CSSProperties, ReactNode } from "react";
import { PLATEFORMES } from "@/convex/platforms";
import { cn } from "@/lib/utils";

/**
 * LE LOGO D'UNE PLATEFORME, en icône d'application — la tuile arrondie aux
 * couleurs de la marque, posée devant son nom partout dans Jarvia (badges,
 * filtres, listes, formulaires).
 *
 * Une seule définition : un écran qui affiche « TikTok », « Instagram »… passe
 * par `PlatformLogo` (le logo seul) ou `PlatformLabel` (logo + nom).
 *
 * Fond en CSS, glyphe en SVG sans `id` : aucun dégradé SVG à référencer, donc
 * rien qui casse quand le même logo est rendu cent fois (une liste de posts)
 * ou dans un menu masqué. Aucun hook : utilisable côté serveur comme client.
 *
 * Décoratif (`aria-hidden`) : le nom de la plateforme est toujours écrit à
 * côté, ou porté par l'élément parent.
 */
export function PlatformLogo({
  plateforme,
  size = "1.15em",
  className,
}: {
  plateforme: string;
  /** En px, ou toute longueur CSS — par défaut, proportionnel au texte. */
  size?: number | string;
  className?: string;
}) {
  const logo = LOGOS[plateforme];
  return (
    <span
      aria-hidden="true"
      data-platform-logo={plateforme}
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[24%] align-[-0.2em]",
        logo === undefined &&
          "bg-slate-200 text-slate-600 admin:bg-[var(--jv-ctl)] admin:text-[var(--jv-tx2)]",
        className,
      )}
      style={{ width: size, height: size, ...logo?.fond }}
    >
      {/* Style EN LIGNE : des feuilles de la refonte stylent tout `svg`
          descendant d'un conteneur (`.tg svg{width:12px}`, `stroke` hérité) ;
          le logo garde sa taille et ses couleurs où qu'on le pose. */}
      <svg viewBox="0 0 24 24" style={SVG_FIGE}>
        {logo?.glyphe ?? INCONNUE}
      </svg>
    </span>
  );
}

/**
 * Le logo suivi du nom (« [logo] TikTok »). `children` remplace le nom quand
 * le libellé dit autre chose (« TikTok · @ines »).
 */
export function PlatformLabel({
  plateforme,
  size,
  className,
  children,
}: {
  plateforme: string;
  size?: number | string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    // `items-baseline` + logo `self-center` : la ligne de base du bloc est
    // celle du TEXTE, pas le bas du logo — posé au milieu d'une phrase, le
    // nom reste sur la ligne des mots voisins (sinon il remonte de ~3 px).
    <span className={cn("inline-flex min-w-0 items-baseline gap-[0.4em]", className)}>
      <PlatformLogo plateforme={plateforme} size={size} className="self-center" />
      <span className="min-w-0 truncate">{children ?? plateforme}</span>
    </span>
  );
}

/**
 * Options de filtre des plateformes, logo compris — pour `FilterMultiSelect`.
 * Sans argument : les cinq plateformes de publication, dans l'ordre d'affichage.
 */
export function platformFilterOptions(
  plateformes: readonly string[] = PLATEFORMES,
): { value: string; label: string; icon: ReactNode }[] {
  return plateformes.map((p) => ({
    value: p,
    label: p,
    icon: <PlatformLogo plateforme={p} size={18} />,
  }));
}

const SVG_FIGE: CSSProperties = {
  display: "block",
  width: "100%",
  height: "100%",
  margin: 0,
  fill: "none",
  stroke: "none",
};

// ── Les cinq logos ─────────────────────────────────────────────────────────
// Glyphes dessinés sur une grille 24 × 24, fonds aux couleurs officielles.

/** La note de TikTok, centrée dans la tuile (tracé de 15,5 × 18). */
const NOTE_TIKTOK =
  "M14 3h3c.2 1.9 1.6 3.4 3.5 3.6v3c-1.3 0-2.5-.4-3.5-1.1V15a6 6 0 1 1-6-6v3.1A3 3 0 1 0 14 15V3z";
const NOTE_PLACEE = "translate(12 12) scale(.68) translate(-12.75 -12)";

/** Le fantôme de Snapchat (tracé de 16 × 16, centré en 12,11). */
const FANTOME =
  "M12 3c3 0 5 2.2 5 5v2.5l2 .8-2 1.2c.5 1.5 2 2.5 3 3-1.5.8-3 .5-3.5 1.5S15 19 12 19s-3.5-1-4.5-2-2-.7-3.5-1.5c1-.5 2.5-1.5 3-3l-2-1.2 2-.8V8c0-2.8 2-5 5-5z";

const LOGOS: Record<string, { fond: CSSProperties; glyphe: ReactNode }> = {
  TikTok: {
    // Liseré clair intérieur : la tuile noire reste lisible sur le thème sombre.
    fond: { background: "#000", boxShadow: "inset 0 0 0 1px rgba(255,255,255,.16)" },
    glyphe: (
      <>
        <path d={NOTE_TIKTOK} fill="#25F4EE" transform={`translate(-.7 -.7) ${NOTE_PLACEE}`} />
        <path d={NOTE_TIKTOK} fill="#FE2C55" transform={`translate(.7 .7) ${NOTE_PLACEE}`} />
        <path d={NOTE_TIKTOK} fill="#fff" transform={NOTE_PLACEE} />
      </>
    ),
  },
  Instagram: {
    fond: {
      background:
        "radial-gradient(circle at 30% 107%, #fdf497 0%, #fdf497 5%, #fd5949 45%, #d6249f 60%, #285aeb 90%)",
    },
    glyphe: (
      <g fill="none" stroke="#fff" strokeWidth="1.9">
        <rect x="5" y="5" width="14" height="14" rx="4.2" />
        <circle cx="12" cy="12" r="3.4" />
        <circle cx="16.15" cy="7.85" r="1.05" fill="#fff" stroke="none" />
      </g>
    ),
  },
  YouTube: {
    fond: { background: "#ff0000" },
    glyphe: (
      <path
        d="M9.7 8.3 16.2 12l-6.5 3.7z"
        fill="#fff"
        stroke="#fff"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    ),
  },
  Facebook: {
    fond: { background: "#0866ff" },
    glyphe: (
      <path
        d="M13.3 24v-8.9h2.8l.45-3.3H13.3V9.8c0-.95.3-1.6 1.65-1.6h1.7V5.25c-.3-.04-1.3-.13-2.45-.13-2.45 0-4.1 1.5-4.1 4.2v2.5H7.3v3.3h2.8V24z"
        fill="#fff"
      />
    ),
  },
  Snapchat: {
    fond: { background: "#fffc00" },
    glyphe: (
      <path
        d={FANTOME}
        fill="#fff"
        stroke="#000"
        strokeWidth="1.5"
        strokeLinejoin="round"
        transform="translate(12 12.4) scale(.82) translate(-12 -11)"
      />
    ),
  },
};

/** Plateforme inconnue : « @ » au trait, à la couleur du texte de la tuile. */
const INCONNUE = (
  <path
    d="M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    transform="translate(12 12) scale(.62) translate(-12 -12)"
  />
);
