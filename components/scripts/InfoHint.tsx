import { InfoIcon } from "lucide-react";

/**
 * Explication au survol (ⓘ de la maquette) : remplace, dans l'admin des
 * scripts, les petits textes gris posés sous les contrôles. À poser HORS des
 * <label>. Styles : app/refonte/scripts.css (`jv-scripts-info`), donc sous `.jv`.
 *
 * ⚠️ Pas d'`aria-label` : un aria-label fait de l'élément une cible de
 * `getByLabel` — une aide qui contient « texte » rendrait ambigu le champ
 * « Texte » que visent les specs. Le texte est lu par un lecteur d'écran via
 * le `sr-only`, et affiché au survol via `title`.
 */
export function InfoHint({ text }: { text: string }) {
  return (
    <span className="jv-scripts-info" title={text}>
      <InfoIcon aria-hidden />
      <span className="sr-only">{text}</span>
    </span>
  );
}
