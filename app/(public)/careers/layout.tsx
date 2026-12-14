import { setRequestLocale } from "next-intl/server";
import { EnglishDocument } from "@/components/careers/EnglishDocument";
import "../../globals.css";

/**
 * Layout racine des PAGES CARRIÈRES (`/careers`, `/careers/<poste>`,
 * `/careers/<poste>/apply`) — à côté de `app/(app)/layout.tsx`, de l'accueil
 * public (`app/(public)/accueil/[locale]/layout.tsx`, dont il reprend la règle)
 * et de `/privacy`, qui rend le même document.
 *
 * EN ANGLAIS, pour tout le monde : les offres le sont pour les quatre pays
 * (texte validé le 14/12/2026). Cf `EnglishDocument`.
 */
export default function CareersLayout({ children }: LayoutProps<"/careers">) {
  setRequestLocale("en");
  return <EnglishDocument>{children}</EnglishDocument>;
}
