/**
 * ACTIVITÉ d'une créatrice — comptes, publications, dernier post.
 *
 * Module PUR à l'exécution (aucun import `_generated` autre que des TYPES, effacés
 * à la compilation), même patron que `convex/roles.ts` et
 * `convex/calendarStatus.ts` : la règle d'agrégation est testable sans base, et
 * `lib/creator-activity.test.ts` l'importe directement (A6 interdit à `convex/`
 * d'importer `lib/`, pas l'inverse — il n'y a donc PAS de réplique à maintenir).
 * L'écran (`CreatorDetailView`) en importe `EMPTY_ACTIVITY` : rien ici ne doit
 * tirer de code serveur dans le navigateur.
 *
 * ─── L'ACTIVITÉ TENUE (table `creatorActivity`) ─────────────────────────────
 * `listCreatorActivity` relisait TOUTES les missions du projet à chaque
 * ouverture de l'écran Créateurs, pour en tirer deux chiffres par créatrice.
 * Ces deux chiffres sont désormais tenus à l'écriture : toute écriture de
 * mission qui peut changer une date de publication, une créatrice ou un projet
 * passe par `insererMission` / `patcherMission` / `supprimerMission`, qui
 * ajustent la ligne de la créatrice. `lib/garde-ecritures-missions.test.ts`
 * refuse toute autre écriture de `assignments` qui toucherait ces champs.
 *
 * Invariant : une ligne PRÉSENTE est juste. Seul le remplissage
 * (`creators.remplirActiviteCreatrices`) en crée, d'un seul tenant (recalcul et
 * insertion dans la même transaction) ; une écriture de mission n'ajuste
 * qu'une ligne qui existe. Ligne absente ⇒ la lecture recalcule cette créatrice
 * depuis ses missions (`activiteTenue`) : la sortie est la même avant, pendant
 * et après le remplissage.
 *
 * ─── POURQUOI CES TROIS CHIFFRES, ET PAS D'AUTRES ───────────────────────────
 * L'écran Créateurs ne portait aucune information sur ce que font les gens : sa
 * seule colonne temporelle était « Ajouté le ». Ces trois-là répondent aux
 * questions qu'on se pose devant la liste — a-t-elle des comptes, publie-t-elle,
 * depuis combien de temps s'est-elle tue.
 *
 * ─── CE QUI NE VIENT PAS D'ICI ──────────────────────────────────────────────
 * Ni argent, ni cycle : les gains sont sous le droit `payments.manage` et se
 * lisent par `payments.leaderboard`. Mélanger les deux dans une seule fonction
 * ferait tomber l'écran entier pour un manager sans droit financier.
 */

import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { WithoutSystemFields } from "convex/server";

/** Une ligne `comptes`, réduite à ce que l'agrégation regarde. */
export type ActivityCompte = {
  creatorId?: string | null;
  status?: string | null;
};

/** Un `assignments`, réduit de même. `targets` porte les dates de publication. */
export type ActivityAssignment = {
  creatorId: string;
  publishedAt?: number | null;
  targets?: { publishedAt?: number | null }[] | null;
};

export type CreatorActivity = {
  /** Comptes NON archivés dont elle est propriétaire. */
  comptes: number;
  /** Posts effectivement publiés (une cible publiée = un post). */
  publications: number;
  /** Date du post le plus RÉCENT (ms), ou null si elle n'a jamais publié. */
  lastPostAt: number | null;
};

export const EMPTY_ACTIVITY: CreatorActivity = {
  comptes: 0,
  publications: 0,
  lastPostAt: null,
};

/**
 * Dates de publication d'UN assignment, une par post réellement publié.
 *
 * ⚠️ À ne pas confondre avec `calendarStatus.representativePostedAt`, qui rend
 * le MINIMUM et une seule valeur : lui répond « quand cette mission est-elle
 * passée en publiée » (le statut calendrier), celui-ci répond « combien de posts
 * et quand le dernier ». Le premier prend le min pour ne pas faire passer une
 * mission pour tardive à cause d'une cible confirmée après coup ; le second
 * prend le max, parce que « dernier post » veut dire dernier.
 *
 * Le legacy top-level `publishedAt` ne compte QUE si aucune cible n'est publiée
 * — sinon les fiches migrées compteraient leurs posts deux fois.
 */
export function publishedStamps(a: ActivityAssignment): number[] {
  const fromTargets = (a.targets ?? [])
    .map((t) => t.publishedAt)
    .filter((x): x is number => typeof x === "number");
  if (fromTargets.length > 0) return fromTargets;
  return typeof a.publishedAt === "number" ? [a.publishedAt] : [];
}

/**
 * Agrège comptes et assignments d'un projet en une activité PAR CRÉATRICE.
 *
 * Prend les listes ENTIÈRES du projet et les regroupe en un passage, plutôt
 * qu'une requête par créatrice : à dix-sept fiches la différence est invisible,
 * à deux cents elle ne l'est plus.
 *
 * Les créatrices sans aucune ligne sont ABSENTES de la Map — l'appelant décide
 * si « aucun compte » se rend « 0 » ou « — ». Renvoyer un zéro d'office ici
 * ferait disparaître la distinction.
 */
export function summarizeCreatorActivity(input: {
  comptes: ActivityCompte[];
  assignments: ActivityAssignment[];
}): Map<string, CreatorActivity> {
  const out = new Map<string, CreatorActivity>();
  const at = (id: string): CreatorActivity => {
    const found = out.get(id);
    if (found) return found;
    const fresh = { ...EMPTY_ACTIVITY };
    out.set(id, fresh);
    return fresh;
  };

  for (const c of input.comptes) {
    // Un compte SANS propriétaire est un compte interne de l'équipe : il
    // n'appartient à personne, il ne se compte chez personne.
    if (typeof c.creatorId !== "string" || c.creatorId === "") continue;
    // Un compte ARCHIVÉ est mort (y compris les comptes refusés, que
    // `refuseCompte` archive). Le compter gonflerait la colonne d'un travail
    // qui n'existe plus.
    if (c.status === "archived") continue;
    at(c.creatorId).comptes += 1;
  }

  for (const a of input.assignments) {
    const stamps = publishedStamps(a);
    if (stamps.length === 0) continue;
    const row = at(a.creatorId);
    row.publications += stamps.length;
    const dernier = Math.max(...stamps);
    if (row.lastPostAt === null || dernier > row.lastPostAt) {
      row.lastPostAt = dernier;
    }
  }

  return out;
}

// ═══ L'ACTIVITÉ TENUE ═══════════════════════════════════════════════════════

/** Les champs d'une mission dont dépend l'activité de sa créatrice. */
export type ChampActivite = "projectId" | "creatorId" | "publishedAt" | "targets";

/**
 * Un patch de mission qui ne touche AUCUN champ d'activité — le type à donner
 * aux helpers qui construisent un patch passé ensuite à `ctx.db.patch` (sans
 * quoi `Partial<Doc<"assignments">>` laisserait passer une date de publication
 * sans que l'activité suive).
 */
export type PatchMissionNeutre = Partial<
  Omit<WithoutSystemFields<Doc<"assignments">>, ChampActivite>
>;

/** Ce que l'activité retient d'une mission : où elle compte, et ses posts. */
type Empreinte = {
  projectId: Id<"projects">;
  creatorId: Id<"creators">;
  stamps: number[];
};

type Mission = Pick<Doc<"assignments">, ChampActivite>;
type Lecture = { db: QueryCtx["db"] };
type Ecriture = { db: MutationCtx["db"] };
export type ActiviteTenue = Pick<CreatorActivity, "publications" | "lastPostAt">;

function empreinte(a: Mission | null): Empreinte | null {
  if (!a) return null;
  return { projectId: a.projectId, creatorId: a.creatorId, stamps: publishedStamps(a) };
}

/** `a` moins `b`, en multiensembles (une date publiée deux fois compte deux fois). */
function moins(a: readonly number[], b: readonly number[]): number[] {
  const reste = new Map<number, number>();
  for (const x of b) reste.set(x, (reste.get(x) ?? 0) + 1);
  const out: number[] = [];
  for (const x of a) {
    const n = reste.get(x) ?? 0;
    if (n > 0) reste.set(x, n - 1);
    else out.push(x);
  }
  return out;
}

/**
 * La ligne après avoir retiré puis ajouté des posts — ou `null` quand on ne
 * peut pas le savoir sans tout relire : le post le plus récent est parti et
 * rien d'aussi récent n'est arrivé (le suivant est quelque part dans les
 * missions, pas dans la ligne).
 */
export function ajusterActivite(
  ligne: ActiviteTenue,
  retires: readonly number[],
  ajoutes: readonly number[],
): ActiviteTenue | null {
  const publications = ligne.publications + ajoutes.length - retires.length;
  if (publications < 0) return null;
  const plusRecentAjoute = ajoutes.length > 0 ? Math.max(...ajoutes) : null;
  const dernier = ligne.lastPostAt;
  const perdLeDernier = retires.some((s) => dernier === null || s >= dernier);
  if (perdLeDernier) {
    if (dernier === null || plusRecentAjoute === null || plusRecentAjoute < dernier) return null;
    return { publications, lastPostAt: plusRecentAjoute };
  }
  if (plusRecentAjoute === null) return { publications, lastPostAt: dernier };
  return {
    publications,
    lastPostAt: dernier === null || plusRecentAjoute > dernier ? plusRecentAjoute : dernier,
  };
}

/** La ligne tenue d'une créatrice dans un projet, s'il y en a une. */
export function ligneActivite(
  ctx: Lecture,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
): Promise<Doc<"creatorActivity"> | null> {
  return ctx.db
    .query("creatorActivity")
    .withIndex("by_project_creator", (q) =>
      q.eq("projectId", projectId).eq("creatorId", creatorId),
    )
    .first();
}

/**
 * L'activité d'une créatrice recalculée depuis SES missions du projet — la
 * même règle que `summarizeCreatorActivity` sur tout le projet, bornée à elle.
 */
export async function recalculerActivite(
  ctx: Lecture,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
): Promise<ActiviteTenue> {
  const missions = await ctx.db
    .query("assignments")
    .withIndex("by_creator", (q) => q.eq("creatorId", creatorId))
    .collect();
  const a = summarizeCreatorActivity({
    comptes: [],
    assignments: missions.filter((m) => m.projectId === projectId),
  }).get(creatorId);
  return { publications: a?.publications ?? 0, lastPostAt: a?.lastPostAt ?? null };
}

/** Lecture : la ligne tenue si elle existe, sinon le recalcul (repli). */
export async function activiteTenue(
  ctx: Lecture,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
  ligne: Doc<"creatorActivity"> | undefined,
): Promise<ActiviteTenue> {
  if (ligne) return { publications: ligne.publications, lastPostAt: ligne.lastPostAt };
  return recalculerActivite(ctx, projectId, creatorId);
}

async function ajuster(
  ctx: Ecriture,
  cle: Empreinte,
  retires: readonly number[],
  ajoutes: readonly number[],
): Promise<void> {
  if (retires.length === 0 && ajoutes.length === 0) return;
  const ligne = await ligneActivite(ctx, cle.projectId, cle.creatorId);
  // Pas de ligne : rien à tenir. Le remplissage la créera d'un seul tenant, et
  // la lecture recalcule en attendant.
  if (!ligne) return;
  const suivante =
    ajusterActivite(ligne, retires, ajoutes) ??
    (await recalculerActivite(ctx, cle.projectId, cle.creatorId));
  if (
    suivante.publications !== ligne.publications ||
    suivante.lastPostAt !== ligne.lastPostAt
  ) {
    await ctx.db.patch(ligne._id, suivante);
  }
}

/**
 * Reporte sur les lignes tenues le passage d'une mission de `avant` à `apres`
 * (`null` = absente). À appeler APRÈS l'écriture : un recalcul doit voir la
 * mission telle qu'elle est désormais.
 */
async function suivre(ctx: Ecriture, avant: Empreinte | null, apres: Empreinte | null) {
  if (
    avant &&
    apres &&
    avant.projectId === apres.projectId &&
    avant.creatorId === apres.creatorId
  ) {
    await ajuster(ctx, avant, moins(avant.stamps, apres.stamps), moins(apres.stamps, avant.stamps));
    return;
  }
  if (avant) await ajuster(ctx, avant, avant.stamps, []);
  if (apres) await ajuster(ctx, apres, [], apres.stamps);
}

/** `ctx.db.insert("assignments", …)`, l'activité de la créatrice suivant. */
export async function insererMission(
  ctx: Ecriture,
  valeur: WithoutSystemFields<Doc<"assignments">>,
): Promise<Id<"assignments">> {
  const id = await ctx.db.insert("assignments", valeur);
  await suivre(ctx, null, empreinte(valeur));
  return id;
}

/**
 * `ctx.db.patch` d'une mission, l'activité de la créatrice suivant. Relit la
 * mission avant d'écrire (un document) : c'est ce qui rend l'ajustement juste
 * quel que soit ce que l'appelant a lu, et quand.
 */
export async function patcherMission(
  ctx: Ecriture,
  id: Id<"assignments">,
  patch: Partial<WithoutSystemFields<Doc<"assignments">>>,
): Promise<void> {
  const avant = await ctx.db.get(id);
  await ctx.db.patch(id, patch);
  if (!avant) return;
  await suivre(ctx, empreinte(avant), empreinte({ ...avant, ...patch }));
}

/** `ctx.db.delete` d'une mission, l'activité de la créatrice suivant. */
export async function supprimerMission(
  ctx: Ecriture,
  id: Id<"assignments">,
): Promise<void> {
  const avant = await ctx.db.get(id);
  await ctx.db.delete(id);
  await suivre(ctx, empreinte(avant), null);
}

/**
 * REMPLISSAGE d'une fiche : pose sa ligne, recalcul et insertion dans la même
 * transaction — donc juste. Idempotent : une ligne déjà là est déjà juste (elle
 * est tenue depuis qu'elle existe) et n'est pas relue, sauf `recalculer`, qui
 * la compare au recalcul et la corrige (contrôle, ou réparation après une
 * retouche de mission faite hors du code, depuis le tableau de bord Convex).
 * Rend ce qui a été écrit.
 */
export async function remplirActivite(
  ctx: Ecriture,
  fiche: Pick<Doc<"creators">, "_id" | "_creationTime" | "projectId">,
  opts: { recalculer?: boolean } = {},
): Promise<"posee" | "corrigee" | null> {
  const ligne = await ligneActivite(ctx, fiche.projectId, fiche._id);
  if (ligne && !opts.recalculer) return null;
  const activite = await recalculerActivite(ctx, fiche.projectId, fiche._id);
  if (ligne) {
    if (
      ligne.publications === activite.publications &&
      ligne.lastPostAt === activite.lastPostAt
    ) {
      return null;
    }
    await ctx.db.patch(ligne._id, activite);
    return "corrigee";
  }
  await ctx.db.insert("creatorActivity", {
    projectId: fiche.projectId,
    creatorId: fiche._id,
    ...activite,
    remplissage: fiche._creationTime,
  });
  return "posee";
}

/**
 * Une fiche SUPPRIMÉE : sa ligne part avec. Sans quoi chaque ouverture de
 * l'écran Créateurs la relirait pour rien (une démo remise à zéro en laisserait
 * une par fiche à chaque fois). À appeler partout où une fiche est supprimée —
 * `lib/garde-ecritures-missions.test.ts` le vérifie.
 */
export async function oublierActivite(
  ctx: Ecriture,
  projectId: Id<"projects">,
  creatorId: Id<"creators">,
): Promise<void> {
  const ligne = await ligneActivite(ctx, projectId, creatorId);
  if (ligne) await ctx.db.delete(ligne._id);
}

/** Où reprendre le remplissage : la fiche la plus récente déjà remplie. */
export async function curseurRemplissage(ctx: Lecture): Promise<number> {
  const derniere = await ctx.db
    .query("creatorActivity")
    .withIndex("by_remplissage")
    .order("desc")
    .first();
  return derniere?.remplissage ?? 0;
}
