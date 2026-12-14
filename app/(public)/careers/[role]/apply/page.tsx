import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ApplyForm } from "@/components/careers/ApplyForm";
import { CareersShell } from "@/components/careers/CareersShell";
import { careerRole } from "@/components/careers/roles";
import { CAREER_ROLE_SLUGS, isCareerRoleSlug } from "@/lib/careers-roles";

/**
 * CANDIDATURE à un poste — `/careers/<poste>/apply`. Sur téléphone, c'est le
 * parcours plein écran vers lequel pointent les boutons « Apply » de l'offre ;
 * sur ordinateur, le même formulaire que celui du bas de l'offre, sous la
 * capsule. Prérendue (aucune donnée lue), pas indexée : l'offre l'est.
 */

export const dynamicParams = false;

export function generateStaticParams(): { role: string }[] {
  return CAREER_ROLE_SLUGS.map((role) => ({ role }));
}

export async function generateMetadata({ params }: PageProps<"/careers/[role]/apply">): Promise<Metadata> {
  const { role: slug } = await params;
  if (!isCareerRoleSlug(slug)) notFound();
  return {
    title: `Apply · Country Manager · ${careerRole(slug).countryName} · Jarvia`,
    robots: "noindex, follow",
  };
}

export default async function CareerApplyPage({ params }: PageProps<"/careers/[role]/apply">) {
  const { role: slug } = await params;
  if (!isCareerRoleSlug(slug)) notFound();
  return (
    <CareersShell>
      <ApplyForm role={careerRole(slug)} variant="page" />
    </CareersShell>
  );
}
