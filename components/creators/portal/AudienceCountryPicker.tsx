"use client";

import { useMemo, useState, type ReactElement } from "react";
import { Command as CommandPrimitive } from "cmdk";
import { CheckIcon, SearchIcon, XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetClose, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useIsDesktop } from "@/components/portal/use-is-desktop";
import { scoreRecherche } from "@/lib/search-match";
import { COUNTRY_CODES, countryFlag, countryName } from "@/lib/countries";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";

/** Minuscules sans accents, pour repérer le début d'un nom tapé (« mex »). */
function plat(s: string) {
  return s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
}

/**
 * « PAYS DE TON AUDIENCE » (maquette WarmupDeclaration, validée le 2026-12-10) :
 * un seul pays, choisi dans une liste qui montre en tête « Les plus choisis »
 * (les pays des comptes du projet), puis tous les pays, avec une recherche.
 * Téléphone : une feuille qui monte du bas ; ordinateur : un menu sous le champ.
 */
export function AudienceCountryPicker({
  value,
  onChange,
  plusChoisis,
  trigger,
}: {
  value: string | null;
  onChange: (code: string) => void;
  plusChoisis: readonly string[];
  trigger: ReactElement;
}) {
  const desktop = useIsDesktop();
  const td = useTranslations("portal.declare");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  function choisir(code: string) {
    onChange(code);
    setOpen(false);
    setQuery("");
  }

  const liste = (
    <Liste value={value} query={query} setQuery={setQuery} plusChoisis={plusChoisis} onPick={choisir} desktop={desktop} />
  );

  if (desktop) {
    return (
      <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQuery(""); }}>
        <PopoverTrigger render={trigger} />
        <PopoverContent
          align="start"
          aria-label={td("country")}
          className="w-(--anchor-width) gap-0 rounded-[14px] bg-white p-2 shadow-[0_0_0_1px_rgba(15,23,42,.08),0_28px_60px_-14px_rgba(15,23,42,.4)] ring-0"
        >
          {liste}
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <Sheet open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQuery(""); }}>
      <SheetTrigger render={trigger} />
      <SheetContent
        side="bottom"
        showCloseButton={false}
        className="gap-0 rounded-t-[24px] border-t-0 bg-white px-3.5 pt-2 pb-0 data-[side=bottom]:h-[82dvh]"
      >
        <div aria-hidden className="mx-auto mb-3 h-[5px] w-10 shrink-0 rounded-full bg-slate-300" />
        <div className="flex items-center justify-between px-1 pb-3">
          <SheetTitle className="text-[17px] font-semibold text-slate-900">{td("country")}</SheetTitle>
          <SheetClose
            aria-label={td("close")}
            className="grid size-8 place-items-center rounded-full bg-slate-100 text-slate-600 outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
          >
            <XIcon className="size-4" aria-hidden />
          </SheetClose>
        </div>
        {liste}
      </SheetContent>
    </Sheet>
  );
}

function Liste({
  value,
  query,
  setQuery,
  plusChoisis,
  onPick,
  desktop,
}: {
  value: string | null;
  query: string;
  setQuery: (q: string) => void;
  plusChoisis: readonly string[];
  onPick: (code: string) => void;
  desktop: boolean;
}) {
  const td = useTranslations("portal.declare");
  const loc = useIntlLocale();
  const enTete = useMemo(() => plusChoisis.filter((c) => (COUNTRY_CODES as readonly string[]).includes(c)), [plusChoisis]);
  const tous = useMemo(() => {
    const vus = new Set(enTete);
    return COUNTRY_CODES.filter((c) => !vus.has(c))
      .map((code) => ({ code: code as string, nom: countryName(code, loc) ?? code }))
      .sort((a, b) => a.nom.localeCompare(b.nom, loc));
  }, [enTete, loc]);
  const q = plat(query.trim());

  const ligne = (code: string) => {
    const nom = countryName(code, loc) ?? code;
    const sel = value === code;
    // Le début tapé (« Mex ») en gras, comme la maquette.
    const n = q && plat(nom).startsWith(q) ? q.length : 0;
    return (
      <CommandPrimitive.Item
        key={code}
        value={`${nom} ${code}`}
        onSelect={() => onPick(code)}
        data-testid={`audience-country-${code}`}
        className={cn(
          "flex cursor-default items-center rounded-[12px] px-2.5 text-slate-900 outline-none select-none",
          desktop ? "h-[42px] gap-3 text-[15px]" : "h-[50px] gap-3.5 text-base",
          // Au téléphone, pas de surbrillance « clavier » tant qu'on n'a rien tapé.
          sel ? "bg-violet-50" : desktop || q ? "data-[selected=true]:bg-slate-100" : undefined,
        )}
      >
        <span aria-hidden className={desktop ? "text-[18px] leading-none" : "text-[22px] leading-none"}>
          {countryFlag(code)}
        </span>
        <span className="truncate">
          {n > 0 ? (
            <>
              <b className="font-bold">{nom.slice(0, n)}</b>
              {nom.slice(n)}
            </>
          ) : (
            nom
          )}
        </span>
        {sel && <CheckIcon className="ml-auto size-5 shrink-0 text-violet-600" strokeWidth={2.4} aria-hidden />}
      </CommandPrimitive.Item>
    );
  };

  const titre = cn(
    "**:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-[12px] **:[[cmdk-group-heading]]:font-semibold **:[[cmdk-group-heading]]:tracking-[.06em] **:[[cmdk-group-heading]]:text-slate-400 **:[[cmdk-group-heading]]:uppercase",
    desktop
      ? "**:[[cmdk-group-heading]]:pt-3 **:[[cmdk-group-heading]]:pb-1"
      : "**:[[cmdk-group-heading]]:pt-4 **:[[cmdk-group-heading]]:pb-1.5",
  );

  return (
    <CommandPrimitive filter={scoreRecherche} className="flex min-h-0 flex-1 flex-col" loop>
      <label
        className={cn(
          "flex shrink-0 items-center gap-2.5 rounded-[12px] bg-slate-100 px-3.5 text-slate-900 focus-within:bg-white focus-within:ring-[1.5px] focus-within:ring-slate-900 focus-within:ring-inset",
          desktop ? "h-10 text-sm" : "h-[46px] text-[15px]",
        )}
      >
        <SearchIcon className="size-4 shrink-0 text-slate-400" aria-hidden />
        <CommandPrimitive.Input
          value={query}
          onValueChange={setQuery}
          placeholder={td("countrySearch")}
          aria-label={td("countrySearch")}
          className="h-full w-full bg-transparent outline-none placeholder:text-slate-400"
        />
      </label>
      <CommandPrimitive.List
        className={cn(
          "overflow-y-auto overscroll-contain",
          desktop ? "max-h-[min(300px,32vh)]" : "min-h-0 flex-1 pb-[max(env(safe-area-inset-bottom),12px)]",
        )}
      >
        <CommandPrimitive.Empty className="py-6 text-center text-sm text-slate-500">
          {td("countryNone")}
        </CommandPrimitive.Empty>
        {enTete.length > 0 && (
          <CommandPrimitive.Group heading={q ? undefined : td("countryMostChosen")} className={q ? "pt-2" : titre}>
            {enTete.map(ligne)}
          </CommandPrimitive.Group>
        )}
        <CommandPrimitive.Group heading={q || enTete.length === 0 ? undefined : td("countryAll")} className={q ? undefined : titre}>
          {tous.map((c) => ligne(c.code))}
        </CommandPrimitive.Group>
      </CommandPrimitive.List>
    </CommandPrimitive>
  );
}
