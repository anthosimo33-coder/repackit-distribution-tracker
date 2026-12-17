"use client";

import { usePathname } from "next/navigation";
import { Authenticated, AuthLoading, Unauthenticated } from "convex/react";
import { Loader2Icon } from "lucide-react";
import { NativeAppGate } from "@/components/layout/NativeAppGate";

/**
 * Remédiation sécurité — shell applicatif gaté par l'état d'auth (risque B4
 * du diagnostic) :
 *  - /login et /join/<token> sont rendus nus (pages accessibles sans session ;
 *    le proxy les exclut du gating). /join est le flow d'onboarding créateur.
 *  - Le reste de l'app n'est monté QUE sous <Authenticated> : tout le
 *    data-fetching étant client-side (useQuery), cela garantit qu'aucune
 *    query n'est lancée sans token (les fonctions authed* rejetteraient)
 *    et évite le flash de contenu pendant l'hydratation du token.
 *  - <Unauthenticated> n'affiche qu'un loader : le proxy fait la redirection
 *    serveur vers /login, cet état n'est que transitoire (ex: signOut).
 *
 * P3 Multi-tenant — l'AppShell ne monte plus ni ProjectProvider ni
 * SidebarLayout : c'est le rôle du layout `/admin/[projectSlug]` (le projet
 * actif dérive du segment d'URL). Les routes hors `/admin` rendues ici sous
 * <Authenticated> — `/` (resolver du projet par défaut) et `/p/[carouselId]`
 * (deeplink legacy) — n'ont pas de sidebar (transitoires/redirections).
 *
 * App iPhone / Android : <NativeAppGate> enveloppe toutes les pages connectées.
 * Dans l'app, qui n'a pas de rôle créateur y est renvoyé vers le site ; dans un
 * navigateur, il rend ses enfants tels quels.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  // Pages publiques rendues nues (sans gating d'auth) : /login générique,
  // /[slug]/login brandé par projet, /join/<token> (onboarding créateur),
  // /reset-password/<token> (reset mot de passe admin, Voie B) et /s/<token>
  // (lien public d'un dashboard).
  if (
    // Accueil : app/page.tsx décide côté serveur (page publique ou routage
    // par rôle) et gate lui-même la branche connectée.
    pathname === "/" ||
    pathname === "/login" ||
    pathname.endsWith("/login") ||
    pathname.startsWith("/join") ||
    pathname.startsWith("/reset-password") ||
    // Fin d'une suppression de compte : la session vient de disparaître.
    pathname === "/compte-supprime" ||
    // Lien public d'un dashboard : aucune session, par construction.
    pathname.startsWith("/s/")
  ) {
    return <>{children}</>;
  }

  return (
    <>
      <AuthLoading>
        <FullPageLoader />
      </AuthLoading>
      <Unauthenticated>
        <FullPageLoader />
      </Unauthenticated>
      <Authenticated>
        <NativeAppGate loading={<FullPageLoader />}>{children}</NativeAppGate>
      </Authenticated>
    </>
  );
}

function FullPageLoader() {
  return (
    <div className="flex h-screen items-center justify-center">
      <Loader2Icon className="size-6 animate-spin text-slate-400" />
    </div>
  );
}
