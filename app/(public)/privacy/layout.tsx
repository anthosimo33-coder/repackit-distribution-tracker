import { setRequestLocale } from "next-intl/server";
import { EnglishDocument } from "@/components/careers/EnglishDocument";
import "../../globals.css";

/**
 * Layout racine de `/privacy` — le même document que les pages carrières, en
 * anglais comme elles : c'est là qu'on candidate, c'est là qu'on lit ce que
 * devient sa candidature. La même page sert la politique de l'espace créateur
 * (web et app mobile).
 */
export default function PrivacyLayout({ children }: LayoutProps<"/privacy">) {
  setRequestLocale("en");
  return <EnglishDocument>{children}</EnglishDocument>;
}
