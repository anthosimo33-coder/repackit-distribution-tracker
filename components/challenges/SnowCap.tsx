import { cn } from "@/lib/utils";

/**
 * HABILLAGE DE NOËL — la neige qui s'accroche au bord du haut d'une carte, et
 * deux boules de neige dans un coin.
 *
 * Sobre par décision (12/12/2026) : rien ne passe par-dessus le contenu — pas de
 * neige qui tombe, pas de flocon derrière le texte. Le décor tient aux BORDS de
 * ce qui porte le défi, et nulle part ailleurs.
 *
 * Pur SVG, sans texte : partagé par l'admin et l'espace créateur.
 */

const CAP_PATH =
  "M0 26C0 14 9 8 22 10C30 2 50 1 60 8C72 2 92 2 102 9C114 3 134 3 144 10C158 3 178 2 188 9C200 3 220 3 230 10C242 2 262 2 272 9C284 3 304 3 314 10C326 3 348 2 358 9C372 5 386 7 392 13C398 17 400 21 400 26C400 31 395 33 388 33C376 33 366 35 356 34C350 34 348 36 348 41C348 48 338 48 338 41C338 36 334 34 326 34C308 34 294 32 280 34C266 35 262 38 262 45C262 54 250 54 250 45C250 39 246 35 238 35C222 34 206 37 192 34C176 32 162 35 150 34C138 34 132 36 132 41C132 49 122 49 122 41C122 36 118 34 110 34C94 33 80 36 64 34C54 34 49 36 49 39C49 44 40 44 40 39C40 36 36 34 28 33C14 32 0 32 0 26Z";

/**
 * La neige posée sur le haut de la carte. Le parent doit être `relative` et ne
 * pas couper ce qui dépasse (`overflow: visible`). `segments` répète le motif
 * sur une carte large, pour que les coulures ne s'étirent pas.
 */
export function SnowCap({
  segments = 1,
  size = "md",
  className,
}: {
  segments?: number;
  size?: "sm" | "md";
  className?: string;
}) {
  const h = size === "sm" ? 26 : 40;
  return (
    <div
      aria-hidden="true"
      className={cn("pointer-events-none absolute z-[2] flex", className)}
      style={{
        left: -6,
        right: -6,
        top: size === "sm" ? -10 : -16,
        height: h,
        filter: "drop-shadow(0 3px 3px rgba(80, 10, 20, 0.18))",
      }}
    >
      {Array.from({ length: Math.max(1, segments) }, (_, i) => (
        <svg
          key={i}
          viewBox="0 0 400 52"
          preserveAspectRatio="none"
          className="h-full min-w-0 flex-1"
          style={i % 2 === 1 ? { transform: "scaleX(-1)" } : undefined}
        >
          <path fill="#ffffff" d={CAP_PATH} />
        </svg>
      ))}
    </div>
  );
}

/** Deux boules de neige posées dans le coin bas-droit de la carte. */
export function Snowballs({ className }: { className?: string }) {
  const ball =
    "block rounded-full bg-[radial-gradient(circle_at_34%_30%,#ffffff_0%,#f3f6fa_55%,#d5dde8_100%)] shadow-[0_4px_10px_-3px_rgba(60,10,20,0.35)]";
  return (
    <div
      aria-hidden="true"
      className={cn("pointer-events-none absolute z-[2] flex items-end", className)}
      style={{ right: 18, bottom: -12 }}
    >
      <span className={cn(ball, "size-[30px]")} />
      <span className={cn(ball, "-ml-2 size-[18px]")} />
    </div>
  );
}

/** Rayures sucre d'orge de la barre de progression. */
export const CANDY_STRIPES =
  "repeating-linear-gradient(135deg,#ffffff 0 8px,#ffc9d1 8px 16px)";

/** Le rouge de Noël : la carte du défi et son bandeau. */
export const NOEL_RED_GRADIENT =
  "linear-gradient(160deg,#d01a33 0%,#a50f23 58%,#6e0a17 100%)";
