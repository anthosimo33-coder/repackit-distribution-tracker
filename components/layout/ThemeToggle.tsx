"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { MoonIcon, SunIcon } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  applyAdminTheme,
  currentAdminTheme,
  readAdminTheme,
  removeAdminTheme,
  setAdminTheme,
  subscribeAdminTheme,
  type AdminTheme,
} from "@/lib/admin-theme";
import { keepDigitGroupsWide } from "@/lib/admin-digit-groups";
import { cn } from "@/lib/utils";

/**
 * Pose le thème sur <html> tant que l'app d'un projet est affichée, et le
 * retire en la quittant (vers le portail, la connexion…) sans rechargement.
 * `useLayoutEffect` : appliqué avant que le navigateur ne peigne l'écran.
 *
 * Il élargit aussi, le temps de l'admin, le séparateur de milliers, trop
 * étroit en Switzer (cf lib/admin-digit-groups.ts). Le portail créateur, qui
 * n'est pas en Switzer, garde le sien.
 */
export function useAdminThemeController() {
  useLayoutEffect(() => {
    applyAdminTheme(readAdminTheme());
    const stopWideDigitGroups = keepDigitGroupsWide(document.body);
    return () => {
      stopWideDigitGroups();
      removeAdminTheme();
    };
  }, []);
}

function useAdminTheme(): AdminTheme | null {
  return useSyncExternalStore(
    subscribeAdminTheme,
    currentAdminTheme,
    () => null,
  );
}

const OPTIONS = [
  { value: "blanc", Icon: SunIcon },
  { value: "noir", Icon: MoonIcon },
] as const;

/**
 * Bascule Blanc / Noir, en bas de la barre latérale. Repliée, la barre n'a la
 * place que d'un bouton : il passe directement à l'autre thème.
 */
export function ThemeToggle({ collapsed }: { collapsed: boolean }) {
  const t = useTranslations("nav.theme");
  const theme = useAdminTheme();

  if (collapsed) {
    const next: AdminTheme = theme === "noir" ? "blanc" : "noir";
    const label = t(next === "noir" ? "toNoir" : "toBlanc");
    const Icon = theme === "noir" ? MoonIcon : SunIcon;
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              onClick={() => setAdminTheme(next)}
              aria-label={label}
              className="jv-side-ib"
            >
              <Icon className="size-[17px]" strokeWidth={1.8} />
            </button>
          }
        />
        <TooltipContent side="right" sideOffset={8}>
          {label}
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <div role="radiogroup" aria-label={t("label")} className="jv-theme-seg">
      {OPTIONS.map(({ value, Icon }) => {
        const on = theme === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => setAdminTheme(value)}
            className={cn(on && "on")}
          >
            <Icon className="size-4" strokeWidth={1.9} />
            {t(value)}
          </button>
        );
      })}
    </div>
  );
}
