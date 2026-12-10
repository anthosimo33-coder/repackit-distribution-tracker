import type { Metadata, Viewport } from "next";
import { Inter, Geist_Mono } from "next/font/google";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { ConvexAuthNextjsServerProvider } from "@convex-dev/auth/nextjs/server";
import "../globals.css";
import "../celebrations.css";
import { ConvexClientProvider } from "../ConvexClientProvider";
import { AppShell } from "@/components/layout/AppShell";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { withoutAdmin } from "@/i18n/messages";
import { switzerApp } from "@/components/brand/fonts";
import { ADMIN_THEME_SCRIPT } from "@/lib/admin-theme";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("layout.metadata");
  return {
    title: t("title"),
    description: t("description"),
    robots: "noindex, nofollow",
    // Installée sur l'écran d'accueil d'un iPhone, l'app s'ouvre plein écran
    // (iOS ne lit pas `display: standalone` du manifeste, seulement ceci).
    appleWebApp: {
      capable: true,
      title: "Jarvia", // i18n-exempt: nom de marque de l'app installée, identique dans toutes les langues
      statusBarStyle: "default",
    },
  };
}

/** Couleur de la barre du navigateur / de l'app installée : le fond des headers. */
export const viewport: Viewport = {
  themeColor: "#ffffff",
};

/**
 * Layout racine de L'APPLICATION. Ce n'est plus le seul : `app/` n'a plus de
 * `layout.tsx`, et l'accueil public a le sien
 * (`app/(public)/accueil/[locale]/layout.tsx`).
 *
 * POURQUOI DEUX LAYOUTS RACINES. Celui-ci lit les cookies — pour la session
 * (`ConvexAuthNextjsServerProvider`) et pour la langue (`getLocale()`, qui
 * interroge Convex avec le jeton). Ces lectures rendent DYNAMIQUE toute route
 * qu'il enveloppe : c'est juste pour l'app, et c'était faux pour une vitrine
 * publique identique pour tout le monde, qui payait une invocation de fonction
 * par visite (y compris chaque passage de robot). Sortir l'accueil de cet arbre
 * est la seule façon de le prérendre — la doc Next est explicite : « any layout
 * without a layout.js above it is a root layout ».
 *
 * CONSÉQUENCE ASSUMÉE : naviguer entre les deux arbres (`/` → `/login`) est un
 * chargement de page complet, pas une navigation client. C'est déjà une
 * rupture visuelle totale, et ça ne concerne que ce saut-là.
 *
 * Remédiation sécurité — ConvexAuthNextjsServerProvider (cookies de session
 * côté serveur, couplé à proxy.ts) + AppShell qui gate le rendu sur l'état
 * d'auth.
 *
 * P3 Multi-tenant — le SnapshotAgeProvider (scopé par slug), le ProjectProvider,
 * le SidebarLayout et le container sont montés dans le layout
 * `/admin/[projectSlug]`, pas ici. La racine ne porte que les providers globaux
 * (auth, tooltip, toaster). /login, / et /p sont rendus nus (sans sidebar).
 */
export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Langue résolue CÔTÉ SERVEUR (i18n/request.ts) : compte → fiche → cookie →
  // Accept-Language → « fr ». Le premier octet envoyé au navigateur porte déjà
  // la bonne langue — aucune bascule visible après hydratation.
  const locale = await getLocale();
  // L'espace d'équipe n'est PAS envoyé ici : ce layout sert aussi les
  // créatrices. `app/admin/layout.tsx` le remonte pour l'app interne.
  const messages = withoutAdmin(await getMessages());
  return (
    <ConvexAuthNextjsServerProvider>
      <html
        lang={locale}
        className={`${inter.variable} ${geistMono.variable} ${switzerApp.variable} h-full antialiased`}
        // Le script ci-dessous pose les classes du thème de l'app interne
        // avant l'hydratation : React ne doit pas les signaler comme écart.
        suppressHydrationWarning
      >
        <body className="min-h-full bg-slate-50 font-sans text-slate-900">
          {/* Thème noir/blanc de l'app interne, posé AVANT le premier
              affichage — sans quoi un écran noir clignoterait en blanc à
              chaque chargement (cf lib/admin-theme.ts). */}
          <script dangerouslySetInnerHTML={{ __html: ADMIN_THEME_SCRIPT }} />
          {/* Le provider englobe AUSSI le Toaster : les toasts sont du texte
              d'interface au même titre que le reste. */}
          <NextIntlClientProvider locale={locale} messages={messages}>
            <ConvexClientProvider>
              <TooltipProvider delay={300}>
                <AppShell>{children}</AppShell>
              </TooltipProvider>
              <Toaster richColors position="top-right" />
            </ConvexClientProvider>
          </NextIntlClientProvider>
        </body>
      </html>
    </ConvexAuthNextjsServerProvider>
  );
}
