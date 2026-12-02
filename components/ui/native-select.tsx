import { ChevronDownIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Menu déroulant NATIF habillé comme les déclencheurs de filtre
 * (`FilterMultiSelect` : bouton outline, 36 px de haut, flèche 14 px à 13 px du
 * bord : 12 px de marge + 1 px de bordure). Sans ça, la flèche du navigateur colle à la bordure droite et la
 * taille du texte diffère des filtres posés juste à côté.
 *
 * Reste un vrai `<select>` : clavier, lecteur d'écran et roue native du
 * téléphone inchangés, et les specs gardent `toHaveValue` / `selectOption`.
 */
function NativeSelect({
  className,
  children,
  ...props
}: React.ComponentProps<"select">) {
  return (
    <div className="relative inline-flex">
      <select
        data-slot="native-select"
        className={cn(
          "h-9 w-full cursor-pointer appearance-none rounded-[min(var(--radius-md),12px)] border border-border bg-background pr-8 pl-3 text-[0.8rem] text-foreground transition-colors outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 dark:border-input dark:bg-input/30 dark:hover:bg-input/50",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDownIcon
        aria-hidden
        className="pointer-events-none absolute top-1/2 right-[13px] size-3.5 -translate-y-1/2 opacity-60"
      />
    </div>
  );
}

export { NativeSelect };
