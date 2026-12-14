"use client";

import { Children, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import styles from "./careers.module.css";

/**
 * Les apps du studio. Ordinateur : une grille de trois cartes. Téléphone : un
 * rail qu'on fait glisser (la carte suivante dépasse), avec les points de
 * pagination de la maquette, qui suivent le défilement.
 */
export function CareersAppsRail({ children, label }: { children: React.ReactNode; label: string }) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState(0);
  const count = Children.count(children);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const first = rail.firstElementChild as HTMLElement | null;
        if (!first) return;
        const step = first.offsetWidth + parseFloat(getComputedStyle(rail).columnGap || "0");
        const max = rail.scrollWidth - rail.clientWidth;
        // En butée à droite, la dernière carte est la courante même si elle ne
        // peut pas s'aligner à gauche.
        const index = rail.scrollLeft >= max - 2 ? count - 1 : Math.round(rail.scrollLeft / step);
        setActive(Math.max(0, Math.min(count - 1, index)));
      });
    };
    rail.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      rail.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [count]);

  return (
    <>
      <div ref={railRef} className={styles.apps} role="region" aria-label={label} tabIndex={0}>
        {children}
      </div>
      <div className={styles.pg} aria-hidden="true">
        {Array.from({ length: count }, (_, i) => (
          <i key={i} className={cn(i === active && styles.pgOn)} />
        ))}
      </div>
    </>
  );
}
