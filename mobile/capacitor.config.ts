import type { CapacitorConfig } from "@capacitor/cli";

// L'app est une coque : elle charge le site de production, côté créateur.
// Aucune copie du site n'est embarquée ; `www/` ne contient que la page de
// secours affichée quand le site ne charge pas.
const SITE_HOST = "jarvia-creator-studio.com";

const config: CapacitorConfig = {
  appId: "com.jarviacreatorstudio.app",
  appName: "Jarvia",
  webDir: "www",
  // Fond de la WebView. Sur iOS, c'est aussi la couleur des bandes au-dessus
  // et au-dessous du site (zones de la barre d'état et de la barre d'accueil,
  // voir ios.contentInset) : blanc, comme l'espace créateur et le
  // theme-color du site. L'orange #FF5200 y faisait deux bandes orange.
  backgroundColor: "#FFFFFF",
  server: {
    url: `https://${SITE_HOST}/app`,
    // Indispensable, pas un confort : sur iOS, Capacitor ne garde dans l'app
    // que les pages dont le CHEMIN commence par celui de `url` (/app). Sans
    // cette ligne, la redirection vers /login (ou un lien vers /p/…) partirait
    // dans Safari. Tous les autres domaines (TikTok, Instagram…) restent
    // ouverts hors de l'app : leur app si elle est installée, sinon le
    // navigateur.
    allowNavigation: [SITE_HOST],
    // Page locale affichée si le site ne répond pas (pas de réseau, panne).
    errorPath: "index.html",
  },
  ios: {
    // Le site ne déclare pas `viewport-fit=cover` : sans marge, son haut
    // passerait sous l'heure et l'encoche.
    contentInset: "always",
  },
};

export default config;
