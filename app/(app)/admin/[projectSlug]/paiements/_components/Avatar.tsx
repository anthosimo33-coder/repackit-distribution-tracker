import { teinteAvatar } from "@/components/creators/CreatorAvatar";
import { cn } from "@/lib/utils";
import { VisageAv } from "@/components/creators/VisageAv";

/**
 * Le rond `.av` de la maquette Paiements : la teinte sourde propre à la
 * personne et ses initiales comme la maquette les écrit — une lettre pour un
 * nom d'un mot (« Alice » → « A »), les deux premiers mots sinon
 * (« Marie Da Silva » → « MD »). Décoratif : le nom est écrit juste à côté.
 */
export function initialesMaquette(nom: string): string {
  const mots = nom.trim().split(/[\s/]+/).filter(Boolean);
  if (mots.length === 0) return "?";
  if (mots.length === 1) return mots[0][0].toUpperCase();
  return (mots[0][0] + mots[1][0]).toUpperCase();
}

export function Av({ name, className }: { name: string; className?: string }) {
  return (
    <VisageAv nom={name} className={cn("av", className)} style={{ background: teinteAvatar(name) }}>
      {initialesMaquette(name)}
    </VisageAv>
  );
}
