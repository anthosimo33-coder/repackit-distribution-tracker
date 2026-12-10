import { FlameIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";

/**
 * Pastille "Warmup" d'un POST (rentabilité P1) — signale d'un coup d'œil un post
 * EXCLU de la rémunération (ni fixe/vidéo, ni CPM, ni cumul de paliers), pour le
 * distinguer des posts payants dans la vue admin.
 *
 * ⚠️ À NE PAS confondre avec le warmup COMPTE (rodage d'un compte, comptes.status
 * "warmup") : ici c'est le flag PAR POST `publications.isWarmup`. Amber = « hors
 * paie ».
 */
export function PostWarmupBadge({ className }: { className?: string }) {
  const tr = useTranslations("admin.common.PostWarmupBadge");
  return (
    <Badge
      variant="outline"
      className={cn(
        "gap-1 border-[color:color-mix(in_srgb,var(--jv-warn)_35%,transparent)] bg-[color:var(--jv-warn-bg)] text-[color:var(--jv-warn)]",
        className,
      )}
      title={tr("postWarmupExcluDeLa")}
    >
      <FlameIcon />
      {tr("warmup")}
    </Badge>
  );
}
