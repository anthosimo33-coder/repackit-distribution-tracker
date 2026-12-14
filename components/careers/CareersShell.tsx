import { IBM_Plex_Mono } from "next/font/google";
import { getTranslations } from "next-intl/server";
import { LOCALE_LABELS } from "@/i18n/locales";
import { clashDisplay, switzer } from "@/components/brand/fonts";
import { HomeNav, type HomeNavPage } from "@/components/public-home/HomeNav";
import { CAREER_ROLE_SLUGS } from "@/lib/careers-roles";
import { cn } from "@/lib/utils";

const plexMono = IBM_Plex_Mono({
  weight: "500",
  subsets: ["latin"],
  variable: "--font-plex",
  display: "swap",
});

/**
 * L'habillage commun des pages publiques EN ANGLAIS (carrières, privacy) : les
 * polices du site, le fond, et la capsule de l'accueil en mode `careers`
 * (sections → accueil, pastille « We're hiring » redressée : c'est la page en
 * cours) ou `privacy` (pastille penchée, comme sur l'accueil).
 *
 * Composant SERVEUR : les libellés du menu sont calculés ici, en anglais, et
 * partent en props — aucun catalogue n'est envoyé au navigateur.
 */
export async function CareersShell({
  children,
  page = "careers",
}: {
  children: React.ReactNode;
  page?: Exclude<HomeNavPage, "home">;
}) {
  const t = await getTranslations({ locale: "en", namespace: "home.nav" });
  return (
    <div
      className={cn(
        clashDisplay.variable,
        switzer.variable,
        plexMono.variable,
        "min-h-screen overflow-x-clip bg-[#050506] font-[family-name:var(--font-switzer)] text-[#f4f4f5] antialiased selection:bg-[#7c5cbf] selection:text-white",
      )}
    >
      <HomeNav
        page={page}
        openRoles={CAREER_ROLE_SLUGS.length}
        labels={{
          main: t("main"),
          home: t("home"),
          studio: t("studio"),
          creators: t("creators"),
          faq: t("faq"),
          signIn: t("signIn"),
          menu: t("menu"),
          menuOpen: t("menuOpen"),
          menuClose: t("menuClose"),
          language: t("language"),
          languageCurrent: t("languageCurrent", { name: LOCALE_LABELS.en }),
          hiring: t("hiring"),
          hiringRoles: t("hiringRoles", { count: CAREER_ROLE_SLUGS.length }),
        }}
      />
      {children}
    </div>
  );
}
