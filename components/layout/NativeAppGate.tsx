"use client";

import { useSyncExternalStore } from "react";
import { useQuery } from "convex/react";
import { useTranslations } from "next-intl";
import { api } from "@/convex/_generated/api";
import { SignOutButton } from "@/components/portal/SignOutButton";
import {
  isNativeApp,
  mustLeaveApp,
  nativePlatform,
  openInSystemBrowser,
  siteUrlForPortal,
  type NativePlatform,
  type PortalForSite,
} from "@/lib/native-app";

/**
 * L'APP iPhone / Android EST RÉSERVÉE AUX CRÉATEURS (dossier `mobile/`).
 *
 * Monté par AppShell sous <Authenticated>, autour de TOUTES les pages connectées
 * (au-dessus des gardes de chaque espace) : dans l'app, une personne sans rôle
 * créateur — équipe, clippeur, talent — voit l'écran « Ton espace est sur le
 * site » quelle que soit la page où elle arrive (/app à l'ouverture, puis le
 * dashboard où la connexion la route).
 *
 * Hors de l'app, rien ne change : pas d'écran, pas même de requête.
 */
export function NativeAppGate({
  children,
  loading,
}: {
  children: React.ReactNode;
  loading: React.ReactNode;
}) {
  // Le pont natif n'existe qu'au navigateur : `false` au rendu serveur et à
  // l'hydratation, la vraie valeur juste après (pas d'écart d'hydratation).
  const native = useSyncExternalStore(subscribeNever, isNativeApp, serverSnapshot);
  const portal = useQuery(api.creators.getMyPortal, native ? {} : "skip");

  if (!native) return <>{children}</>;
  if (portal === undefined) return <>{loading}</>;
  if (mustLeaveApp(portal)) return <OpenOnSiteScreen portal={portal} />;
  return <>{children}</>;
}

// Le pont ne change pas pendant la vie de la page : rien à écouter.
function subscribeNever() {
  return () => {};
}
function serverSnapshot() {
  return false;
}
function serverPlatform(): NativePlatform | null {
  return null;
}

/** Maquette 6B « Admin sur site ». */
function OpenOnSiteScreen({ portal }: { portal: PortalForSite }) {
  const t = useTranslations("portal.nativeApp");
  const tSidebar = useTranslations("portal.sidebar");
  const platform = useSyncExternalStore(subscribeNever, nativePlatform, serverPlatform);
  // Safari n'a de sens que sur iPhone ; Android ouvre « le navigateur ».
  const safari = platform !== "android";

  return (
    <main
      data-testid="native-app-open-on-site"
      className="flex min-h-dvh flex-col bg-[#F7F7F8] px-5 pb-5 text-[#111114]"
    >
      <div className="flex flex-1 flex-col items-center justify-center px-3 text-center">
        <div
          aria-hidden
          className="mb-6 flex size-[72px] items-center justify-center rounded-full bg-[#FFF1EA]"
        >
          <svg
            width="34"
            height="34"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#C2410C"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="4" y="5" width="16" height="11" rx="1.5" />
            <path d="M2 19h20" />
          </svg>
        </div>
        <h1 className="mb-2.5 text-[30px] leading-[1.2] font-bold tracking-[-0.02em]">{t("title")}</h1>
        <p className="max-w-sm text-[17px] leading-[1.45] text-[#3F3F46]">
          {safari ? t("bodySafari") : t("bodyBrowser")}
        </p>
      </div>
      <div className="flex flex-col gap-3">
        <button
          type="button"
          onClick={() => void openInSystemBrowser(siteUrlForPortal(window.location, portal))}
          className="h-14 w-full rounded-[14px] bg-[#FF5200] text-[19px] font-bold text-white transition-opacity active:opacity-90"
        >
          {safari ? t("openSafari") : t("openBrowser")}
        </button>
        <SignOutButton
          label={tSidebar("logout")}
          className="rounded-[14px] border-[#D4D4D8] text-[#111114]"
        />
      </div>
    </main>
  );
}
