"use client";

import { useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Mots-clés de warmup en pastilles, partagés par le réglage du projet et la
 * fiche compte. Lecture seule sans `onChange` ; sinon chaque pastille se
 * retire et une ligne permet d'en ajouter (Entrée ou « Ajouter »). Le doublon
 * est écarté sans tenir compte de la casse, comme le fait le serveur.
 * Classes utilitaires et jetons `--jv-*` seulement : le composant vit aussi
 * dans un panneau en portail, hors du conteneur `.jv`.
 */
export function WarmupKeywordsEditor({
  keywords,
  onChange,
  placeholder,
  autoFocus,
  label,
}: {
  keywords: string[];
  onChange?: (next: string[]) => void;
  placeholder?: string;
  /** Liste qu'on vient d'ajouter : le champ prend la main tout de suite. */
  autoFocus?: boolean;
  /** Ce que précise le nom accessible (ex. le pays), quand plusieurs
   *  éditeurs se côtoient : « Ajouter un mot-clé · France ». */
  label?: string;
}) {
  const tr = useTranslations("admin.accounts.WarmupKeywords");
  const [saisie, setSaisie] = useState("");

  function ajouter() {
    const k = saisie.trim();
    if (!k || !onChange) return;
    if (!keywords.some((x) => x.toLowerCase() === k.toLowerCase())) {
      onChange([...keywords, k]);
    }
    setSaisie("");
  }

  return (
    <div className="space-y-3">
      {keywords.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label={label ? `${tr("motsCles")} · ${label}` : tr("motsCles")}>
          {keywords.map((k) => (
            <li
              key={k}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--jv-ctl)] text-[13.5px] font-medium text-[var(--jv-tx)] ring-1 ring-inset ring-[var(--jv-ctl-bd)]",
                onChange ? "pr-1.5 pl-3" : "px-3",
              )}
            >
              {k}
              {onChange && (
                <button
                  type="button"
                  onClick={() => onChange(keywords.filter((x) => x !== k))}
                  aria-label={tr("retirer", { k })}
                  className="flex size-6 items-center justify-center rounded-full text-[var(--jv-tx3)] hover:bg-[var(--jv-sub)] hover:text-[var(--jv-tx)]"
                >
                  <XIcon className="size-3.5" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {onChange && (
        <div className="flex gap-2">
          <Input
            value={saisie}
            onChange={(e) => setSaisie(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                ajouter();
              }
            }}
            placeholder={placeholder ?? tr("ajouterPuisEntree")}
            aria-label={label ? `${tr("ajouterUnMotCle")} · ${label}` : tr("ajouterUnMotCle")}
            autoFocus={autoFocus}
          />
          {/* Bouton du kit, pas `.ol` : le panneau de réglage est rendu hors
              du conteneur `.jv` (portail), où `.ol` n'a pas de style. */}
          <Button type="button" variant="outline" className="shrink-0" onClick={ajouter}>
            <PlusIcon className="mr-1.5 size-4" aria-hidden />
            {tr("ajouter")}
          </Button>
        </div>
      )}
    </div>
  );
}
