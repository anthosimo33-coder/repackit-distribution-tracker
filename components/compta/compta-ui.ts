/**
 * Classes partagées des fenêtres de la Compta (refonte noir/blanc).
 *
 * Les fenêtres Base UI sont rendues dans <body>, hors du conteneur `.jv` de la
 * page : leur contenu porte `jv` (cf. `DIALOG_JV`) pour lire les classes de la
 * maquette. Sur une primitive de `components/ui` (Label, Input…), seule une
 * classe utilitaire passe devant ses propres utilitaires : d'où les valeurs
 * `[color:var(--jv-…)]` ci-dessous, fusionnées par `cn`.
 */

/** Racine d'un contenu de fenêtre : la maquette s'y applique. */
export const DIALOG_JV = "jv";

/** Libellé de champ : 13 px, gris secondaire. */
export const LABEL = "text-[13px] font-medium text-[color:var(--jv-tx2)]";

/** Unité posée à droite d'un champ de montant. */
export const UNIT =
  "pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[12px] uppercase text-[color:var(--jv-tx3)]";

/** Petit bouton icône d'une ligne de liste (retirer, annuler). */
export const ROW_ICON = "text-[color:var(--jv-tx3)] hover:text-[color:var(--jv-tx)]";

/**
 * Déclencheur de liste déroulante d'en-tête de page : la pilule `.dd` de la
 * maquette (44 px, fond de contrôle). Les variantes `data-[size=…]` de la
 * primitive gagnent sur un utilitaire nu : elles sont reprises à l'identique.
 */
export const COMPTA_DD =
  "data-[size=default]:h-11 rounded-full pl-[18px] pr-3.5 gap-2.5 text-[14.5px] font-medium text-[color:var(--jv-ctl-tx)]";

/** Déclencheur de liste déroulante dans un en-tête de carte : la pilule `.sp.dd2` (34 px). */
export const COMPTA_SP =
  "data-[size=default]:h-[34px] min-w-40 rounded-full pl-3.5 pr-3 gap-1.5 text-[13.5px] font-medium text-[color:var(--jv-ctl-tx)]";
