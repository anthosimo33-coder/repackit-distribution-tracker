"use client";

import { useEffect, useRef } from "react";
import { createGemRenderer, type GemLook } from "./gem-renderer";

/**
 * La pierre du hero — un vrai diamant, réfracté en temps réel. Le rendu est
 * dans `gem-renderer.ts` (partagé avec le logo de la barre) ; ici, la boucle
 * propre au hero.
 *
 * Coût maîtrisé :
 *   - densité de pixels plafonnée à 1,5, et rabaissée d'elle-même si la
 *     machine peine vraiment (sous ~22 images/s ; un plafond à 30 i/s n'est
 *     pas de la lenteur) ;
 *   - mise en place quand le navigateur souffle (`requestIdleCallback`) : la
 *     pierre n'entre jamais dans le temps de chargement de la page.
 *
 * Respecte l'environnement :
 *   - `prefers-reduced-motion` → rien n'est monté, le canvas reste vide ;
 *   - hors hero (scroll > 1,15 écran) ou onglet caché → la boucle s'arrête ;
 *   - pas de WebGL2, shader refusé ou contexte perdu → on ne rend rien, les
 *     rayons SVG suffisent au décor.
 * Purement décoratif : `aria-hidden`, jamais dans l'ordre de tabulation.
 */

const LOOK: GemLook = {
  // Le titre passe devant : la pierre reste en retrait.
  gain: 0.4,
  // Elle voile un peu les rayons derrière elle.
  body: 0.12,
  edge: 0.09,
  bounces: 6,
  camZ: 5.4,
};
const MAX_DPR = 1.5;

export function HeroDiamond({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let stop = () => {};
    let cancelled = false;

    const start = () => {
      if (cancelled) return;
      const gem = createGemRenderer(canvas, LOOK);
      if (!gem) return;

      // Densité de pixels : plafonnée, puis rabaissée si la machine peine.
      let scale = 1;
      const resize = () => {
        const r = canvas.getBoundingClientRect();
        const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1) * scale;
        canvas.width = Math.max(1, Math.round(r.width * dpr));
        canvas.height = Math.max(1, Math.round(r.height * dpr));
        gem.resize();
      };
      resize();
      window.addEventListener("resize", resize);

      // La souris incline l'objet, comme sur la landing (amorti, jamais brutal).
      let px = window.innerWidth / 2;
      let py = window.innerHeight / 2;
      const onMove = (e: PointerEvent) => {
        px = e.clientX;
        py = e.clientY;
      };
      window.addEventListener("pointermove", onMove, { passive: true });

      let rx = 0.12;
      let ry = 0;
      let rz = 0;
      let last = performance.now();
      let shown = false;
      let raf = 0;
      let drawn = 0;
      let measured = 0;
      let slow = 0;
      const frame = () => {
        raf = requestAnimationFrame(frame);
        // Hors hero ou onglet caché : on ne dessine pas (batterie).
        if (document.hidden || window.scrollY > window.innerHeight * 1.15) {
          last = performance.now();
          return;
        }
        const now = performance.now();
        const elapsed = now - last;
        // 60 images/s au plus, même sur un écran 120 Hz.
        if (elapsed < 15) return;
        last = now;
        drawn++;
        // On baisse la définition seulement si la MACHINE peine :
        //   - rien n'est mesuré pendant le chargement (90 premières images) :
        //     l'hydratation et le mur de vidéos occupent alors la page ;
        //   - 30 images/s n'est pas de la lenteur : c'est le plafond du mode
        //     économie d'énergie (iPhone, MacBook sur batterie) ou d'une
        //     fenêtre en arrière-plan. Lent = plus de 45 ms par image (sous
        //     ~22 i/s) ;
        //   - au-delà de 250 ms, c'est une pause (onglet en veille, page
        //     occupée), pas le coût de la pierre : l'image ne compte pas.
        // Vu en production le 16/12/2026 : l'ancien seuil (28 ms) prenait un
        // plafond à 30 i/s pour de la lenteur et divisait la définition par 2.
        // Sur 40 images mesurées, plus de 24 lentes : on baisse la définition.
        const pause = elapsed >= 250;
        if (!pause && drawn > 90 && scale > 0.5) {
          measured++;
          if (elapsed > 45) slow++;
          if (measured === 40) {
            if (slow > 24) {
              scale = Math.max(0.5, scale * 0.75);
              resize();
            }
            measured = 0;
            slow = 0;
          }
        }
        const dt = Math.min(0.05, elapsed / 1000);
        ry += dt * ((Math.PI * 2) / 40); // un tour en 40 s
        const tx = 0.12 + (py / window.innerHeight - 0.45) * 0.16;
        const tz = (px / window.innerWidth - 0.5) * -0.1;
        rx += (tx - rx) * 0.04;
        rz += (tz - rz) * 0.04;
        gem.draw(rx, ry, rz);
        if (!shown) {
          shown = true;
          canvas.style.opacity = "1";
        }
      };
      raf = requestAnimationFrame(frame);

      const onLost = () => cancelAnimationFrame(raf);
      canvas.addEventListener("webglcontextlost", onLost);

      stop = () => {
        cancelAnimationFrame(raf);
        window.removeEventListener("resize", resize);
        window.removeEventListener("pointermove", onMove);
        canvas.removeEventListener("webglcontextlost", onLost);
        gem.dispose();
      };
    };

    // Quand le navigateur souffle : la pierre ne retarde jamais la page.
    // (Safari n'a pas `requestIdleCallback` : un court délai le remplace.)
    const hasIdle = "requestIdleCallback" in window;
    const handle = hasIdle
      ? window.requestIdleCallback(start, { timeout: 1200 })
      : window.setTimeout(start, 200);
    return () => {
      cancelled = true;
      if (hasIdle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
      stop();
    };
  }, []);

  return (
    <canvas
      ref={ref}
      aria-hidden
      className={className}
      style={{ opacity: 0, transition: "opacity 1.6s ease" }}
    />
  );
}
