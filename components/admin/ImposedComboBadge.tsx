import { RepeatIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";

/**
 * Repère « combinaison imposée » sur une assignation : le combo a été choisi
 * manuellement (« Rejouer ce script » ou mode « Combinaison choisie ») au lieu du
 * tirage auto. Information neutre, PAS un avertissement.
 *
 * e2e : `title` STATIQUE (pas de nom de créatrice) — le calendrier localise ses
 * chips par `getByTitle(<nom créatrice>)`, un title porteur du nom casserait la
 * sélection. `data-testid` stable pour cibler le badge directement.
 */
export function ImposedComboBadge({ className }: { className?: string }) {
  const tr = useTranslations("admin.assignments.ImposedComboBadge");
  return (
    // Étiquette `.tg.v` de la maquette : violette, l'accent pour une info neutre.
    <span
      className={cn("tg v jv-missions-tgi", className)}
      title={tr("combinaisonImposeeManuellementRejeuOu")}
      data-testid="imposed-combo-badge"
    >
      <RepeatIcon />
      {tr("combinaisonImposee")}
    </span>
  );
}
