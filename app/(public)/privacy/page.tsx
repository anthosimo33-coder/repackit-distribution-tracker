import type { Metadata } from "next";
import { CareersShell } from "@/components/careers/CareersShell";
import { PrivacyPage } from "@/components/privacy/PrivacyPage";

/**
 * `/privacy` — ce que deviennent les données d'un visiteur, d'un candidat, et
 * d'un créateur dans son espace (web et app mobile).
 * Statique : aucune donnée lue, la page est prérendue une fois pour toutes.
 * Le texte et ce qu'il affirme : components/privacy/PrivacyPage.tsx.
 */
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Privacy · Jarvia",
  description:
    "What Jarvia collects when you visit the site, apply for a job or create with us, why, who sees it, and how to have it deleted.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyRoute() {
  return (
    <CareersShell page="privacy">
      <PrivacyPage />
    </CareersShell>
  );
}
