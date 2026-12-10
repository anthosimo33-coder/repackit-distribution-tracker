"use client";

/**
 * L'entrée du menu de l'ADMIN refait (maquette noir/blanc, classes `.ni` sous
 * `.jv`). Le portail créateur et « Voir comme » gardent `SidebarItem`.
 */

import { useEffect, useRef } from "react";
import Link from "next/link";
import { ExternalLinkIcon, type LucideIcon } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type AdminSidebarItemProps = {
  icon: LucideIcon;
  label: string;
  href: string;
  isActive: boolean;
  isCollapsed: boolean;
  // badge prêt mais pas câblé en Batch A. Utilisé au Batch E pour afficher
  // un compteur de drafts par page format.
  badge?: number;
  onNavigate?: () => void;
  // Lien externe (sidebarLinks par projet) : rendu via <a target="_blank">
  // plutôt que <Link> Next, jamais marqué actif (route hors app). Affiche une
  // petite icône "ouvre dans un nouvel onglet" à droite en mode expanded.
  external?: boolean;
};

export function AdminSidebarItem({
  icon: Icon,
  label,
  href,
  isActive,
  isCollapsed,
  badge,
  onNavigate,
  external,
}: AdminSidebarItemProps) {
  // `.ni` / `.ni.on` : l'entrée de la maquette — pilule pleine (encre en
  // blanc, blanche en noir) sur la page ouverte (app/admin-jarvia.css).
  const linkClass = cn("ni", isActive && "on");

  // La page ouverte reste visible dans la barre même quand le menu défile
  // (Conversations, Notifications… sont sous la ligne de flottaison).
  const ref = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    const el = ref.current;
    const box = el?.closest(".jv-side-scroll");
    if (!isActive || !el || !box) return;
    const r = el.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    // Seulement si elle est cachée, et alors au milieu : la barre ne bouge pas
    // à chaque clic.
    if (r.top < b.top || r.bottom > b.bottom) {
      box.scrollTop += r.top - b.top - (b.height - r.height) / 2;
    }
  }, [isActive]);

  const inner = (
    <>
      <Icon strokeWidth={1.8} />
      {!isCollapsed && <span className="lb">{label}</span>}
      {!isCollapsed && badge !== undefined && badge > 0 && (
        <span className="ct">{badge}</span>
      )}
      {!isCollapsed && external && <ExternalLinkIcon className="ext" />}
    </>
  );

  const ariaLabel = isCollapsed ? label : undefined;

  const link = external ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={linkClass}
      onClick={onNavigate}
      aria-label={ariaLabel}
    >
      {inner}
    </a>
  ) : (
    <Link
      ref={ref}
      href={href}
      className={linkClass}
      onClick={onNavigate}
      aria-label={ariaLabel}
      aria-current={isActive ? "page" : undefined}
    >
      {inner}
    </Link>
  );

  // Tooltip uniquement en mode collapsed — en mode expanded le label est
  // déjà visible, un tooltip serait redondant et bruyant.
  if (!isCollapsed) return link;

  return (
    <Tooltip>
      <TooltipTrigger render={link} />
      <TooltipContent side="right" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
