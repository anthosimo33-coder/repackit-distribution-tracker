import {
  campaignTitle,
  effectiveCampaignCountry,
} from "../convex/scriptCampaignCountry";
import { SUPPORTED_COUNTRIES } from "../convex/countries";

/**
 * ÉCRAN SCRIPTS, CLASSÉ PAR PAYS — la logique de la page, sans React.
 *
 * Trois filtres, chacun à choix UNIQUE et tenu dans l'URL :
 *   ?pays=FR      un pays (code ISO) ; ?pays=aucun = « Sans pays » ; absent = tous ;
 *   ?tunnel=tofu  l'étage du tunnel (funnelStage) ; absent = tout le tunnel ;
 *   ?q=muet       une recherche dans les titres.
 *
 * Choix unique parce qu'on regarde UN marché à la fois : qui veut les scripts
 * US ne veut pas les voir mêlés aux espagnols.
 */

/** Valeur d'URL de la pastille « Sans pays ». */
export const PAYS_SANS = "aucun";

export type Tunnel = "tofu" | "bofu";

/** `null` = tous les pays ; `{ code: null }` = les campagnes sans pays. */
export type FiltrePays = null | { code: string | null };

export type Filtres = { pays: FiltrePays; tunnel: Tunnel | null; q: string };

const CODES: ReadonlySet<string> = new Set(SUPPORTED_COUNTRIES);

/** Filtres lus dans l'URL ; une valeur inconnue vaut « pas de filtre ». */
export function lireFiltres(get: (cle: string) => string | null): Filtres {
  const brut = (get("pays") ?? "").trim();
  let pays: FiltrePays = null;
  if (brut.toLowerCase() === PAYS_SANS) pays = { code: null };
  else if (CODES.has(brut.toUpperCase())) pays = { code: brut.toUpperCase() };
  const t = get("tunnel");
  const tunnel: Tunnel | null = t === "tofu" || t === "bofu" ? t : null;
  return { pays, tunnel, q: get("q") ?? "" };
}

/** Chaîne de requête des filtres (sans « ? »), vide quand aucun n'est posé. */
export function ecrireFiltres(f: Filtres): string {
  const p = new URLSearchParams();
  if (f.pays) p.set("pays", f.pays.code ?? PAYS_SANS);
  if (f.tunnel) p.set("tunnel", f.tunnel);
  if (f.q.trim() !== "") p.set("q", f.q);
  return p.toString();
}

/** Minuscules, sans accents : « Réaction » se trouve en tapant « reaction ». */
export function normaliser(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/**
 * Le titre découpé autour de la recherche, pour la surligner. La comparaison
 * se fait caractère par caractère sur la forme normalisée, pour que les
 * positions retombent sur le titre d'origine (accents compris).
 */
export function decouper(
  titre: string,
  q: string,
): Array<{ texte: string; marque: boolean }> {
  const aiguille = normaliser(q.trim());
  if (aiguille === "") return [{ texte: titre, marque: false }];
  const chars = [...titre];
  const norm = chars.map((c) => normaliser(c));
  const morceaux: Array<{ texte: string; marque: boolean }> = [];
  let i = 0;
  let debut = 0;
  while (i < chars.length) {
    // Tente une correspondance qui commence au caractère i.
    let acc = "";
    let j = i;
    while (j < chars.length && acc.length < aiguille.length) acc += norm[j++];
    if (acc === aiguille) {
      if (debut < i) morceaux.push({ texte: chars.slice(debut, i).join(""), marque: false });
      morceaux.push({ texte: chars.slice(i, j).join(""), marque: true });
      i = j;
      debut = j;
    } else {
      i++;
    }
  }
  if (debut < chars.length) morceaux.push({ texte: chars.slice(debut).join(""), marque: false });
  return morceaux;
}

export type CampagneEntree = {
  name: string;
  country?: string | null;
  status: "active" | "archived";
  funnelStage?: Tunnel;
};

export type Ligne<C> = { campagne: C; pays: string | null; titre: string };

/** Chaque campagne avec son pays effectif et son titre affiché, triées par titre. */
export function lignesDe<C extends CampagneEntree>(
  campagnes: readonly C[],
  locale: string,
): Ligne<C>[] {
  return campagnes
    .map((c) => {
      const { country } = effectiveCampaignCountry(c);
      return { campagne: c, pays: country, titre: campaignTitle(c.name, country) };
    })
    .sort((a, b) => a.titre.localeCompare(b.titre, locale, { sensitivity: "base" }));
}

export type CompteParPays = { code: string | null; n: number };

export type VueScripts<C> = {
  /** Pastilles de pays, dans l'ordre d'affichage (hors « Tous les pays »). */
  pastilles: CompteParPays[];
  /** Campagnes actives de tous les pays, après tunnel et recherche. */
  totalActives: number;
  /** Les actives à montrer, par pays (un seul groupe quand un pays est choisi). */
  groupes: Array<{ code: string | null; lignes: Ligne<C>[] }>;
  actives: Ligne<C>[];
  archivees: Ligne<C>[];
  /** Avec une recherche dans un pays : ce qu'elle trouve dans les autres. */
  ailleurs: { total: number; parPays: CompteParPays[] };
};

export function vueScripts<C extends CampagneEntree>(
  lignes: readonly Ligne<C>[],
  f: Filtres,
  nomPays: (code: string) => string,
): VueScripts<C> {
  const aiguille = normaliser(f.q.trim());
  const passe = (l: Ligne<C>) =>
    (f.tunnel === null || l.campagne.funnelStage === f.tunnel) &&
    (aiguille === "" || normaliser(l.titre).includes(aiguille));
  const memePays = (l: Ligne<C>) => f.pays === null || l.pays === f.pays.code;

  const actives = lignes.filter((l) => l.campagne.status !== "archived");
  const filtrees = actives.filter(passe);

  const compter = (ls: readonly Ligne<C>[]) => {
    const m = new Map<string | null, number>();
    for (const l of ls) m.set(l.pays, (m.get(l.pays) ?? 0) + 1);
    return m;
  };
  // Ordre : du plus fourni au moins, à égalité par nom ; « Sans pays » en dernier.
  const ordre = (n: Map<string | null, number>) => (a: string | null, b: string | null) => {
    if (a === null || b === null) return a === null ? (b === null ? 0 : 1) : -1;
    return (n.get(b) ?? 0) - (n.get(a) ?? 0) || nomPays(a).localeCompare(nomPays(b));
  };

  // PASTILLES. Leur ORDRE suit les comptes SANS recherche ni tunnel : elles ne
  // bougent pas pendant la frappe, seuls leurs nombres changent. Un pays qui n'a
  // que des archives garde sa pastille (à 0) pour retrouver ses archives.
  const n0 = compter(actives);
  const n = compter(filtrees);
  const presents = new Set(lignes.map((l) => l.pays));
  if (f.pays) presents.add(f.pays.code);
  const codes = [...presents].filter((c): c is string => c !== null);
  const avec = codes.filter((c) => (n0.get(c) ?? 0) > 0).sort(ordre(n0));
  const sans = codes
    .filter((c) => (n0.get(c) ?? 0) === 0)
    .sort((a, b) => nomPays(a).localeCompare(nomPays(b)));
  const pastilles: CompteParPays[] = [...avec, ...sans].map((code) => ({
    code,
    n: n.get(code) ?? 0,
  }));
  if (presents.has(null)) pastilles.push({ code: null, n: n.get(null) ?? 0 });

  const choisies = filtrees.filter(memePays);
  const groupes =
    f.pays === null
      ? [...n.keys()]
          .sort(ordre(n))
          .map((code) => ({ code, lignes: choisies.filter((l) => l.pays === code) }))
      : [{ code: f.pays.code, lignes: choisies }];

  const archivees = lignes.filter(
    (l) => l.campagne.status === "archived" && memePays(l) && passe(l),
  );

  const autres = f.pays !== null && aiguille !== "" ? filtrees.filter((l) => !memePays(l)) : [];
  const na = compter(autres);
  const ailleurs = {
    total: autres.length,
    parPays: [...na.keys()].sort(ordre(na)).map((code) => ({ code, n: na.get(code) ?? 0 })),
  };

  return {
    pastilles,
    totalActives: filtrees.length,
    groupes,
    actives: choisies,
    archivees,
    ailleurs,
  };
}
