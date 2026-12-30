/**
 * REPRENDRE LES COMPTES D'UN AUTRE PROJET — une même personne travaille sur
 * plusieurs projets avec les mêmes comptes sociaux ; l'admin les pose sur le
 * projet courant sans qu'elle ait à les déclarer une deuxième fois.
 *
 * Un compte appartient à UN projet (`comptes.projectId`) : le reprendre en crée
 * donc un second, indépendant. Son historique (publications, vues, paie) reste
 * sur le projet d'origine, et l'original n'est jamais modifié.
 *
 * QUI EST LA MÊME PERSONNE : deux fiches `creators` reliées au même `userId`,
 * jamais un nom ou un e-mail qui se ressemblent. Une fiche encore invitée (sans
 * `userId`) n'a donc rien à reprendre.
 *
 * DROITS : « Comptes » sur le projet courant (la garde), ET sur le projet
 * d'origine, périmètre de créateurs compris. Un admin qui n'a pas la main
 * là-bas n'y voit aucun compte, et ne peut pas en reprendre un par son id.
 */
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { comptePerfKey, declareCompteCore, normalizeHandle } from "./comptes";
import { effectiveStatus } from "./compteStatut";
import { isInCreatorScope } from "./creatorScope";
import { activateCreatorOnAccountValidated } from "./creatorActivation";
import { ERR, err } from "./errorCodes";
import {
  creatorScopeFor,
  hasPermission,
  permissionMutation,
  permissionQuery,
  requireCreatorInScope,
} from "./functions";
import { effectiveTargetDays, warmupTargetDaysOf } from "./warmup";

type Ctx = QueryCtx | MutationCtx;

/** Un compte = son @ (sans casse) sur UNE plateforme, d'un projet à l'autre. */
const cleDuCompte = (c: Pick<Doc<"comptes">, "handle" | "plateforme">) =>
  comptePerfKey(normalizeHandle(c.handle), c.plateforme);

/** L'appelant a-t-il la main sur les comptes de CETTE fiche, dans SON projet ? */
async function peutReprendreDepuis(
  ctx: Ctx,
  userId: Id<"users">,
  fiche: Doc<"creators">,
): Promise<boolean> {
  if (!(await hasPermission(ctx, userId, fiche.projectId, "accounts.manage"))) return false;
  return isInCreatorScope(await creatorScopeFor(ctx, userId, fiche.projectId), fiche._id);
}

/** Les comptes déjà sur le projet, quel que soit leur propriétaire. */
async function clesDuProjet(ctx: Ctx, projectId: Id<"projects">): Promise<Set<string>> {
  const comptes = await ctx.db
    .query("comptes")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  return new Set(comptes.map(cleDuCompte));
}

/**
 * Les comptes que ce créateur a sur d'autres projets et pas encore sur celui-ci,
 * rangés par projet. Les archivés n'y sont pas. Un même compte présent sur deux
 * autres projets sort sous les deux, avec la même `cle`.
 */
export const listComptesAutresProjets = permissionQuery("accounts.manage")({
  args: { creatorId: v.id("creators") },
  handler: async (ctx, { creatorId }) => {
    const creator = await ctx.db.get(creatorId);
    if (!creator || creator.projectId !== ctx.projectId || !creator.userId) return [];
    // Hors périmètre : liste vide, comme `listCreatorAvailableComptes`.
    const scope = await creatorScopeFor(ctx, ctx.userId, ctx.projectId);
    if (!isInCreatorScope(scope, creatorId)) return [];

    const personne = creator.userId;
    const fiches = await ctx.db
      .query("creators")
      .withIndex("by_user", (q) => q.eq("userId", personne))
      .collect();
    const sources: { projet: Doc<"projects">; comptes: Doc<"comptes">[] }[] = [];
    for (const fiche of fiches) {
      if (fiche.projectId === ctx.projectId) continue;
      if (!(await peutReprendreDepuis(ctx, ctx.userId, fiche))) continue;
      const projet = await ctx.db.get(fiche.projectId);
      if (!projet) continue;
      const comptes = await ctx.db
        .query("comptes")
        .withIndex("by_project_creator", (q) =>
          q.eq("projectId", fiche.projectId).eq("creatorId", fiche._id),
        )
        .collect();
      sources.push({ projet, comptes: comptes.filter((c) => effectiveStatus(c) !== "archived") });
    }
    if (sources.every((s) => s.comptes.length === 0)) return [];

    const dejaLa = await clesDuProjet(ctx, ctx.projectId);
    return sources
      .map(({ projet, comptes }) => {
        const jours = warmupTargetDaysOf(projet);
        return {
          projectId: projet._id,
          projet: projet.name,
          comptes: comptes
            .filter((c) => !dejaLa.has(cleDuCompte(c)))
            .map((c) => ({
              _id: c._id,
              cle: cleDuCompte(c),
              handle: c.handle,
              plateforme: c.plateforme,
              managedByAdmin: c.managedByAdmin === true,
              // De quoi afficher son statut LÀ-BAS (cf StatutCompte).
              status: effectiveStatus(c),
              warmupStartedAt: c.warmupStartedAt,
              warmupProtocol: { dailyChecks: c.warmupProtocol?.dailyChecks ?? [] },
              targetDays: effectiveTargetDays(c, jours),
            }))
            .sort(
              (a, b) =>
                a.plateforme.localeCompare(b.plateforme) ||
                a.handle.localeCompare(b.handle, "fr", { sensitivity: "base" }),
            ),
        };
      })
      .filter((s) => s.comptes.length > 0)
      .sort((a, b) => a.projet.localeCompare(b.projet, "fr", { sensitivity: "base" }));
  },
});

/**
 * Pose ces comptes sur le projet courant, au nom de ce créateur. Tout passe, ou
 * rien : un seul compte refusé annule l'ajout.
 *
 * `actif` : les comptes tournent déjà ailleurs, l'admin les met en service tout
 * de suite. Sinon ils arrivent en warmup, comme un compte que le créateur vient
 * de déclarer, au barème de CE projet.
 *
 * REPRIS : le @, le lien, le pays visé, qui tient le compte (le créateur ou
 * l'équipe : c'est le même téléphone d'un projet à l'autre), et l'identité
 * apprise par les relevés, qui protège des posts d'un autre dès le premier jour.
 * PAS REPRIS : notes, bio, mots-clés, gestionnaire, propres à chaque projet ; ni
 * la photo, dont le fichier est effacé avec le compte qui la porte (le prochain
 * relevé la rapporte).
 */
export const reprendreComptes = permissionMutation("accounts.manage")({
  args: {
    creatorId: v.id("creators"),
    compteIds: v.array(v.id("comptes")),
    actif: v.boolean(),
  },
  handler: async (ctx, { creatorId, compteIds, actif }): Promise<{ ajoutes: number }> => {
    const creator = await ctx.db.get(creatorId);
    if (!creator || creator.projectId !== ctx.projectId) {
      throw err(ERR.CREATOR_NOT_IN_PROJECT, "Créateur introuvable dans le projet.");
    }
    await requireCreatorInScope(ctx, ctx.userId, ctx.projectId, creator._id);

    const now = Date.now();
    const prises = await clesDuProjet(ctx, ctx.projectId);
    for (const id of compteIds) {
      const source = await ctx.db.get(id);
      const fiche = source?.creatorId ? await ctx.db.get(source.creatorId) : null;
      // Un seul message pour tous ces refus : dire lequel apprendrait à
      // l'appelant qu'un compte existe sur un projet qu'il ne voit pas.
      if (
        !source ||
        !fiche ||
        source.projectId === ctx.projectId ||
        fiche.projectId !== source.projectId ||
        creator.userId === undefined ||
        fiche.userId !== creator.userId ||
        effectiveStatus(source) === "archived" ||
        !(await peutReprendreDepuis(ctx, ctx.userId, fiche))
      ) {
        throw err(ERR.ACCOUNT_NOT_FOUND, "Compte introuvable.");
      }
      const cle = cleDuCompte(source);
      if (prises.has(cle)) {
        throw err(
          ERR.ACCOUNT_ALREADY_EXISTS,
          `Le compte ${source.handle} existe déjà sur ${source.plateforme}.`,
          { handle: source.handle, platform: source.plateforme },
        );
      }
      prises.add(cle);

      // Le document d'une déclaration, puis ce que l'autre projet sait déjà : un
      // compte repris reste de la même forme qu'un compte déclaré puis validé.
      const nouveau = await declareCompteCore(
        ctx,
        ctx.projectId,
        { plateforme: source.plateforme, handle: source.handle, url: source.url },
        { creatorId: creator._id, managedByAdmin: source.managedByAdmin },
      );
      await ctx.db.patch(nouveau, {
        targetCountry: source.targetCountry,
        targetCountrySource: source.targetCountrySource,
        instagramOwnerIds: source.instagramOwnerIds,
        tiktokOwnerIds: source.tiktokOwnerIds,
        ...(actif
          ? {
              status: "actif" as const,
              actif: true,
              warmupStartedAt: undefined,
              // Ancre de phase d'un clippeur : l'âge RÉEL du compte, pas la date
              // de reprise, qui le remettrait en chauffe.
              validatedAt: source.validatedAt ?? now,
            }
          : {}),
      });
    }
    if (actif && compteIds.length > 0) {
      await activateCreatorOnAccountValidated(ctx, creator._id, now);
    }
    return { ajoutes: compteIds.length };
  },
});
