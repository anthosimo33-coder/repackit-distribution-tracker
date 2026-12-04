import { redirect } from "next/navigation";

// Page fondue dans « Gains » (axe 5) — même renvoi en vue admin, vers le Gains
// de la créatrice observée.
export default async function Page({
  params,
}: {
  params: Promise<{ projectSlug: string; id: string }>;
}) {
  const { projectSlug, id } = await params;
  redirect(`/admin/voir/${projectSlug}/${id}/gains#contrat`);
}
