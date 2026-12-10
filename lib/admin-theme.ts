/**
 * Thème de l'app interne : « noir » ou « blanc », au choix de chacun.
 *
 * Le choix vit dans le navigateur (localStorage), pas dans le compte : c'est
 * une préférence d'écran, pas une donnée de l'équipe. Sans choix enregistré,
 * on suit le réglage clair/sombre du système.
 *
 * Il ne s'applique qu'aux écrans d'un projet (`/admin/<projet>/…`). Le portail
 * créateur, la connexion et l'observation (`/admin/voir`) n'ont pas été
 * redessinés et gardent leur apparence.
 */

export type AdminTheme = "noir" | "blanc";

export const ADMIN_THEME_STORAGE_KEY = "jv-theme";

/** Classe posée sur <html> : elle active `app/admin-theme.css`. */
export const ADMIN_THEME_CLASS = "jv-admin";

/** Classe du thème sombre — celle que lisent les variantes `dark:` de Tailwind. */
export const ADMIN_DARK_CLASS = "dark";

/**
 * Chemins qui portent le thème. Écrit comme une chaîne pour être recopié tel
 * quel dans le script d'avant-rendu (qui ne peut rien importer).
 */
const ADMIN_PATH_SOURCE = "^/admin/(?!voir(?:/|$))[^/]+(?:/|$)";

export function isAdminThemedPath(pathname: string): boolean {
  return new RegExp(ADMIN_PATH_SOURCE).test(pathname);
}

export function parseAdminTheme(value: string | null | undefined): AdminTheme | null {
  return value === "noir" || value === "blanc" ? value : null;
}

/**
 * Script exécuté AVANT le premier affichage (inline dans le layout racine) :
 * sans lui, un écran en noir s'afficherait une fraction de seconde en blanc à
 * chaque chargement. Il ne fait que poser deux classes ; tout le reste est
 * dans le CSS.
 */
export const ADMIN_THEME_SCRIPT = `(function(){try{if(!new RegExp(${JSON.stringify(
  ADMIN_PATH_SOURCE,
)}).test(location.pathname))return;var t=localStorage.getItem(${JSON.stringify(
  ADMIN_THEME_STORAGE_KEY,
)});if(t!=="noir"&&t!=="blanc")t=matchMedia("(prefers-color-scheme: dark)").matches?"noir":"blanc";var c=document.documentElement.classList;c.add(${JSON.stringify(
  ADMIN_THEME_CLASS,
)});if(t==="noir")c.add(${JSON.stringify(ADMIN_DARK_CLASS)});}catch(e){}})();`;

const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

export function subscribeAdminTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Le thème choisi, ou celui du système à défaut. */
export function readAdminTheme(): AdminTheme {
  let stored: AdminTheme | null = null;
  try {
    stored = parseAdminTheme(window.localStorage.getItem(ADMIN_THEME_STORAGE_KEY));
  } catch {
    // localStorage indisponible (navigation privée) : on suit le système.
  }
  if (stored) return stored;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "noir" : "blanc";
}

/** Le thème réellement affiché, lu sur <html>. */
export function currentAdminTheme(): AdminTheme {
  return document.documentElement.classList.contains(ADMIN_DARK_CLASS) ? "noir" : "blanc";
}

export function applyAdminTheme(theme: AdminTheme) {
  const c = document.documentElement.classList;
  c.add(ADMIN_THEME_CLASS);
  c.toggle(ADMIN_DARK_CLASS, theme === "noir");
  notify();
}

export function removeAdminTheme() {
  const c = document.documentElement.classList;
  c.remove(ADMIN_THEME_CLASS, ADMIN_DARK_CLASS);
  notify();
}

export function setAdminTheme(theme: AdminTheme) {
  try {
    window.localStorage.setItem(ADMIN_THEME_STORAGE_KEY, theme);
  } catch {
    // Best-effort : le thème reste appliqué pour la session.
  }
  applyAdminTheme(theme);
}
