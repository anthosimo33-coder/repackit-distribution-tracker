import { isTeamRole } from "../convex/roles";
import { portalPathForRole } from "./portal-path";
import { projectPath } from "./project-path";

/**
 * L'APP iPhone / Android (Capacitor, dossier `mobile/`) — ce que le site doit
 * savoir d'elle.
 *
 * L'app n'embarque pas le site : elle ouvre https://jarvia-creator-studio.com
 * dans une WebView et y injecte, avant tout script de la page, l'objet
 * `window.Capacitor` (le « pont » natif). C'est la seule marque fiable qu'une
 * page tourne dans l'app : pas de user-agent à deviner, et aucune dépendance à
 * `@capacitor/core` côté site — le pont expose déjà ses plugins sous
 * `window.Capacitor.Plugins`.
 *
 * L'app est réservée aux créateurs : l'équipe, les clippeurs et les talents y
 * voient un écran qui les renvoie vers le site (components/layout/NativeAppGate).
 */

type CapacitorBridge = {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    AppLauncher?: { openUrl?: (options: { url: string }) => Promise<unknown> };
  };
};

export type NativePlatform = "ios" | "android";

function bridge(): CapacitorBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as unknown as { Capacitor?: CapacitorBridge }).Capacitor;
}

/** Vrai seulement dans l'app native (jamais au rendu serveur, jamais dans un navigateur). */
export function isNativeApp(): boolean {
  try {
    return bridge()?.isNativePlatform?.() === true;
  } catch {
    return false;
  }
}

/** La plateforme de l'app, ou `null` hors de l'app. */
export function nativePlatform(): NativePlatform | null {
  if (!isNativeApp()) return null;
  const platform = bridge()?.getPlatform?.();
  return platform === "ios" || platform === "android" ? platform : null;
}

/**
 * Ouvre une adresse dans Safari (iOS) ou le navigateur (Android), HORS de l'app.
 *
 * Par le plugin officiel `@capacitor/app-launcher` : un lien ou `window.open`
 * vers le site resterait DANS l'app sur Android (même domaine). Repli
 * `window.open` si le plugin manque (app plus ancienne) : sur iOS, Capacitor
 * envoie toute nouvelle fenêtre vers Safari.
 */
export async function openInSystemBrowser(url: string): Promise<void> {
  const openUrl = bridge()?.Plugins?.AppLauncher?.openUrl;
  if (openUrl) {
    try {
      await openUrl({ url });
      return;
    } catch {
      // Plugin présent mais en échec : on tente le repli.
    }
  }
  window.open(url, "_blank");
}

/** Ce qu'il faut savoir d'une personne pour l'envoyer dans SON espace du site. */
export type PortalForSite = { role: string; slug: string | null };

/** La page fait-elle partie de l'espace de cette personne ? */
export function isInOwnSpace(pathname: string, portal: PortalForSite): boolean {
  if (isTeamRole(portal.role)) {
    return pathname === "/admin" || pathname.startsWith("/admin/");
  }
  const portalPath = portalPathForRole(portal.role);
  if (!portalPath) return false;
  return pathname === portalPath || pathname.startsWith(`${portalPath}/`);
}

/**
 * L'adresse à ouvrir dans le navigateur depuis l'écran de renvoi : la page
 * courante si elle est dans l'espace de la personne (un admin arrivé sur un
 * lien de son dashboard le retrouve tel quel), sinon l'accueil de son espace.
 * L'app s'ouvre sur `/app` : c'est là qu'un admin déjà connecté tombe d'abord.
 */
export function siteUrlForPortal(
  location: { origin: string; pathname: string; search: string },
  portal: PortalForSite,
): string {
  if (isInOwnSpace(location.pathname, portal)) {
    return `${location.origin}${location.pathname}${location.search}`;
  }
  if (isTeamRole(portal.role) && portal.slug) {
    return `${location.origin}${projectPath(portal.slug, "/dashboard")}`;
  }
  const portalPath = portalPathForRole(portal.role);
  // `/` route chaque rôle vers son espace (RoleRedirect).
  return `${location.origin}${portalPath ?? "/"}`;
}

/** Faut-il montrer l'écran de renvoi à cette personne, dans l'app ? */
export function mustLeaveApp(portal: { role: string; roles: readonly string[] }): boolean {
  // Sans aucun rôle, la personne n'a d'espace nulle part : le site lui montre
  // le même écran d'attente que l'app, inutile de l'envoyer dans Safari.
  if (portal.role === "none") return false;
  return !portal.roles.includes("creator");
}
