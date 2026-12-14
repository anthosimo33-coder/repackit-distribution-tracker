import type { Metadata } from "next";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import type { ShowcasePulse } from "@/convex/showcasePulseMath";
import type { ShowcaseResults } from "@/convex/showcaseResultsMath";
import { CareersPage } from "@/components/careers/CareersPage";
import { CareersShell } from "@/components/careers/CareersShell";
import { countriesSentence } from "@/components/careers/CareersMath";
import { CAREER_ROLES } from "@/components/careers/roles";

/**
 * `/careers` — « We're hiring », PRÉRENDUE et revalidée toutes les heures.
 *
 * ⚠️ PAS `fetchQuery` de `convex/nextjs` : il impose `cache: "no-store"`, ce
 * qui bascule la route en rendu dynamique (cf. l'accueil,
 * app/(public)/accueil/[locale]/page.tsx). Le client HTTP nu fait le même appel
 * sans cette contrainte. Une panne ou une vitrine vide rend `null` : la page
 * retire alors les blocs concernés, elle ne casse pas.
 */
export const revalidate = 3600;

export const metadata: Metadata = {
  title: "We're hiring · Jarvia",
  description: `Jarvia is an app studio. We build apps and grow them with our own creators on TikTok and Instagram. In France, we know what works. Now we need people in ${countriesSentence(CAREER_ROLES)}.`,
  alternates: { canonical: "/careers" },
};

function client(): ConvexHttpClient | null {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  return url ? new ConvexHttpClient(url) : null;
}

async function showcaseResults(): Promise<ShowcaseResults | null> {
  const convex = client();
  if (!convex) return null;
  try {
    return await convex.query(api.showcase.getShowcaseResults, {});
  } catch {
    return null;
  }
}

async function showcasePulse(): Promise<ShowcasePulse | null> {
  const convex = client();
  if (!convex) return null;
  try {
    return await convex.query(api.showcase.getShowcasePulse, {});
  } catch {
    return null;
  }
}

export default async function CareersRoute() {
  const [results, pulse] = await Promise.all([showcaseResults(), showcasePulse()]);
  return (
    <CareersShell>
      <CareersPage results={results} pulse={pulse} />
    </CareersShell>
  );
}
