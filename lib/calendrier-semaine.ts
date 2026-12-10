/**
 * VUE SEMAINE du calendrier de publication (page Assignments) — maquette
 * « piste A » validée par le fondateur le 10/12/2026 : « il faudrait qu'on ait
 * une hiérarchie entre les jours passés et le jour en cours… le jour passé doit
 * être plus petit, on doit pouvoir scroller dans les missions alors que le jour
 * en grand non ».
 *
 * Trois temps, trois traitements :
 *   - un jour PASSÉ est un bilan : colonne étroite qui défile, ce qui a mal
 *     tourné d'abord (manqué, puis publié hors date) ;
 *   - AUJOURD'HUI est le geste du jour : grande colonne qui ne défile jamais ;
 *   - un jour À VENIR est un planning : colonne intermédiaire, « N prévus ».
 *
 * Ce module ne porte que des règles PURES (jours de la semaine, rang d'un post,
 * bilan d'un jour, hauteur de la rangée) : le composant les met en forme.
 */
import { addDays, format, startOfWeek } from "date-fns";
import type { TeinteCalendrier } from "./calendrier-teinte";

/** Le temps d'un jour par rapport à aujourd'hui. */
export type GenreJour = "passe" | "aujourdhui" | "avenir";

/** Ce que la vue semaine lit d'un post (sous-ensemble du `Planifie` du composant). */
export interface PostSemaine {
  teinte: TeinteCalendrier;
  /** Écart signé en jours d'un post publié hors date ; `null` sinon. */
  decalage: number | null;
  /** Publié (au moins une fois) ? */
  publie: boolean;
  /** Compte géré : c'est l'équipe qui publie. */
  gere: boolean;
}

/** Clé de jour `aaaa-mm-jj` d'une date locale — la même que la grille du mois. */
export function cleJour(d: Date): string {
  // i18n-exempt: masque date-fns, pas du texte
  return format(d, "yyyy-MM-dd");
}

/** Les sept jours (lundi → dimanche) de la semaine qui contient `ancre`. */
export function joursDeLaSemaine(ancre: Date): Date[] {
  const lundi = startOfWeek(ancre, { weekStartsOn: 1 });
  return Array.from({ length: 7 }, (_, i) => addDays(lundi, i));
}

/** Passé, aujourd'hui ou à venir — comparaison de clés `aaaa-mm-jj`. */
export function genreDuJour(cle: string, cleAujourdhui: string): GenreJour {
  if (cle === cleAujourdhui) return "aujourdhui";
  return cle < cleAujourdhui ? "passe" : "avenir";
}

/**
 * Rang d'un post dans un jour PASSÉ : ce qui a mal tourné remonte en tête.
 * 0 = manqué, 1 = publié hors date, 2 = le reste (à l'heure).
 */
export function rangProbleme(p: Pick<PostSemaine, "teinte" | "decalage">): 0 | 1 | 2 {
  if (p.teinte === "ko") return 0;
  if (p.decalage !== null) return 1;
  return 2;
}

/**
 * Les posts d'un jour passé, problèmes en tête. Tri STABLE : à rang égal,
 * l'ordre reçu (la chronologie de la journée) est gardé.
 */
export function trierProblemesEnTete<T extends Pick<PostSemaine, "teinte" | "decalage">>(
  items: readonly T[],
): T[] {
  return items
    .map((p, i) => ({ p, i, r: rangProbleme(p) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.p);
}

/** Ce que dit l'en-tête d'un jour compact. */
export type VerdictJour = "manque" | "horsDate" | "aLHeure" | "prevu" | "vide";

export interface BilanJour {
  total: number;
  /** Publiés le jour prévu. */
  aLHeure: number;
  /** Publiés un autre jour (en avance ou en retard). */
  horsDate: number;
  manques: number;
  /** Prévus aujourd'hui, pas encore publiés. */
  aPublier: number;
  /** Prévus un jour à venir. */
  prevus: number;
  /** Posts que l'équipe publie elle-même (comptes gérés). */
  parToi: number;
  verdict: VerdictJour;
}

/**
 * Bilan d'un jour : les chiffres de la barre et LA ligne de l'en-tête.
 * Jour passé : « N manqués » s'il y en a, sinon « N hors date », sinon « à
 * publier » s'il reste des posts en attente, sinon « À l'heure ». Jour à
 * venir : « prévu ». Aucun post : « vide ».
 */
export function bilanDuJour(items: readonly PostSemaine[], genre: GenreJour): BilanJour {
  const b = { total: items.length, aLHeure: 0, horsDate: 0, manques: 0, aPublier: 0, prevus: 0, parToi: 0 };
  for (const p of items) {
    if (p.gere) b.parToi++;
    if (p.teinte === "ko") b.manques++;
    else if (p.teinte === "ok") {
      if (p.decalage !== null) b.horsDate++;
      else b.aLHeure++;
    } else if (p.teinte === "due") b.aPublier++;
    else b.prevus++;
  }
  let verdict: VerdictJour;
  if (b.total === 0) verdict = "vide";
  else if (genre === "avenir") verdict = "prevu";
  else if (b.manques > 0) verdict = "manque";
  else if (b.horsDate > 0) verdict = "horsDate";
  // Un jour passé dont des posts attendent encore (créateur dans un fuseau en
  // retard sur Paris) : ni « à l'heure » ni manqué — encore à publier.
  else if (b.aPublier + b.prevus > 0) verdict = "prevu";
  else verdict = "aLHeure";
  return { ...b, verdict };
}

// Mesures de la maquette : une ligne compacte fait 30 px, 4 px d'écart ; la
// colonne a 8 px de marge, 2 px de bordure, un en-tête de 84 px suivi de 10 px.
const LIGNE = 30;
const ECART = 4;
const CHROME = 2 * 8 + 2 + 84 + 10;
/** Hauteur d'une semaine chargée : au-delà, les colonnes compactes défilent. */
export const HAUTEUR_RANGEE_MAX = 620;
/** Plancher : une semaine filtrée sur une personne reste lisible, pas tassée. */
export const HAUTEUR_RANGEE_MIN = 380;

/**
 * Hauteur MINIMALE de la rangée de la semaine, d'après la colonne compacte la
 * plus remplie : juste ce qu'il faut pour tout montrer, entre 380 et 620 px.
 * La colonne « aujourd'hui » ne défile jamais : si elle demande plus, la
 * rangée grandit avec elle (c'est le CSS qui le fait, pas ce calcul).
 */
export function hauteurMinRangee(postsMaxDansUnJourCompact: number): number {
  const n = Math.max(0, postsMaxDansUnJourCompact);
  const utile = CHROME + n * LIGNE + Math.max(0, n - 1) * ECART;
  return Math.min(HAUTEUR_RANGEE_MAX, Math.max(HAUTEUR_RANGEE_MIN, utile));
}

/**
 * Le prochain jour (strictement après `apres`) qui a au moins un post, parmi
 * des clés `aaaa-mm-jj` — pour « Rien à publier aujourd'hui · Voir vendredi ».
 */
export function prochainJourAvecPosts(cles: Iterable<string>, apres: string): string | null {
  let best: string | null = null;
  for (const k of cles) {
    if (k <= apres) continue;
    if (best === null || k.localeCompare(best) < 0) best = k;
  }
  return best;
}
