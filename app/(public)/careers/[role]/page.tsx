import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@/convex/_generated/api";
import { CareersShell } from "@/components/careers/CareersShell";
import { OfferPage } from "@/components/careers/OfferPage";
import { CAREER_PAY, careerRole } from "@/components/careers/roles";
import { CAREER_ROLE_SLUGS, isCareerRoleSlug } from "@/lib/careers-roles";

/**
 * OFFRE Country Manager d'un pays — `/careers/germany`, `/careers/italy`…
 * PRÉRENDUE, comme l'accueil : une page par poste ouvert (`CAREER_ROLE_SLUGS`),
 * un slug inconnu est un 404, rien n'est rendu à la volée.
 *
 * La seule valeur vivante est le nombre de vues de l'app en vitrine, lu au
 * prérendu puis toutes les heures. Même lecture que l'accueil : le client
 * HTTP nu, PAS `fetchQuery` de `convex/nextjs` (il impose `no-store` et
 * rendrait la route dynamique).
 */

export const revalidate = 3600;
export const dynamicParams = false;

export function generateStaticParams(): { role: string }[] {
  return CAREER_ROLE_SLUGS.map((role) => ({ role }));
}

export async function generateMetadata({ params }: PageProps<"/careers/[role]">): Promise<Metadata> {
  const { role: slug } = await params;
  if (!isCareerRoleSlug(slug)) notFound();
  const role = careerRole(slug);
  return {
    title: `Country Manager · ${role.countryName} · Jarvia`,
    description: `Jarvia is an app studio. Run our creators in ${role.countryPhrase}: ${CAREER_PAY.fixedPerMonth} fixed per month, plus ${CAREER_PAY.perThousandViews} per 1,000 views made by your creators.`,
    robots: "index, follow",
    alternates: { canonical: `/careers/${slug}` },
  };
}

export default async function CareerOfferPage({ params }: PageProps<"/careers/[role]">) {
  const { role: slug } = await params;
  if (!isCareerRoleSlug(slug)) notFound();
  const views = await showcaseViews();
  return (
    <CareersShell>
      <OfferPage role={careerRole(slug)} views={views} />
    </CareersShell>
  );
}

/** « 16.6M » : les vues de l'app en vitrine, ou `null` (la phrase s'en passe). */
async function showcaseViews(): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) return null;
  try {
    const results = await new ConvexHttpClient(url).query(api.showcase.getShowcaseResults, {});
    if (results === null || !(results.views > 0)) return null;
    return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(results.views);
  } catch {
    return null;
  }
}
