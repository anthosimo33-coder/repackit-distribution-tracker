/**
 * Petites pièces de la refonte du Dashboard (maquette « Main » / « Dash-blanc »,
 * décembre 2026) : les icônes de la maquette (mêmes tracés, trait de 1,8 posé
 * par `.jv svg.i`) et les avatars ronds à initiales.
 *
 * Utilisées par la vue Action (ActionDashboard) et la vue Tracker.
 */
"use client";

import { createContext, useContext } from "react";
import { cn } from "@/lib/utils";
import { VisageAv } from "@/components/creators/VisageAv";

/** Tracés de la maquette (viewBox 24). */
export const IC = {
  flame:
    "M12 22a7 7 0 0 0 7-7c0-4-3-6-4-9-1.5 2-2 3.5-2 5-1.5-1-2.5-2.5-2.5-4.5C8 8.5 5 11 5 15a7 7 0 0 0 7 7z",
  wallet: "M3 7a2 2 0 0 1 2-2h12v4M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2zM16 14.5h.01",
  dots: "M6 12h.01M12 12h.01M18 12h.01",
  dotsV: "M12 6h.01M12 12h.01M12 18h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16v-4M12 8h.01",
  alert:
    "M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
  arrowRight: "M5 12h14M13 6l6 6-6 6",
  arrowUpRight: "M7 17L17 7M8 7h9v9",
  sort: "M8 9l4-4 4 4M8 15l4 4 4-4",
  sortDown: "M12 5v14M6 13l6 6 6-6",
  sortUp: "M12 19V5M6 11l6-6 6 6",
  check: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 12.5l2.4 2.4 4.6-5",
  users:
    "M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM20 20v-1.5a3.5 3.5 0 0 0-2.5-3.35M15.5 4.15a3.5 3.5 0 0 1 0 6.7",
  chevronUp: "M18 15l-6-6-6 6",
  link: "M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1",
  calendar: "M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM4 10h16M8 3v4M16 3v4",
  bot: "M12 8V4H8M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM2 14h2M20 14h2M15 13v2M9 13v2",
  coins: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM14.8 9a2.5 2.5 0 0 0-2.3-1.5h-1a2.25 2.25 0 0 0 0 4.5h1a2.25 2.25 0 0 1 0 4.5h-1A2.5 2.5 0 0 1 9.2 15M12 6v1.5M12 16.5V18",
  share: "M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M16 6l-4-4-4 4M12 2v13",
} as const;

/** Icône de la maquette : `<svg class="i">` + un tracé. */
export function Ic({
  d,
  className,
}: {
  d: string;
  /** `s` (16 px), `l` (20 px), `k` (points épais) — classes de la maquette. */
  className?: string;
}) {
  return (
    <svg className={cn("i", className)} viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** « Marie Da Silva » → « MD », « @lea.demo » → « L ». */
export function initials(name: string): string {
  const mots = name
    .replace(/^@/, "")
    .split(/[\s._-]+/)
    .filter((m) => m.length > 0);
  if (mots.length === 0) return "?";
  return mots
    .slice(0, 2)
    .map((m) => m[0]!.toUpperCase())
    .join("");
}

/**
 * Teintes attribuées par l'écran : la maquette les distribue dans l'ordre du
 * tableau (le premier créateur a la première teinte…) et une même personne
 * garde la sienne d'un bloc à l'autre. Sans attribution, repli sur un hachage
 * du nom — stable, mais sans garantie que deux voisins diffèrent.
 */
export const AvatarTints = createContext<ReadonlyMap<string, number> | null>(null);

/** Attribue les huit teintes de la maquette dans l'ordre donné (doublons ignorés). */
export function tintsInOrder(names: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const n of names) if (!m.has(n)) m.set(n, m.size % 8);
  return m;
}

/** Classe de teinte (app/refonte/dashboard.css) — repli : hachage du nom. */
export function avatarTint(name: string, tints?: ReadonlyMap<string, number> | null): string {
  const attribuee = tints?.get(name);
  if (attribuee !== undefined) return `jv-dashboard-av${attribuee}`;
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return `jv-dashboard-av${(h >>> 0) % 8}`;
}

/** Avatar rond à initiales (`.av`). */
export function Avatar({ name, className }: { name: string; className?: string }) {
  const tints = useContext(AvatarTints);
  return (
    <VisageAv nom={name} className={cn("av", avatarTint(name, tints), className)}>
      {initials(name)}
    </VisageAv>
  );
}
