"use client";

import { GuideModulesManager } from "@/components/guides/GuideModulesManager";

/**
 * Section admin « Comment ça marche » — gestion des MODULES markdown du projet
 * (CRUD + réordonnancement + published/draft, avec aperçu live). Remplace
 * l'ancien éditeur mono-bloc (projectGuide, conservé en fallback créateur).
 * Pleine largeur, comme les autres écrans : les langues s'y lisent côte à côte.
 */
export default function GuideAdminPage() {
  return <GuideModulesManager />;
}
