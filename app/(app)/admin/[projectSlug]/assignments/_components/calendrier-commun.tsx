"use client";

/**
 * Pièces COMMUNES aux deux vues du calendrier de publication (Mois et Semaine) :
 * le type d'une ligne, le post planifié, les pictogrammes de la maquette et le
 * TITRE d'un post. Le titre doit rester identique d'une vue à l'autre : il
 * porte le statut STRICT et identifie une case (lecteurs d'écran, specs).
 */
import { useTranslations } from "next-intl";
import { formatPostWindow } from "@/convex/postWindow";
import type { Id } from "@/convex/_generated/dataModel";
import {
  CALENDAR_STATUS_META,
  type CalendarStatusVisual,
} from "@/components/calendar/calendar-status-meta";
import type { TeinteCalendrier } from "@/lib/calendrier-teinte";
import { useLabel } from "@/lib/use-label";
import { cn } from "@/lib/utils";

/** Ligne d'assignment minimale attendue par le calendrier (sous-ensemble du
 *  retour de la liste de pilotage — passer la row complète est compatible). */
export type CalendarAssignmentRow = {
  _id: Id<"assignments">;
  creatorId: string;
  creatorName: string;
  /** Fuseau du créateur — `null`/absent = inconnu ⇒ repli sur Paris. */
  creatorTimezone?: string | null;
  formatName: string | null;
  scriptCampaignName?: string | null;
  postDate?: number;
  /** Créneau horaire — heure de début sur la case, créneau complet au survol. */
  postWindow?: { startMin: number; endMin: number };
  postedAt: number | null;
  /** Statut de PRODUCTION — une mission abandonnée ne figure plus au calendrier. */
  status: string;
  /** Compte GÉRÉ par l'équipe (dénormalisé) → marqueur « qui publie ». */
  managedByAdmin?: boolean;
  /** Cibles (1 vidéo → N posts) : plateforme + compte (handle + pays) + URL publiée. */
  targets: {
    platform: string;
    accountHandle: string | null;
    country?: string | null;
    publishedUrl?: string | null;
  }[];
};

/** Un post planifié : la ligne, son statut strict, sa teinte, son écart de jour. */
export type Planifie = {
  row: CalendarAssignmentRow;
  status: CalendarStatusVisual;
  teinte: TeinteCalendrier;
  decalage: number | null;
};

export function rowLabel(r: CalendarAssignmentRow): string {
  return r.scriptCampaignName ?? r.formatName ?? "—";
}

/** Handle affiché préfixé « @ » (les handles sont stockés sans). */
export function atHandle(h: string | null): string | null {
  if (!h) return null;
  return h.startsWith("@") ? h : `@${h}`;
}

/** Première lettre en capitale (« décembre 2026 » → « Décembre 2026 »). */
export function majuscule(s: string): string {
  return s.charAt(0).toLocaleUpperCase() + s.slice(1);
}

/** Initiale du rond, quand le créateur n'a pas de photo. */
export function initiale(nom: string): string {
  const c = nom.trim().charAt(0);
  return c ? c.toUpperCase() : "?";
}

// ── Pictogrammes de la maquette (traits 24 × 24, style `.jv svg.i`) ─────────
export function Ic({ d, className }: { d: string; className?: string }) {
  return (
    <svg className={cn("i", className)} viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
export const P_CALENDRIER =
  "M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM4 10h16M8 3v4M16 3v4";
export const P_PRECEDENT = "M15 6l-6 6 6 6";
export const P_SUIVANT = "M9 6l6 6-6 6";
/** Qui publie : le créateur (silhouette) ou l'équipe (immeuble). */
export const P_CREATEUR = "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20a7 7 0 0 1 14 0";
export const P_EQUIPE =
  "M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 9h4a1 1 0 0 1 1 1v11M8 8h3M8 12h3M8 16h3M3 21h18";
/** Icône de statut, par teinte. */
export const P_TEINTE: Record<TeinteCalendrier, string> = {
  ok: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 12.5l2.4 2.4 4.6-5",
  due: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  ko: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 8v5M12 16h.01",
  plan: `${P_CALENDRIER}M12 13v3l2 1`,
};
export const P_BAS = "M12 5v14M6 13l6 6 6-6";
export const P_CROIX = "M6 6l12 12M18 6L6 18";
export const P_CALENDRIER_VIDE = `${P_CALENDRIER}M10 14l4 4M14 14l-4 4`;

/**
 * Le TITRE d'un post — le même dans la grille du mois, la semaine et le panneau
 * du jour : prénom · mission · statut strict [· créneau] · qui publie.
 */
export function useTitrePost(): (p: Planifie) => string {
  const tr = useTranslations("admin.assignments.CalendarPost");
  const tLabel = useLabel();
  return ({ row, status }) => {
    const creneau = formatPostWindow(row.postWindow);
    const managed = row.managedByAdmin === true;
    return `${row.creatorName} · ${rowLabel(row)} · ${tLabel(CALENDAR_STATUS_META[status].labelKey)}${
      creneau !== null ? ` ${tr("creneau", { creneau })}` : ""
    } · ${managed ? tr("compteGereTuPublies") : tr("compteCreatriceEllePublie")}`;
  };
}
