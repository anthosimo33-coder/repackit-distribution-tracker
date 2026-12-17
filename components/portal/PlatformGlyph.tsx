import { PlatformLogo } from "@/components/PlatformLogo";
import { cn } from "@/lib/utils";

/**
 * LE LOGO D'UNE PLATEFORME, en tuile — pour qu'une ligne de compte se lise d'un
 * coup d'œil (« le TikTok », « l'Instagram ») sans lire le nom.
 *
 * C'est l'icône d'application de `PlatformLogo`, à la taille d'une tuile.
 */
export function PlatformGlyph({
  plateforme,
  className,
}: {
  plateforme: string;
  className?: string;
}) {
  return (
    <PlatformLogo
      plateforme={plateforme}
      size={40}
      className={cn("rounded-xl", className)}
    />
  );
}

/**
 * Le logo à la taille d'une icône — pour une ligne de liste où il accompagne
 * une pastille (« À publier » sur TikTok et Instagram).
 */
export function PlatformIcon({
  plateforme,
  size = 16,
  className,
}: {
  plateforme: string;
  size?: number;
  className?: string;
}) {
  return <PlatformLogo plateforme={plateforme} size={size} className={className} />;
}
