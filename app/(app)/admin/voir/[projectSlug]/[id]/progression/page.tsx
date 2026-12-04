import { redirect } from "next/navigation";

// « Ma progression » n'existe plus (victoires et paliers sont dans Gains) — même
// renvoi en vue admin, vers le Gains de la créatrice observée.
export default async function ViewAsProgressionPage({
  params,
}: {
  params: Promise<{ projectSlug: string; id: string }>;
}) {
  const { projectSlug, id } = await params;
  redirect(`/admin/voir/${projectSlug}/${id}/gains`);
}
