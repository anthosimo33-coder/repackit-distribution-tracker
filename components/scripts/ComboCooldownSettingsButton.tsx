"use client";

import { SlidersHorizontalIcon } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { ComboCooldownSettingsCard } from "./ComboCooldownSettingsCard";
import { ScriptZonesSettingsCard } from "./ScriptZonesSettingsCard";
import { usePermissions } from "@/components/project/use-permissions";
import { useTranslations } from "next-intl";

/**
 * Réglage du cooldown de combo, ouvert depuis l'écran /scripts.
 *
 * Même arrangement que `WarmupSettingsButton` et pour la même raison : le dépôt
 * n'a pas de route « réglages du projet », et en créer une pour un champ ferait
 * un écran qu'on ne retrouverait pas. Le panneau vit là où les scripts se
 * regardent.
 */
export function ComboCooldownSettingsButton() {
  const tr = useTranslations("admin.scripts.ComboCooldownSettingsButton");
  // Réglage de PROJET (délai de réutilisation d'un combo) — même raison.
  const droits = usePermissions();
  if (!droits.has("project.settings")) return null;
  return (
    <Sheet>
      <SheetTrigger
        render={
          <button
            type="button"
            className="jv-scripts-hb"
            data-testid="combo-cooldown-button"
          >
            <SlidersHorizontalIcon />
            {tr("cooldown")}
          </button>
        }
      />
      <SheetContent
        side="right"
        className="jv jv-scripts-dlg w-full gap-0 p-0 data-[side=right]:sm:max-w-lg"
      >
        <SheetHeader className="border-b border-[var(--jv-line)] p-6">
          <SheetTitle>{tr("cooldownDesScriptsCeProjet")}</SheetTitle>
          <SheetDescription>
            {tr("aQuelEcartUnMeme")}
          </SheetDescription>
        </SheetHeader>
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-6">
          <ComboCooldownSettingsCard />
          {/* Même panneau : ce sont les deux réglages de PROJET des scripts, et
              le dépôt n'a pas de route « réglages du projet ». */}
          <ScriptZonesSettingsCard />
        </div>
      </SheetContent>
    </Sheet>
  );
}
