import { AtSignIcon, GhostIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * LE LOGO D'UNE PLATEFORME, en tuile — pour qu'une ligne de compte se lise d'un
 * coup d'œil (« le TikTok », « l'Instagram ») sans lire le nom.
 *
 * lucide n'a plus de logos de marque : les glyphes sont dessinés ici, au trait
 * simple, à la taille d'une icône. Une plateforme inconnue retombe sur « @ ».
 */
export function PlatformGlyph({
  plateforme,
  className,
}: {
  plateforme: string;
  className?: string;
}) {
  const dark = plateforme === "TikTok";
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-xl",
        dark ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-900",
        className,
      )}
    >
      <Glyph plateforme={plateforme} size={20} />
    </span>
  );
}

/**
 * Le logo SEUL, sans tuile, à la couleur du texte — pour une ligne de liste où
 * il accompagne une pastille (« À publier » sur TikTok et Instagram).
 */
export function PlatformIcon({
  plateforme,
  size = 16,
  className,
}: {
  plateforme: string;
  size?: number;
  className?: string;
}) {
  return (
    <span aria-hidden className={cn("inline-flex shrink-0", className)}>
      <Glyph plateforme={plateforme} size={size} />
    </span>
  );
}

function Glyph({ plateforme, size }: { plateforme: string; size: number }) {
  switch (plateforme) {
    case "TikTok":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
          <path d="M14 3h3c.2 1.9 1.6 3.4 3.5 3.6v3c-1.3 0-2.5-.4-3.5-1.1V15a6 6 0 1 1-6-6v3.1A3 3 0 1 0 14 15V3z" />
        </svg>
      );
    case "Instagram":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="17.5" cy="6.5" r="1.2" fill="currentColor" stroke="none" />
        </svg>
      );
    case "YouTube":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
          <rect x="2.5" y="5" width="19" height="14" rx="4" />
          <path d="M10 9.5v5l4.5-2.5z" fill="currentColor" />
        </svg>
      );
    case "Facebook":
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor">
          <path d="M13.5 21v-7.5H16l.4-3h-2.9V8.6c0-.9.3-1.5 1.5-1.5h1.5V4.4c-.3 0-1.2-.1-2.2-.1-2.2 0-3.8 1.4-3.8 3.9v2.3H8v3h2.5V21h3z" />
        </svg>
      );
    case "Snapchat":
      return <GhostIcon style={{ width: size, height: size }} />;
    default:
      return <AtSignIcon style={{ width: size, height: size }} />;
  }
}
