"use client";

import { useEffect } from "react";
import { AlertTriangleIcon, RotateCcwIcon } from "lucide-react";
import { useTranslations } from "next-intl";

/**
 * Frontière d'ERREUR de l'app interne.
 *
 * POURQUOI ELLE EXISTE. Tout le chargement de données est client-side
 * (`useQuery` de convex/react). Une query qui échoue ne rend pas une valeur
 * d'erreur : elle LANCE pendant le rendu. Sans frontière au-dessus, React
 * démonte l'arbre entier et le navigateur affiche une page vide — l'« écran
 * noir » signalé sur Paiements et Analytics.
 *
 * Ce n'était pas une hypothèse : les journaux de production du 2026-09-08
 * montrent `analyticsHub:getReliability` (5 fois) et
 * `analyticsHub:getNatureRewards` en échec sur « Your request timed out
 * performing too many system operations ». Les requêtes elles-mêmes sont
 * corrigées par ailleurs ; cette frontière est la ceinture — le volume de
 * données continuera de croître, et un écran vide ne dit RIEN à celui qui le
 * regarde.
 *
 * Elle est posée au segment `[projectSlug]`, donc SOUS le layout : la sidebar
 * reste montée et on peut partir sur une autre page sans recharger. Le message
 * d'erreur d'un composant CLIENT arrive intact jusqu'ici (contrairement à celui
 * d'un composant serveur, masqué en production) : on l'affiche, c'est lui qui
 * distingue « le backend a expiré » de « tu n'as pas les droits ».
 *
 * `unstable_retry` est le nom du prop dans cette version de Next (ce n'est plus
 * `reset`) — cf node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/error.md.
 */
export default function AdminProjectError({
  error,
  unstable_retry,
}: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  const tr = useTranslations("admin.common.AdminProjectError");
  useEffect(() => {
    // Le seul endroit où l'erreur est encore lisible : la console du navigateur.
    // Sans ça, un rapport utilisateur se résume à « ça n'a pas marché ».
    console.error("[admin] rendu interrompu :", error);
  }, [error]);

  // Carte de la refonte (`.card`, `.ban`-like icône ronde, pilule d'action) :
  // la page d'erreur est dans le conteneur `.jv` du layout.
  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <article className="card w-full max-w-lg">
        <div className="flex items-start gap-3.5">
          <span className="grid size-11 shrink-0 place-items-center rounded-full bg-[var(--jv-warn-bg)] text-[var(--jv-warn)]">
            <AlertTriangleIcon className="size-5" strokeWidth={1.8} />
          </span>
          <div className="min-w-0 space-y-1.5">
            <h1 className="text-[22px] leading-tight font-semibold tracking-[-0.02em]">
              {tr("cettePageNAPas")}
            </h1>
            <p className="text-[15px] text-[var(--jv-tx2)]">
              {tr("leChargementDesDonneesS")}
            </p>
          </div>
        </div>
        {error.message && (
          <p className="rounded-[18px] border border-[var(--jv-sub-bd)] bg-[var(--jv-sub)] px-4 py-3 font-mono text-xs break-words text-[var(--jv-tx2)]">
            {error.message}
          </p>
        )}
        {error.digest && (
          <p className="text-[13px] text-[var(--jv-tx3)]">
            {tr("reference", { digest: error.digest })}
          </p>
        )}
        <div>
          <button type="button" onClick={() => unstable_retry()} className="wp pp">
            <RotateCcwIcon className="size-4" strokeWidth={2} />
            {tr("reessayer")}
          </button>
        </div>
      </article>
    </div>
  );
}
