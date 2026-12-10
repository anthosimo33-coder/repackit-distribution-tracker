"use client";

import { useMemo, useState, type ReactElement, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command as CommandPrimitive } from "cmdk";
import { scoreRecherche } from "@/lib/search-match";
import { COUNTRY_CODES, countryFlag, countryName } from "@/lib/countries";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useTranslations } from "next-intl";
import { CheckIcon, SearchIcon } from "lucide-react";

/** Titres de groupe en petites capitales espacées, comme la maquette. */
const TITRE_GROUPE =
  "**:[[cmdk-group-heading]]:px-3 **:[[cmdk-group-heading]]:pt-3 **:[[cmdk-group-heading]]:pb-1.5 **:[[cmdk-group-heading]]:text-[12px] **:[[cmdk-group-heading]]:font-semibold **:[[cmdk-group-heading]]:uppercase **:[[cmdk-group-heading]]:tracking-[.06em] **:[[cmdk-group-heading]]:text-[var(--jv-tx3)]";

export type CountryChoiceItem = {
  code: string;
  /** Ligne secondaire sous le nom (ex. les mots-clés de la liste du pays). */
  sub?: string;
  /** À droite (ex. « 6 comptes », « pas de liste »). */
  right?: ReactNode;
  disabled?: boolean;
};

/**
 * CHOIX D'UN PAYS, À CHOIX UNIQUE, pour les mots-clés du warmup : ajouter une
 * liste pour un pays, ou donner un pays à un compte. Les pays utiles (ceux des
 * comptes du projet, ceux qui ont une liste) remontent en groupes nommés ;
 * tous les autres restent trouvables par la recherche, par nom ou par code.
 * Un pays rendu dans un groupe n'est pas répété dans « Autres pays » : cmdk
 * filtre par valeur, deux lignes de même valeur se confondraient.
 */
export function CountryChoice({
  trigger,
  groups,
  autres,
  onSelect,
  ariaLabel,
  align = "start",
}: {
  trigger: ReactElement;
  groups: { heading: string; items: CountryChoiceItem[] }[];
  /** Titre du groupe des autres pays ; absent = pas d'autres pays. */
  autres?: string;
  onSelect: (code: string) => void;
  ariaLabel: string;
  align?: "start" | "end";
}) {
  const loc = useIntlLocale();
  const tr = useTranslations("admin.accounts.WarmupKeywords");
  const [open, setOpen] = useState(false);

  const dejaRendus = useMemo(
    () => new Set(groups.flatMap((g) => g.items.map((i) => i.code))),
    [groups],
  );
  const reste = useMemo(
    () =>
      autres === undefined
        ? []
        : COUNTRY_CODES.filter((c) => !dejaRendus.has(c))
            .map((code) => ({ code, nom: countryName(code, loc) ?? code }))
            .sort((a, b) => a.nom.localeCompare(b.nom, loc)),
    [autres, dejaRendus, loc],
  );

  const ligne = (item: CountryChoiceItem) => {
    const nom = countryName(item.code, loc) ?? item.code;
    return (
      <CommandPrimitive.Item
        key={item.code}
        value={`${nom} ${item.code}`}
        disabled={item.disabled}
        aria-disabled={item.disabled}
        onSelect={() => {
          if (item.disabled) return;
          onSelect(item.code);
          setOpen(false);
        }}
        className="flex min-h-12 cursor-default items-center gap-3 rounded-[12px] px-3 py-1.5 text-[14.5px] text-[var(--jv-tx)] outline-none select-none data-[disabled=true]:text-[var(--jv-tx3)] data-[selected=true]:bg-[var(--jv-row-hov)]"
      >
        <span aria-hidden className={item.disabled ? "text-[18px] leading-none opacity-55" : "text-[18px] leading-none"}>
          {countryFlag(item.code)}
        </span>
        {item.sub ? (
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate">{nom}</span>
            <span className="truncate text-[13px] text-[var(--jv-tx3)]">{item.sub}</span>
          </span>
        ) : (
          <span className="truncate">{nom}</span>
        )}
        {item.right !== undefined && (
          <span className="ml-auto shrink-0 pl-2 text-[13px] text-[var(--jv-tx2)]">{item.right}</span>
        )}
      </CommandPrimitive.Item>
    );
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={trigger} />
      <PopoverContent
        align={align}
        aria-label={ariaLabel}
        className="w-[max(var(--anchor-width),min(420px,calc(100vw-32px)))] gap-0 rounded-[18px] bg-[var(--jv-card-solid)] p-2 ring-1 ring-[var(--jv-card-bd)]"
      >
        <CommandPrimitive filter={scoreRecherche} loop>
          <label className="flex h-11 items-center gap-2.5 rounded-[12px] bg-[var(--jv-ctl)] px-3.5 text-[14.5px] text-[var(--jv-tx)]">
            <SearchIcon className="size-4 shrink-0 text-[var(--jv-tx3)]" aria-hidden />
            <CommandPrimitive.Input
              placeholder={tr("chercherUnPays")}
              aria-label={tr("chercherUnPays")}
              className="h-full w-full bg-transparent outline-none placeholder:text-[var(--jv-tx3)]"
            />
          </label>
          <CommandPrimitive.List className="max-h-[360px] overflow-y-auto overscroll-contain">
            <CommandPrimitive.Empty className="py-6 text-center text-sm text-[var(--jv-tx2)]">
              {tr("aucunPaysNeCorrespond")}
            </CommandPrimitive.Empty>
            {groups
              .filter((g) => g.items.length > 0)
              .map((g) => (
                <CommandPrimitive.Group key={g.heading} heading={g.heading} className={TITRE_GROUPE}>
                  {g.items.map(ligne)}
                </CommandPrimitive.Group>
              ))}
            {autres !== undefined && reste.length > 0 && (
              <CommandPrimitive.Group heading={autres} className={TITRE_GROUPE}>
                {reste.map((c) => ligne({ code: c.code }))}
              </CommandPrimitive.Group>
            )}
          </CommandPrimitive.List>
        </CommandPrimitive>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Les groupes du choix du PAYS VISÉ par un compte (« Donner un pays », pastille
 * pays de la fiche) : d'abord les pays qui ont une liste, avec leurs mots-clés
 * pour choisir en connaissance de cause, puis les pays des comptes du projet
 * qui n'en ont pas. `actuel` = le pays du compte, marqué « actuel ».
 */
export function useGroupesPaysVise(
  data: { listes: { country: string; keywords: string[] }[]; pays: { country: string }[] } | undefined,
  actuel?: string,
): { heading: string; items: CountryChoiceItem[] }[] {
  const tr = useTranslations("admin.accounts.WarmupKeywords");
  const listes = data?.listes ?? [];
  const avecListe = new Set(listes.map((l) => l.country));
  const marque = (
    <span className="inline-flex items-center gap-1.5 text-[var(--jv-tx2)]">
      <CheckIcon className="size-3.5" aria-hidden />
      {tr("actuel")}
    </span>
  );
  const sansListe = (data?.pays ?? []).map((p) => p.country).filter((c) => !avecListe.has(c));
  // Le pays actuel en tête de « Sans liste » : c'est celui qu'on vient corriger.
  if (actuel && !avecListe.has(actuel)) {
    const i = sansListe.indexOf(actuel);
    if (i >= 0) sansListe.splice(i, 1);
    sansListe.unshift(actuel);
  }
  return [
    {
      heading: tr("paysQuiOntUneListe"),
      items: listes.map((l) => ({
        code: l.country,
        sub: l.keywords.join(" · "),
        right: l.country === actuel ? marque : undefined,
      })),
    },
    {
      heading: tr("sansListe"),
      items: sansListe.map((code) => ({
        code,
        right:
          code === actuel ? marque : <span className="text-[var(--jv-warn)]">{tr("pasDeListe")}</span>,
      })),
    },
  ];
}
