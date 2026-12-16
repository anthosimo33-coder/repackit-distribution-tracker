"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { createGemRenderer, type GemLook } from "./gem-renderer";

/**
 * Le logo de la barre du haut : la même pierre que le hero, en petit.
 *
 * D'abord une image fixe (`public/brand/jarvia-gem.webp`, 2 ko — l'ancien
 * PNG en pesait 206) : la pierre dessinée par ce même shader, de face
 * (rx 0,12, ry 0), rendue 4 fois plus grande puis réduite pour lisser les
 * facettes, enregistrée en WebP 112 px. Elle s'affiche sans JavaScript ni
 * WebGL.
 *
 * Puis, avec `live`, la pierre prend vie par-dessus quand le navigateur
 * souffle : elle tourne doucement (un tour en 40 s), partie de la même pose
 * que l'image, donc sans saut. Elle s'arrête hors du hero et onglet caché
 * (la dernière image reste affichée) ; 30 images/s suffisent à cette taille.
 * `prefers-reduced-motion`, pas de WebGL2 ou contexte perdu → l'image fixe.
 */

const LOOK: GemLook = {
  // Le logo n'est pas en retrait comme la pierre du hero : il brille.
  gain: 0.75,
  body: 1,
  // Trait plus marqué qu'au hero : la silhouette doit tenir à 28 px.
  edge: 0.3,
  bounces: 6,
  // Plus loin qu'au hero : la pierre garde de l'air dans son carré (~60 %).
  camZ: 7.2,
  opaque: true,
};
/** Rendu au double de la densité de l'écran : les facettes restent lisses. */
const SUPERSAMPLE = 2;

export function GemMark({
  className,
  size = 28,
  live = false,
}: {
  className?: string;
  size?: number;
  live?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!live || !canvas) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let stop = () => {};
    let cancelled = false;

    const start = () => {
      if (cancelled) return;
      const gem = createGemRenderer(canvas, LOOK);
      if (!gem) return;
      const px = Math.round(size * Math.min(3, window.devicePixelRatio || 1) * SUPERSAMPLE);
      canvas.width = px;
      canvas.height = px;
      gem.resize();

      let ry = 0;
      let last = performance.now();
      let shown = false;
      let raf = 0;
      const frame = () => {
        raf = requestAnimationFrame(frame);
        if (document.hidden || window.scrollY > window.innerHeight * 1.15) {
          last = performance.now();
          return;
        }
        const now = performance.now();
        const elapsed = now - last;
        if (elapsed < 30) return;
        last = now;
        ry += Math.min(0.1, elapsed / 1000) * ((Math.PI * 2) / 40);
        gem.draw(0.12, ry, 0);
        if (!shown) {
          shown = true;
          canvas.style.opacity = "1";
        }
      };
      raf = requestAnimationFrame(frame);

      const onLost = () => {
        cancelAnimationFrame(raf);
        canvas.style.opacity = "0";
      };
      canvas.addEventListener("webglcontextlost", onLost);

      stop = () => {
        cancelAnimationFrame(raf);
        canvas.removeEventListener("webglcontextlost", onLost);
        gem.dispose();
      };
    };

    // Après la pierre du hero : le logo n'est jamais prioritaire.
    const hasIdle = "requestIdleCallback" in window;
    const handle = hasIdle
      ? window.requestIdleCallback(start, { timeout: 2000 })
      : window.setTimeout(start, 400);
    return () => {
      cancelled = true;
      if (hasIdle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
      stop();
    };
  }, [live, size]);

  return (
    <span
      aria-hidden
      className={cn("relative inline-block shrink-0 overflow-hidden rounded-md bg-black", className)}
      style={{ width: size, height: size }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- 2 ko, déjà à la bonne taille */}
      <img src="/brand/jarvia-gem.webp" alt="" className="absolute inset-0 size-full" />
      {live && (
        <canvas
          ref={ref}
          className="absolute inset-0 size-full"
          style={{ opacity: 0, transition: "opacity .6s ease" }}
        />
      )}
    </span>
  );
}
