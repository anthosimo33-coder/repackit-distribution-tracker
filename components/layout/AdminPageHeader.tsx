"use client";

import { AdminSearch } from "./AdminSearch";
import { cn } from "@/lib/utils";

/**
 * En-tête de page de l'app interne — `.top` de la maquette : titre de 36 px,
 * une ligne de contexte, et à droite la recherche puis les actions de la page
 * (contrôle segmenté, boutons ronds, pilule d'action).
 *
 * Toutes les pages de `/admin/<projet>/…` l'utilisent, pour que les titres
 * tombent au même endroit d'un écran à l'autre.
 */
export function AdminPageHeader({
  title,
  subtitle,
  actions,
  search = true,
  className,
}: {
  title: React.ReactNode;
  /** Une ligne grise sous le titre (contexte, compte, période). */
  subtitle?: React.ReactNode;
  /** Contrôles alignés à droite, après la recherche. */
  actions?: React.ReactNode;
  /** `false` pour une page où la recherche n'a pas sa place (fenêtre plein écran). */
  search?: boolean;
  className?: string;
}) {
  return (
    <header className={cn("top", className)}>
      <div className="min-w-0">
        <h1>{title}</h1>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {search || actions ? (
        <div className="tr">
          {search ? <AdminSearch /> : null}
          {actions}
        </div>
      ) : null}
    </header>
  );
}
