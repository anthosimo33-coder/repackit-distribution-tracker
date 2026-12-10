import {
  authedQuery,
  e2eMutation,
  permissionMutation,
  permissionQuery,
  publicQuery,
  requireProjectAccess,
  superadminMutation,
} from "./functions";
import { internalMutation } from "./_generated/server";
import { portalRoleOf, rolesOf, teamRoleOf } from "./roles";
import {
  PERMISSION_ID_LITERALS,
  grantedPermissions,
  type PermissionId,
} from "./permissions";
import { normalizeRef } from "./conversionAttribution";
import {
  cleanWarmupKeywordLists,
  effectiveTargetDays,
  effectiveWarmupKeywords,
  isAccountAvailable,
  warmupTargetDaysOf,
} from "./warmup";
import { countryValidator } from "./countries";
import type { PlateformeKey } from "./platforms";
import { effectiveStatus } from "./compteStatut";
import {
  accountValidationModeOf,
  isStrictAccountValidation,
} from "./accountValidation";
import { isScriptZonesEnabled } from "./scriptZonesSetting";
import {
  isFileDropEnabled,
  parseDriveFolderId,
  resolveDriveRootFolder,
} from "./fileDrop";
import {
  COMBO_COOLDOWN_DAYS_FALLBACK,
  COMBO_COOLDOWN_DAYS_MAX,
  COMBO_COOLDOWN_DAYS_MIN,
  assertValidComboCooldownDays,
  comboCooldownDaysOf,
} from "./comboCooldown";
import { ConvexError, v } from "convex/values";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { normalizeCurrency } from "./payCurrency";
import {
  collectedCurrencies,
  payCurrencyEngagement,
  pricingCurrenciesOf,
} from "./creatorPayCurrency";
import {
  applyFxChange,
  fxRefusalMessage,
  unconvertiblePricingCurrency,
} from "./fxRatesMath";
import type { Doc, Id } from "./_generated/dataModel";
import { ERR, convexErrorText, err } from "./errorCodes";
import { RESERVED_SLUGS, normalizeProjectSlug } from "./projectLifecycleRules";

/**
 * P2 Multi-tenant — résolution du projet courant.
 *
 * Le slug du projet historique (cible du backfill). Réutilisé comme fallback
 * pour un superadmin qui n'aurait aucun membership explicite.
 */
export const REPACKIT_SLUG = "repackit";

/**
 * Slug du projet Snytch — la SEULE app concernée par le dépôt de fichiers
 * créateur (Google Drive, cf convex/snytchDrive.ts). Réplique A6 de
 * lib/snytch-drive.SNYTCH_SLUG (convex/ ne peut pas importer lib/).
 */
export const SNYTCH_SLUG = "snytch";

export async function getProjectBySlug(
  ctx: QueryCtx,
  slug: string,
): Promise<Doc<"projects"> | null> {
  return await ctx.db
    .query("projects")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .first();
}

/**
 * Le projet qui a PORTÉ cette adresse avant d'en changer (cf
 * `projectLifecycle.updateProject`) : ses liens déjà partagés doivent mener à
 * la nouvelle. Lu seulement quand l'adresse exacte n'existe pas — le chemin
 * d'un vieux lien, pas celui de chaque écran. Pas d'index sur un tableau : on
 * parcourt les projets, une poignée.
 */
export async function getProjectByPreviousSlug(
  ctx: QueryCtx,
  slug: string,
): Promise<Doc<"projects"> | null> {
  const projects = await ctx.db.query("projects").collect();
  return projects.find((p) => p.previousSlugs?.includes(slug) ?? false) ?? null;
}

/**
 * L'adresse est-elle déjà prise — portée aujourd'hui OU naguère par un autre
 * projet ? Une ancienne adresse reste réservée à son projet : la donner à un
 * autre détournerait ses liens déjà partagés.
 */
export async function isSlugTaken(
  ctx: QueryCtx,
  slug: string,
  exceptProjectId?: Id<"projects">,
): Promise<boolean> {
  const projects = await ctx.db.query("projects").collect();
  return projects.some(
    (p) =>
      p._id !== exceptProjectId &&
      (p.slug === slug || (p.previousSlugs?.includes(slug) ?? false)),
  );
}

/**
 * Régime de VALIDATION DES COMPTES du projet est-il strict ? SEUL point d'entrée
 * serveur du régime (cf convex/accountValidation.ts) : attribution
 * (validateTargets, listes de comptes disponibles), publication
 * (confirmPublicationCore), portail et onboarding le lisent tous ici — c'est ce
 * qui les garde d'accord. Projet introuvable → souple (comme avant).
 */
export async function isStrictAccountValidationFor(
  ctx: QueryCtx,
  projectId: Id<"projects">,
): Promise<boolean> {
  return isStrictAccountValidation(await ctx.db.get(projectId));
}

/**
 * Le projet d'id `projectId` est-il Snytch ? Ne sert plus qu'aux écrans encore
 * réservés à Snytch (vidéos de la créatrice) — JAMAIS au régime de validation
 * des comptes, qui passe par isStrictAccountValidationFor. Un projet
 * introuvable → false.
 */
export async function isSnytchProject(
  ctx: QueryCtx,
  projectId: Id<"projects">,
): Promise<boolean> {
  const project = await ctx.db.get(projectId);
  return project?.slug === SNYTCH_SLUG;
}

/**
 * Projet « courant » pour l'utilisateur connecté — consommé par le front pour
 * obtenir le projectId à passer à toutes les autres queries/mutations.
 *
 * ⚠️ TODO(P3) : provisoire en attendant le sélecteur de projet. Tant qu'un
 * user n'a qu'un seul projet, cette résolution suffit. Règle :
 *   - membership le plus récent (dernier _creationTime) si l'user en a — gère
 *     le cas e2e (user superadmin rattaché en plus à un projet e2e dédié créé
 *     après la migration : ce membership récent l'emporte) ;
 *   - sinon (superadmin sans membership) : fallback projet "repackit" ;
 *   - sinon : null (l'AppShell affiche un état vide).
 */
export const getCurrentProject = authedQuery({
  args: {},
  handler: async (ctx) => {
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
      .collect();

    if (memberships.length > 0) {
      const latest = memberships.reduce((a, b) =>
        b._creationTime > a._creationTime ? b : a,
      );
      const project = await ctx.db.get(latest.projectId);
      if (project) return project;
    }

    return await getProjectBySlug(ctx, REPACKIT_SLUG);
  },
});

/**
 * PROJECTION du document projet servie au CLIENT (app interne).
 *
 * `getProjectForCurrentUser` renvoyait le document COMPLET à tout membre — donc
 * aussi à un rôle de portail, qui a bien un membership. Le doc porte la
 * configuration interne du projet : `whop.companyId`, `notify.chatId`,
 * `posthog.posthogProjectId`, `fxRateToRevenue`, `defaultBonusPricingId`. Aucun
 * secret (les clés vivent en env, jamais en base — cf schema) mais aucune raison
 * de l'envoyer sur le téléphone d'un talent ou d'un clippeur externe.
 *
 * On aligne donc sur ce que fait DÉJÀ `creators.getMyCreatorProjects` : une liste
 * de champs EXPLICITE. Ces champs sont exactement ceux que l'UI consomme via
 * `useProject()` ; en ajouter un est une décision consciente, et tsc casse si un
 * écran lit un champ non projeté.
 */
export function projectForClient(p: Doc<"projects">) {
  return {
    _id: p._id,
    _creationTime: p._creationTime,
    slug: p.slug,
    name: p.name,
    accentColor: p.accentColor,
    logoUrl: p.logoUrl ?? null,
    payoutDay: p.payoutDay,
    payCurrency: p.payCurrency ?? null,
    sidebarLinks: p.sidebarLinks ?? null,
    status: p.status,
    // Décision RÉSOLUE (repli Snytch compris), jamais le champ brut : l'écran
    // « Mes fichiers » vu par l'admin en observation lit la même que le portail.
    fileDropEnabled: isFileDropEnabled(p),
    // Régime RÉSOLU (repli Snytch compris) : le tableau de bord n'annonce des
    // « warmups à valider » que là où la validation bloque vraiment.
    accountValidation: accountValidationModeOf(p),
    // Décision RÉSOLUE (repli Snytch compris) : l'éditeur de brique et l'aperçu
    // admin lisent la même que le serveur (assignments.splitScriptZones).
    scriptZonesEnabled: isScriptZonesEnabled(p),
    // Le menu ne propose « Compta » qu'aux projets reliés à Whop : sans grand
    // livre, l'écran n'aurait que des charges à montrer.
    whopConfigured: p.whop !== undefined,
  };
}

/**
 * P3 — résolution du projet par slug d'URL pour l'utilisateur courant. L'URL est
 * la source de vérité : le ProjectProvider lit `[projectSlug]` et appelle cette
 * query. Retour discriminé pour distinguer 404 (slug inexistant) et 403 (slug
 * existant mais pas d'accès) côté UI.
 */
export const getProjectForCurrentUser = authedQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    // Adresse quittée : le projet existe sous sa nouvelle adresse. On ne la
    // donne qu'à qui a accès au projet — les autres voient le même « accès
    // refusé » qu'à l'adresse actuelle.
    const exact = await getProjectBySlug(ctx, slug);
    const project = exact ?? (await getProjectByPreviousSlug(ctx, slug));
    if (project === null) return { status: "not_found" as const };
    const moved =
      exact === null ? { status: "moved" as const, slug: project.slug } : null;
    const user = await ctx.db.get(ctx.userId);
    if (user?.role === "superadmin") {
      if (moved) return moved;
      // P1 — superadmin n'est jamais un rôle de portail (accès admin implicite).
      return {
        status: "ok" as const,
        project: projectForClient(project),
        portalRole: null,
      };
    }
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_user_project", (q) =>
        q.eq("userId", ctx.userId).eq("projectId", project._id),
      )
      .first();
    if (membership === null) return { status: "forbidden" as const };
    if (moved) return moved;
    // Un rôle de PORTAIL (creator partenaire / talent / clippeur) a accès au projet
    // (membership) mais PAS à l'app interne : le ProjectProvider le renvoie vers SON
    // portail (lib/portal-path). On renvoie le rôle plutôt qu'un booléen — avec trois
    // portails, un `isCreator` ne dit plus où rediriger. La vraie barrière reste
    // serveur (gardes de bloc), ce champ n'est que du confort de routage.
    //
    // ⚠️ SEULEMENT SI ELLE N'A QUE ÇA. Une créatrice-manager porte un rôle de
    // portail ET un rôle d'équipe : renvoyée sur la foi du premier, elle serait
    // sortie de l'app interne à chaque navigation et ne pourrait JAMAIS faire son
    // travail de manager. Le champ répond donc « à renvoyer chez elle ? », pas
    // « a-t-elle un portail ? » — deux questions qui se confondaient tant qu'une
    // personne n'avait qu'un rôle.
    return {
      status: "ok" as const,
      project: projectForClient(project),
      portalRole:
        teamRoleOf(membership) === null ? portalRoleOf(membership) : null,
    };
  },
});

/**
 * PUBLIC (pré-session) — branding minimal d'UN SEUL projet, désigné par son
 * slug, pour la page de login brandée `/[slug]/login`. Le visiteur connaît
 * déjà ce slug (c'est le lien qu'on lui a donné) ; on ne lui révèle que le NOM
 * et l'ACCENT du projet pour l'habillage.
 *
 * ⚠️ ANTI-FUITE : ne renvoie JAMAIS la liste des projets ni aucune donnée
 * sensible — uniquement { name, accentColor } du projet du slug, ou null si le
 * slug est inconnu. Il n'existe aucun endpoint public listant les projets.
 */
export const getProjectBrandingBySlug = publicQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    // Un lien de connexion envoyé avant un changement d'adresse garde son
    // habillage. La page ne fait que pousser vers `/` après connexion : pas de
    // redirection à faire, et la nouvelle adresse n'est pas révélée.
    const project =
      (await getProjectBySlug(ctx, slug)) ??
      (await getProjectByPreviousSlug(ctx, slug));
    if (project === null) return null;
    return { name: project.name, accentColor: project.accentColor };
  },
});

/**
 * Renommage one-shot d'un projet par slug (interne, via `convex run`). Sert au
 * rebranding « RepackIt » → « RepackIt Creator » sans toucher au slug ni au
 * routing. Idempotent. Lancement prod :
 *   npx convex run projects:renameProjectBySlug '{"slug":"repackit","name":"RepackIt Creator"}' --prod
 */
export const renameProjectBySlug = internalMutation({
  args: { slug: v.string(), name: v.string() },
  handler: async (
    ctx,
    { slug, name },
  ): Promise<{ updated: boolean }> => {
    const project = await getProjectBySlug(ctx, slug);
    if (project === null) return { updated: false };
    await ctx.db.patch(project._id, { name });
    return { updated: true };
  },
});

/**
 * Configure les DEVISES d'un projet (interne, via `convex run`). Le produit en a
 * DEUX : la PAIE créatrices (`payCurrency`, ex. "usd") et le REVENU Whop (devise
 * de whopPayments, non réglée ici). `fxRateToRevenue` convertit la paie vers la
 * devise du revenu POUR LA SEULE marge (1 payCurrency = fxRateToRevenue revenu).
 * Patch partiel : champ omis → inchangé ; payCurrency:"" → retire (montants de
 * paie sans symbole) ; fxRateToRevenue:0 → retire (marge combinée non calculée).
 *   npx convex run projects:setProjectCurrencyBySlug '{"slug":"snytch","payCurrency":"usd","fxRateToRevenue":0.92}' --prod
 */
/**
 * Déclare les refs d'INFLUENCEUSES d'un projet, DEPUIS LE CLI.
 *
 * Ces personnes n'ont pas de fiche `creators` — et ne doivent pas en avoir :
 * une fiche les ferait entrer dans le moteur de paie, les cycles et le portail
 * créateur pour une seule ligne d'attribution. Ce champ leur donne un NOM dans
 * le bloc « Ce que ça a rapporté » sans rien d'autre.
 *
 * REMPLACE la liste entière (pas d'ajout incrémental) : c'est ce qui rend
 * l'appel idempotent et relisible d'un coup d'œil. Une liste vide efface.
 *
 * REFUSE une ref déjà portée par une créatrice du projet : une ref est une clé
 * d'attribution, deux porteurs et les deux lignes affichent les mêmes chiffres
 * sans que le total le montre.
 *
 *   npx convex run projects:setInfluencerRefsBySlug '{"slug":"snytch","refs":[{"ref":"gio","name":"Gio"}]}'
 */
export const setInfluencerRefsBySlug = internalMutation({
  args: {
    slug: v.string(),
    refs: v.array(v.object({ ref: v.string(), name: v.string() })),
  },
  handler: async (ctx, { slug, refs }) => {
    const project = (await ctx.db.query("projects").collect()).find(
      (p) => p.slug === slug,
    );
    if (!project) throw new ConvexError(`Projet « ${slug} » introuvable.`);

    const cleaned: { ref: string; name: string }[] = [];
    for (const r of refs) {
      const ref = normalizeRef(r.ref);
      const name = r.name.trim();
      if (ref === null) throw new ConvexError(`Ref vide pour « ${r.name} ».`);
      if (name === "") throw new ConvexError(`Nom manquant pour la ref « ${ref} ».`);
      if (cleaned.some((c) => c.ref === ref)) {
        throw new ConvexError(`Ref « ${ref} » présente deux fois dans la liste.`);
      }
      cleaned.push({ ref, name });
    }

    const creators = await ctx.db
      .query("creators")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    for (const c of cleaned) {
      const taken = creators.find(
        (cr) => normalizeRef(cr.refSlug ?? null) === c.ref,
      );
      if (taken) {
        throw new ConvexError(
          `La ref « ${c.ref} » est déjà celle du créateur ${taken.name}. Une ref ne peut appartenir qu'à une seule personne.`,
        );
      }
    }

    const before = project.influencerRefs ?? [];
    await ctx.db.patch(project._id, {
      influencerRefs: cleaned.length > 0 ? cleaned : undefined,
    });
    return {
      slug,
      before: before.map((r) => `${r.ref} (${r.name})`),
      after: cleaned.map((r) => `${r.ref} (${r.name})`),
    };
  },
});

/**
 * Les taux du projet savent-ils encore convertir chaque devise de BARÈME ?
 *
 * Les écrans d'analyse ramènent la paie d'une créatrice payée dans une autre
 * devise que celle du projet avec ces taux (cf convex/payCurrency). Retirer un
 * taux sous un barème qui en dépend rendrait sa conversion impossible : la
 * marge et les coûts n'auraient plus de sens. On refuse donc le réglage qui
 * casserait, plutôt que de le découvrir à l'écran.
 */
async function assertPricingCurrenciesConvertible(
  ctx: MutationCtx,
  after: Doc<"projects">,
): Promise<void> {
  const blocked = unconvertiblePricingCurrency(
    after,
    await collectedCurrencies(ctx, after),
    await pricingCurrenciesOf(ctx, after),
  );
  if (blocked !== null) {
    throw new Error(
      fxRefusalMessage({ code: "FX_RATE_NEEDED_BY_PRICING", params: { currency: blocked.toUpperCase() } }),
    );
  }
}

export const setProjectCurrencyBySlug = internalMutation({
  args: {
    slug: v.string(),
    payCurrency: v.optional(v.string()),
    fxRateToRevenue: v.optional(v.number()),
  },
  handler: async (
    ctx,
    { slug, payCurrency, fxRateToRevenue },
  ): Promise<{ updated: boolean }> => {
    const project = await getProjectBySlug(ctx, slug);
    if (project === null) return { updated: false };
    const patch: { payCurrency?: string; fxRateToRevenue?: number } = {};
    if (payCurrency !== undefined) {
      patch.payCurrency =
        payCurrency.trim() === "" ? undefined : payCurrency.trim().toLowerCase();
      // ─── LA DEVISE DE RÉFÉRENCE NE CHANGE PLUS UNE FOIS L'ARGENT ENGAGÉ ───
      // Tout ce qui n'a pas de devise propre — barèmes d'avant, snapshots,
      // paliers, rows de paie — EST dans cette devise (cf convex/payCurrency).
      // La changer réinterpréterait tout cet historique d'un coup : 465 $
      // deviendraient 465 €. Une devise par barème se règle sur le barème.
      const before = normalizeCurrency(project.payCurrency);
      if (before !== null && before !== normalizeCurrency(patch.payCurrency)) {
        const engaged = await payCurrencyEngagement(ctx, project);
        if (engaged !== null) {
          throw new Error(
            `La devise de paie du projet (${before.toUpperCase()}) est celle de tout l'historique sans devise (${engaged}) : ` +
              "la changer réinterpréterait ses montants. Choisis la devise sur les barèmes.",
          );
        }
      }
    }
    if (fxRateToRevenue !== undefined) {
      patch.fxRateToRevenue = fxRateToRevenue > 0 ? fxRateToRevenue : undefined;
    }
    await assertPricingCurrenciesConvertible(ctx, { ...project, ...patch });
    await ctx.db.patch(project._id, patch);
    return { updated: true };
  },
});

/**
 * Taux d'une devise ENCAISSÉE autre que la paie, vers la devise du revenu
 * (1 `currency` = `rate` unités du revenu). rate ≤ 0 → retire le taux. La devise
 * de paie garde son propre réglage (setProjectCurrencyBySlug) : la poser ici
 * ferait deux taux pour une même devise.
 *   ./scripts/convex-prod.sh run projects:setProjectFxRateBySlug '{"slug":"snytch","currency":"rsd","rate":0.0085}'
 */
export const setProjectFxRateBySlug = internalMutation({
  args: { slug: v.string(), currency: v.string(), rate: v.number() },
  handler: async (
    ctx,
    { slug, currency, rate },
  ): Promise<{ updated: boolean; rates: { currency: string; rate: number }[] }> => {
    const project = await getProjectBySlug(ctx, slug);
    if (project === null) return { updated: false, rates: [] };
    const cur = currency.trim().toLowerCase();
    if (cur === "") throw new Error("Devise vide.");
    if (cur === project.payCurrency) {
      throw new Error(
        `${cur} est la devise de paie : son taux se règle avec setProjectCurrencyBySlug.`,
      );
    }
    // Même règle que l'écran des taux (convex/fxRates) : jamais de taux sur la
    // devise du revenu, ni de retrait sous un barème ou des ventes qui en dépendent.
    const res = applyFxChange(
      project,
      await collectedCurrencies(ctx, project),
      await pricingCurrenciesOf(ctx, project),
      { currency: cur, rate: rate > 0 ? rate : null },
    );
    if (!res.ok) throw new Error(fxRefusalMessage(res.refusal));
    await ctx.db.patch(project._id, res.patch);
    return { updated: true, rates: res.patch.fxRatesToRevenue ?? [] };
  },
});

/**
 * Réglages de l'espace TALENT d'un projet : quel format sert de brief permanent,
 * et le dépôt de fichiers est-il ouvert.
 *
 * Gardée par bloc et non `internalMutation` : ce n'est pas de l'exploitation
 * ponctuelle comme les devises ou le mapping Whop, c'est un réglage qu'un admin
 * de projet ajuste (changer le brief = changer la consigne de tournage). L'écran
 * qui l'appellera arrive avec la revue des rushes ; le passer par un wrapper
 * admin dès maintenant évite d'inventer une surface réservée aux tests.
 *
 * Patch PARTIEL : un champ omis reste inchangé. `talentBriefFormatId: null`
 * retire le brief (l'espace talent affiche alors un état honnête, pas un cadre
 * vide). Le format désigné est vérifié comme appartenant AU PROJET — un id d'un
 * autre projet est refusé plutôt que stocké et filtré à la lecture.
 *
 * ⚠️ `fileDropEnabled` ne commande QUE le dépôt Drive. Le régime strict de
 * disponibilité des comptes reste sur le slug (cf convex/fileDrop.ts).
 */
/**
 * Réglages de l'espace talent — LECTURE ADMIN.
 *
 * Query dédiée plutôt qu'un élargissement de `projectForClient` : cette
 * projection est servie à TOUT membre, y compris un talent ou un clippeur. Deux
 * champs de configuration de plus y seraient sans danger réel, mais la liste
 * blanche n'a de valeur que si on ne l'élargit pas par commodité.
 */
export const getTalentSettings = permissionQuery("project.settings")({
  args: {},
  handler: async (
    ctx,
  ): Promise<{
    fileDropEnabled: boolean;
    talentBriefFormatId: Id<"formats"> | null;
    driveRootFolderId: string | null;
    driveRootConfigured: boolean;
  }> => {
    const project = await ctx.db.get(ctx.projectId);
    return {
      // Décision RÉSOLUE (repli Snytch compris), pas le champ brut : lu brut,
      // l'interrupteur s'affichait éteint sur Snytch alors que le dépôt y est
      // ouvert, et le rallumer aurait semblé changer quelque chose.
      fileDropEnabled: isFileDropEnabled(project),
      talentBriefFormatId: project?.talentBriefFormatId ?? null,
      driveRootFolderId: project?.driveRootFolderId ?? null,
      // Racine EFFECTIVE (repli env de Snytch compris) : c'est elle qui décide
      // si un dossier peut être créé, donc elle que l'écran doit signaler.
      driveRootConfigured:
        resolveDriveRootFolder(
          project,
          process.env.SNYTCH_DRIVE_ROOT_FOLDER_ID,
        ) !== null,
    };
  },
});

export const setTalentSettings = permissionMutation("project.settings")({
  args: {
    talentBriefFormatId: v.optional(v.union(v.id("formats"), v.null())),
    fileDropEnabled: v.optional(v.boolean()),
    // Id nu OU URL du dossier (collée depuis Drive) ; null retire la racine.
    driveRootFolderId: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (
    ctx,
    { talentBriefFormatId, fileDropEnabled, driveRootFolderId },
  ): Promise<{ updated: true }> => {
    const patch: {
      talentBriefFormatId?: Id<"formats"> | undefined;
      fileDropEnabled?: boolean;
      driveRootFolderId?: string | undefined;
    } = {};
    if (driveRootFolderId !== undefined) {
      if (driveRootFolderId === null) {
        patch.driveRootFolderId = undefined;
      } else {
        const parsed = parseDriveFolderId(driveRootFolderId);
        if (parsed === null) {
          throw err(ERR.DRIVE_FOLDER_INVALID, "Dossier Drive illisible : colle son lien ou son identifiant.");
        }
        patch.driveRootFolderId = parsed;
      }
    }
    if (talentBriefFormatId !== undefined) {
      if (talentBriefFormatId === null) {
        patch.talentBriefFormatId = undefined;
      } else {
        const format = await ctx.db.get(talentBriefFormatId);
        if (!format || format.projectId !== ctx.projectId) {
          throw err(ERR.FORMAT_NOT_IN_PROJECT, "Format introuvable dans ce projet.");
        }
        patch.talentBriefFormatId = talentBriefFormatId;
      }
    }
    if (fileDropEnabled !== undefined) patch.fileDropEnabled = fileDropEnabled;
    await ctx.db.patch(ctx.projectId, patch);
    return { updated: true };
  },
});

/**
 * Backfill (interne, `convex run`) : pose `payCurrency: "usd"` sur TOUT projet qui
 * n'en a pas — durcissement devise, pour qu'aucun montant de paie ne s'affiche sans
 * symbole. Idempotent (les projets déjà réglés sont ignorés). À lancer une fois :
 *   npx convex run projects:backfillPayCurrency '{}' --prod
 */
export const backfillPayCurrency = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ patched: number }> => {
    const projects = await ctx.db.query("projects").collect();
    let patched = 0;
    for (const p of projects) {
      if (p.payCurrency === undefined || p.payCurrency === "") {
        await ctx.db.patch(p._id, { payCurrency: "usd" });
        patched += 1;
      }
    }
    return { patched };
  },
});

/**
 * Validateur partagé du shape `sidebarLinks` (aligné sur schema.ts). icon =
 * nom lucide optionnel résolu côté UI (lib/sidebar-link-icon.ts).
 */
const sidebarLinksValidator = v.array(
  v.object({
    label: v.string(),
    url: v.string(),
    icon: v.optional(v.string()),
  }),
);

/**
 * Configuration du BRANDING d'un projet (interne, via `convex run`) :
 * logo affiché dans le switcher + liens externes de sidebar. CONFIGURABLE PAR
 * PROJET (désigné par slug) — aucun hardcode. Patch partiel :
 *   - champ omis        → inchangé ;
 *   - logoUrl: ""       → retire le logo (fallback initiale + accent) ;
 *   - sidebarLinks: []  → retire tous les liens (la section "Outils" disparaît).
 *
 * Exemple — configurer le projet "snytch" (logo œil + lien Carrousel Studio) :
 *   npx convex run projects:setProjectBranding '{"slug":"snytch","logoUrl":"/brand/snytch-logo.jpeg","sidebarLinks":[{"label":"Carrousel Studio","url":"https://carrouselstudio.vercel.app/","icon":"carousel"}]}' --prod
 */
export const setProjectBranding = internalMutation({
  args: {
    slug: v.string(),
    logoUrl: v.optional(v.string()),
    sidebarLinks: v.optional(sidebarLinksValidator),
  },
  handler: async (
    ctx,
    { slug, logoUrl, sidebarLinks },
  ): Promise<{ updated: boolean }> => {
    const project = await getProjectBySlug(ctx, slug);
    if (project === null) return { updated: false };
    const patch: Partial<Doc<"projects">> = {};
    if (logoUrl !== undefined) {
      patch.logoUrl = logoUrl === "" ? undefined : logoUrl;
    }
    if (sidebarLinks !== undefined) {
      patch.sidebarLinks = sidebarLinks.length === 0 ? undefined : sidebarLinks;
    }
    await ctx.db.patch(project._id, patch);
    return { updated: true };
  },
});

/**
 * P3 — projets accessibles par l'utilisateur courant (switcher de projet).
 * superadmin → tous les projets ; sinon → ceux liés par un membership. Triés
 * par nom pour un ordre stable dans le menu.
 */
export const listMyProjects = authedQuery({
  args: {},
  handler: async (ctx) => {
    const user = await ctx.db.get(ctx.userId);
    let projects: Doc<"projects">[];
    if (user?.role === "superadmin") {
      projects = await ctx.db.query("projects").collect();
    } else {
      const memberships = await ctx.db
        .query("memberships")
        .withIndex("by_user", (q) => q.eq("userId", ctx.userId))
        .collect();
      projects = [];
      for (const m of memberships) {
        const p = await ctx.db.get(m.projectId);
        if (p) projects.push(p);
      }
    }
    return projects.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/**
 * P3 — identité de l'utilisateur courant (email pour le footer sidebar, rôle
 * pour gater « Créer un projet »). undefined role traité comme non-superadmin.
 */
export const getMe = authedQuery({
  args: {},
  handler: async (ctx) => {
    const user = await ctx.db.get(ctx.userId);
    return {
      email: user?.email ?? null,
      isSuperadmin: user?.role === "superadmin",
    };
  },
});

/**
 * P3 — création d'un projet vierge (superadmin uniquement). Slug normalisé
 * (minuscules / chiffres / tirets), unique, non réservé. accentColor défaut
 * #FF5200, payoutDay défaut 5 (borné 1–28). Aucun membership créé : le
 * superadmin a l'accès implicite ; le workspace reste 100 % vide.
 */
/**
 * MES DROITS sur un projet — ce que l'ÉCRAN a le droit de demander.
 *
 * Pourquoi cette query existe. Depuis le découpage financier, certains écrans
 * appellent des fonctions gardées par un bloc que l'appelant ne porte pas
 * forcément (la fiche créatrice et ses conditions de rémunération). Sans un
 * moyen de SAVOIR, le client n'a que deux options : appeler et se prendre une
 * erreur — un écran cassé pour un droit manquant — ou ne jamais appeler, et
 * l'écran serait amputé pour tout le monde. Il lui faut la liste.
 *
 * ⚠️ Elle ne renvoie que les droits EFFECTIFS : les valeurs stockées hors
 * catalogue sont écartées, exactement comme au contrôle d'accès
 * (`grantedPermissions`). Un écran qui verrait « challenges.manage » — bloc
 * retiré depuis — croirait pouvoir afficher quelque chose que le serveur
 * refuserait ensuite. La liste que lit le client doit être la MÊME que celle qui
 * décide, sans quoi elle ment poliment.
 *
 * ⚠️ Et ce n'est PAS une barrière : masquer un bouton n'a jamais protégé une
 * donnée. La barrière reste `requirePermission`, à chaque requête. Ceci ne sert
 * qu'à ne pas afficher un écran cassé.
 *
 * `admin` et `superadmin` reçoivent TOUT le catalogue : ils peuvent tout, et
 * l'écran doit se comporter pour eux exactement comme avant.
 */
export const getMyPermissions = authedQuery({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    const user = await ctx.db.get(ctx.userId);
    if (user?.role === "superadmin") {
      return { role: "superadmin" as const, permissions: [...PERMISSION_ID_LITERALS] };
    }
    const membership = await ctx.db
      .query("memberships")
      .withIndex("by_user_project", (q) =>
        q.eq("userId", ctx.userId).eq("projectId", projectId),
      )
      .first();
    if (membership === null) {
      return { role: null, permissions: [] as PermissionId[] };
    }
    // MÊME ORDRE QUE LA CASCADE de `requirePermission` (admin, puis manager,
    // puis refus) : cet écran doit annoncer EXACTEMENT ce que le serveur
    // accordera. Une liste qui diverge de la garde ment poliment.
    const roles = rolesOf(membership);
    if (roles.has("admin")) {
      return { role: "admin" as const, permissions: [...PERMISSION_ID_LITERALS] };
    }
    if (!roles.has("manager")) {
      // Rôle de portail seul : aucun droit d'administration, et c'est structurel.
      return {
        role: portalRoleOf(membership),
        permissions: [] as PermissionId[],
      };
    }
    return {
      role: "manager" as const,
      permissions: [...grantedPermissions(membership.permissions)],
    };
  },
});

export const createProject = superadminMutation({
  args: {
    name: v.string(),
    slug: v.string(),
    accentColor: v.optional(v.string()),
    payoutDay: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const name = args.name.trim();
    if (name.length === 0) {
      throw err(ERR.PROJECT_NAME_REQUIRED, "Le nom du projet est requis.");
    }
    const slug = normalizeProjectSlug(args.slug);
    if (slug === null) {
      throw err(ERR.SLUG_INVALID, "Slug invalide : minuscules, chiffres et tirets uniquement.");
    }
    if (RESERVED_SLUGS.has(slug)) {
      throw err(ERR.SLUG_RESERVED, `Slug réservé : « ${slug} ».`, { slug });
    }
    if (await isSlugTaken(ctx, slug)) {
      throw err(ERR.SLUG_TAKEN, `Un projet « ${slug} » existe déjà.`, { slug });
    }
    const accentColor = args.accentColor?.trim() || "#FF5200";
    const payoutDay = args.payoutDay ?? 5;
    if (!Number.isInteger(payoutDay) || payoutDay < 1 || payoutDay > 28) {
      throw err(ERR.PAYOUT_DAY_INVALID, "Le jour de paie doit être un entier entre 1 et 28.");
    }
    const projectId = await ctx.db.insert("projects", {
      name,
      slug,
      accentColor,
      payoutDay,
      // La paie créatrices est en DOLLARS par défaut (durcissement devise) : un
      // projet sans devise afficherait sinon ses montants de paie sans symbole.
      // Réglable ensuite par projects:setProjectCurrencyBySlug (autre devise/taux).
      payCurrency: "usd",
      status: "active",
      createdAt: Date.now(),
    });
    return { projectId, slug };
  },
});

// ─── Helpers e2e (gated E2E_SECRET) ────────────────────────────────────────

/**
 * Crée (ou réutilise) un projet par slug et attache l'utilisateur identifié
 * par email (membership idempotent). Le global-setup Playwright l'appelle pour
 * créer le projet e2e dédié + rattacher le user e2e — getCurrentProject
 * (membership le plus récent) renverra alors ce projet.
 */
export const e2eEnsureProjectForEmail = e2eMutation({
  args: {
    slug: v.string(),
    name: v.string(),
    email: v.string(),
    role: v.optional(v.union(v.literal("admin"), v.literal("creator"))),
    accentColor: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    let project = await ctx.db
      .query("projects")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .first();
    if (project === null) {
      const id = await ctx.db.insert("projects", {
        name: args.name,
        slug: args.slug,
        accentColor: args.accentColor ?? "#FF5200",
        payoutDay: 5,
        status: "active",
        createdAt: Date.now(),
      });
      project = await ctx.db.get(id);
    }
    const projectId = project!._id;

    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", args.email))
      .first();
    if (user === null) {
      throw new ConvexError(`User e2e introuvable: ${args.email}`);
    }
    const existing = await ctx.db
      .query("memberships")
      .withIndex("by_user_project", (q) =>
        q.eq("userId", user._id).eq("projectId", projectId),
      )
      .first();
    if (existing === null) {
      await ctx.db.insert("memberships", {
        userId: user._id,
        projectId,
        roles: [args.role ?? "admin"],
      });
    }
    return { projectId };
  },
});

/**
 * Crée un user NON-superadmin (role "member") + un membership dans un projet —
 * sert UNIQUEMENT au test d'isolation inter-projets (le user e2e standard est
 * superadmin et contourne le membership). Idempotent par email.
 */
export const e2eEnsureMemberUser = e2eMutation({
  args: {
    email: v.string(),
    projectId: v.id("projects"),
    role: v.optional(v.union(v.literal("admin"), v.literal("creator"))),
  },
  handler: async (ctx, args) => {
    let user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", args.email))
      .first();
    if (user === null) {
      const id = await ctx.db.insert("users", {
        email: args.email,
        role: "member",
      });
      user = await ctx.db.get(id);
    }
    const userId = user!._id;
    const existing = await ctx.db
      .query("memberships")
      .withIndex("by_user_project", (q) =>
        q.eq("userId", userId).eq("projectId", args.projectId),
      )
      .first();
    if (existing === null) {
      await ctx.db.insert("memberships", {
        userId,
        projectId: args.projectId,
        roles: [args.role ?? "creator"],
      });
    }
    return { userId };
  },
});

/**
 * Exécute requireProjectAccess pour le user (par email) sur projectId et
 * retourne { allowed, error? }. Sert au test d'isolation : un user member du
 * projet A doit être REFUSÉ sur le projet B. Ne passe pas par une session
 * (le user de test n'a pas de mot de passe) mais exerce la VRAIE logique de
 * garde requireProjectAccess.
 */
export const e2eAssertAccess = e2eMutation({
  args: { email: v.string(), projectId: v.id("projects") },
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", args.email))
      .first();
    if (user === null) {
      return { allowed: false, error: "user introuvable" };
    }
    try {
      await requireProjectAccess(ctx, user._id, args.projectId);
      return { allowed: true };
    } catch (e) {
      return {
        allowed: false,
        error: convexErrorText(e),
      };
    }
  },
});

/**
 * Pose le branding (logoUrl + sidebarLinks) d'un projet par slug — exerce la
 * VRAIE logique de setProjectBranding pour la spec e2e branding. Gated E2E.
 */
export const e2eSetProjectBranding = e2eMutation({
  args: {
    slug: v.string(),
    logoUrl: v.optional(v.string()),
    sidebarLinks: v.optional(sidebarLinksValidator),
  },
  handler: async (ctx, { slug, logoUrl, sidebarLinks }) => {
    const project = await getProjectBySlug(ctx, slug);
    if (project === null) return { updated: false };
    const patch: Partial<Doc<"projects">> = {};
    if (logoUrl !== undefined) {
      patch.logoUrl = logoUrl === "" ? undefined : logoUrl;
    }
    if (sidebarLinks !== undefined) {
      patch.sidebarLinks = sidebarLinks.length === 0 ? undefined : sidebarLinks;
    }
    await ctx.db.patch(project._id, patch);
    return { updated: true };
  },
});

/**
 * Pose la devise de PAIE et le taux paie → revenu d'un projet (e2e), et rend les
 * valeurs d'avant pour que la spec les restaure. Même effet que
 * `setProjectCurrencyBySlug` / `setProjectFxRateBySlug`, internes donc hors de
 * portée d'une spec. `null` = retirer le champ.
 */
export const e2eSetProjectCurrency = e2eMutation({
  args: {
    projectId: v.id("projects"),
    payCurrency: v.union(v.string(), v.null()),
    fxRateToRevenue: v.union(v.number(), v.null()),
  },
  handler: async (ctx, { projectId, payCurrency, fxRateToRevenue }) => {
    const p = await ctx.db.get(projectId);
    const avant = {
      payCurrency: p?.payCurrency ?? null,
      fxRateToRevenue: p?.fxRateToRevenue ?? null,
    };
    await ctx.db.patch(projectId, {
      payCurrency: payCurrency ?? undefined,
      fxRateToRevenue: fxRateToRevenue ?? undefined,
    });
    return avant;
  },
});

/** Récupère l'id d'un projet par slug (e2e setup/teardown). */
export const e2eGetProjectIdBySlug = e2eMutation({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    const project = await getProjectBySlug(ctx, args.slug);
    return { projectId: project?._id ?? null };
  },
});

/**
 * Crée (idempotent) un projet par slug SANS aucun membership — pour les tests
 * d'isolation / compteur d'IDs qui ne doivent PAS rattacher le user e2e (sinon
 * getCurrentProject renverrait ce projet vide). L'accès se fait via le bypass
 * superadmin du user e2e.
 */
export const e2eEnsureProjectBySlug = e2eMutation({
  args: { slug: v.string(), name: v.string() },
  handler: async (ctx, args) => {
    let project = await getProjectBySlug(ctx, args.slug);
    if (project === null) {
      const id = await ctx.db.insert("projects", {
        name: args.name,
        slug: args.slug,
        accentColor: "#FF5200",
        payoutDay: 5,
        status: "active",
        createdAt: Date.now(),
      });
      project = await ctx.db.get(id);
    }
    return { projectId: project!._id };
  },
});

/**
 * Élague les memberships du user e2e (par email) pour ne garder QUE celui du
 * projet `keepSlug`. Rend getCurrentProject déterministe pour le user e2e
 * (sinon une spec d'isolation peut le rattacher à un projet vide et casser les
 * specs UI). Appelé au global-setup.
 */
export const e2ePruneMemberships = e2eMutation({
  args: { email: v.string(), keepSlug: v.string() },
  handler: async (ctx, args) => {
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", args.email))
      .first();
    if (user === null) return { pruned: 0 };
    const keep = await getProjectBySlug(ctx, args.keepSlug);
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    let pruned = 0;
    for (const m of memberships) {
      if (keep && m.projectId === keep._id) continue;
      await ctx.db.delete(m._id);
      pruned += 1;
    }
    return { pruned };
  },
});

/**
 * Supprime un projet par slug + ses memberships — teardown du test de création
 * de projet (project-create.spec) pour ne pas polluer le backend partagé entre
 * runs. Refuse de toucher les projets « socles » (repackit / e2e-test).
 */
export const e2eDeleteProject = e2eMutation({
  args: { slug: v.string() },
  handler: async (ctx, args) => {
    if (args.slug === REPACKIT_SLUG || args.slug === "e2e-test") {
      throw new ConvexError(`Suppression interdite du projet socle « ${args.slug} ».`);
    }
    const project = await getProjectBySlug(ctx, args.slug);
    if (project === null) return { deleted: false };
    const memberships = await ctx.db
      .query("memberships")
      .withIndex("by_project", (q) => q.eq("projectId", project._id))
      .collect();
    for (const m of memberships) await ctx.db.delete(m._id);
    await ctx.db.delete(project._id);
    return { deleted: true };
  },
});


/**
 * DURÉE DE WARMUP DU PROJET — lecture et écriture par l'admin.
 *
 * Une plateforme à `null` n'est PAS définie par ce projet : elle retombe sur le
 * dernier recours (`warmupTargetDaysOf`). C'est la différence entre « Snytch
 * chauffe 3 jours sur TikTok » et « Snytch ne fait pas de YouTube » — deux faits
 * distincts, qu'un simple nombre ne saurait pas dire.
 *
 * Le barème NE TOUCHE PAS aux warmups en cours : la durée est figée sur
 * `comptes.warmupProtocol.targetDays` au démarrage. Changer ce réglage n'a
 * d'effet que sur les chauffes à venir — c'est dit à l'écran, pour qu'on ne
 * l'attende pas en vain.
 */
export const getWarmupSettings = permissionQuery("project.settings")({
  args: {},
  handler: async (
    ctx,
  ): Promise<{
    defined: Record<PlateformeKey, number | null>;
    effective: Record<PlateformeKey, number>;
  }> => {
    const project = await ctx.db.get(ctx.projectId);
    const d = project?.warmupTargetDays ?? {};
    return {
      defined: {
        tiktok: d.tiktok ?? null,
        instagram: d.instagram ?? null,
        youtube: d.youtube ?? null,
        facebook: d.facebook ?? null,
        snapchat: d.snapchat ?? null,
      },
      effective: warmupTargetDaysOf(project ?? {}),
    };
  },
});

/**
 * MOTS-CLÉS DE WARMUP PAR PAYS — ce que lisent le panneau du projet et la fiche
 * compte (décisions du 2026-12-10). Comptes archivés exclus partout : ils ne
 * chaufferont plus. Les compteurs sont ceux du PROJET entier, parce qu'une
 * liste vaut pour tout le projet : c'est sa portée qu'on affiche.
 */
export async function warmupListesDuProjet(ctx: QueryCtx, projectId: Id<"projects">) {
  const project = await ctx.db.get(projectId);
  const comptes = (
    await ctx.db
      .query("comptes")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect()
  ).filter((c) => effectiveStatus(c) !== "archived");
  const parPays = new Map<string, { comptes: number; enChauffe: number }>();
  for (const c of comptes) {
    if (!c.targetCountry) continue;
    const n = parPays.get(c.targetCountry) ?? { comptes: 0, enChauffe: 0 };
    n.comptes += 1;
    if (effectiveStatus(c) === "warmup") n.enChauffe += 1;
    parPays.set(c.targetCountry, n);
  }
  const listes = (project?.warmupKeywordsByCountry ?? []).map((l) => ({
    country: l.country as string,
    keywords: l.keywords,
  }));
  // Pays des comptes du projet, les plus représentés d'abord : ce sont eux que
  // les sélecteurs proposent en tête, et leurs compteurs disent la portée d'une
  // liste (« 31 comptes · aucun en chauffe »).
  const pays = [...parPays.entries()]
    .map(([country, n]) => ({ country, comptes: n.comptes, enChauffe: n.enChauffe }))
    .sort((a, b) => b.comptes - a.comptes || a.country.localeCompare(b.country));
  return { project, comptes, listes, pays };
}

/**
 * Le panneau « Warmup et validation » : les listes par pays, leur portée, et
 * les comptes EN CHAUFFE dont le créateur n'a aucun mot-clé à chercher — parce
 * qu'ils ne visent aucun pays, ou un pays qui n'a pas de liste (ceux qui ont
 * leurs propres mots-clés n'y sont pas : ils ont de quoi chercher). Les comptes
 * qui gardent leurs mots-clés sont nommés à part, pour qu'on ne croie pas
 * qu'ils suivront la liste de leur pays.
 */
export const getWarmupKeywordLists = permissionQuery("project.settings")({
  args: {},
  handler: async (ctx) => {
    const { project, comptes, listes, pays } = await warmupListesDuProjet(ctx, ctx.projectId);
    const days = warmupTargetDaysOf(project ?? {});
    const enAttenteDocs = comptes.filter(
      (c) =>
        effectiveStatus(c) === "warmup" &&
        effectiveWarmupKeywords(c.warmupProtocol?.keywords, c.targetCountry, listes).keywords
          .length === 0,
    );
    const createurs = new Map<string, string>();
    for (const id of new Set(enAttenteDocs.map((c) => c.creatorId).filter((x) => x !== undefined))) {
      const cr = await ctx.db.get(id);
      if (cr) createurs.set(id, cr.name);
    }
    const parHandle = (a: { handle: string }, b: { handle: string }) =>
      a.handle.localeCompare(b.handle, "fr", { sensitivity: "base" });
    return {
      listes,
      pays,
      enAttente: enAttenteDocs.sort(parHandle).map((c) => ({
        _id: c._id,
        handle: c.handle,
        plateforme: c.plateforme,
        createur: c.creatorId ? (createurs.get(c.creatorId) ?? null) : null,
        // null = aucun pays (→ « Donner un pays ») ; sinon un pays sans liste
        // (→ « Écrire la liste »).
        country: (c.targetCountry as string | undefined) ?? null,
        countrySource: c.targetCountry ? (c.targetCountrySource ?? "admin") : null,
        checks: c.warmupProtocol?.dailyChecks.length ?? 0,
        targetDays: effectiveTargetDays(
          { plateforme: c.plateforme, warmupProtocol: c.warmupProtocol },
          days,
        ),
      })),
      comptesPropres: comptes
        .filter((c) => (c.warmupProtocol?.keywords.length ?? 0) > 0)
        .sort(parHandle)
        .map((c) => ({ _id: c._id, handle: c.handle, plateforme: c.plateforme })),
    };
  },
});

export const setWarmupKeywordLists = permissionMutation("project.settings")({
  args: {
    listes: v.array(v.object({ country: countryValidator, keywords: v.array(v.string()) })),
  },
  handler: async (ctx, { listes }): Promise<{ updated: true }> => {
    const clean = cleanWarmupKeywordLists(listes);
    // Aucune liste ⇒ champ retiré.
    await ctx.db.patch(ctx.projectId, {
      warmupKeywordsByCountry: clean.length > 0 ? clean : undefined,
    });
    return { updated: true };
  },
});

/**
 * VALIDATION DES COMPTES — lecture admin, avec l'IMPACT d'une bascule.
 *
 * Les deux sens touchent exactement le MÊME ensemble : les comptes dont la
 * disponibilité diffère entre les deux régimes (warmup terminé, pas encore
 * validés). En souple ils publient ; en strict ils sont bloqués — et les
 * missions déjà attribuées dessus seront refusées AU MOMENT DE PUBLIER, puisque
 * confirmPublicationCore revérifie le compte. L'écran doit le dire avant qu'on
 * bascule : c'est tout l'objet de `affected`.
 *
 * L'ensemble est calculé en appelant `isAccountAvailable` dans les deux régimes
 * plutôt qu'en réécrivant la règle ici : si elle change, ce décompte suit.
 */
export const getAccountValidationSettings = permissionQuery("project.settings")({
  args: {},
  handler: async (
    ctx,
  ): Promise<{
    mode: "strict" | "lenient";
    /** Aucun choix enregistré : le régime vient du repli historique. */
    implicit: boolean;
    affected: { accounts: number; pendingAssignments: number };
  }> => {
    const project = await ctx.db.get(ctx.projectId);
    const days = warmupTargetDaysOf(project ?? {});
    const comptes = await ctx.db
      .query("comptes")
      .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
      .collect();
    const diverging = new Set(
      comptes
        .filter(
          (c) =>
            isAccountAvailable(c, days, { strict: false }) &&
            !isAccountAvailable(c, days, { strict: true }),
        )
        .map((c) => c._id),
    );
    let pendingAssignments = 0;
    if (diverging.size > 0) {
      const assignments = await ctx.db
        .query("assignments")
        .withIndex("by_project", (q) => q.eq("projectId", ctx.projectId))
        .collect();
      for (const a of assignments) {
        if (
          a.status === "published" ||
          a.status === "paid" ||
          a.status === "cancelled"
        ) {
          continue;
        }
        if ((a.targets ?? []).some((t) => t.accountId && diverging.has(t.accountId))) {
          pendingAssignments += 1;
        }
      }
    }
    return {
      mode: accountValidationModeOf(project),
      implicit: project?.accountValidation === undefined,
      affected: { accounts: diverging.size, pendingAssignments },
    };
  },
});

/**
 * SCRIPT EN DEUX ZONES — écriture admin. Toujours ÉCRIT, même égal au repli :
 * un choix fait à l'écran ne doit plus dépendre du slug. Pas de confirmation
 * côté écran : c'est de l'affichage, rien n'est bloqué ni réécrit.
 */
export const setScriptZonesEnabled = permissionMutation("project.settings")({
  args: { enabled: v.boolean() },
  handler: async (ctx, { enabled }): Promise<{ updated: true }> => {
    await ctx.db.patch(ctx.projectId, { scriptZonesEnabled: enabled });
    return { updated: true };
  },
});

export const setAccountValidation = permissionMutation("project.settings")({
  args: { mode: v.union(v.literal("strict"), v.literal("lenient")) },
  handler: async (ctx, { mode }): Promise<{ updated: true }> => {
    // Toujours ÉCRIT, même égal au repli : un choix fait à l'écran ne doit plus
    // dépendre du slug du projet.
    await ctx.db.patch(ctx.projectId, { accountValidation: mode });
    return { updated: true };
  },
});

const WARMUP_DAYS_MIN = 1;
const WARMUP_DAYS_MAX = 60;

export const setWarmupSettings = permissionMutation("project.settings")({
  args: {
    tiktok: v.union(v.number(), v.null()),
    instagram: v.union(v.number(), v.null()),
    youtube: v.union(v.number(), v.null()),
    // FACULTATIFS, et ABSENT ≠ null : un onglet ouvert avant l'arrivée de
    // Facebook et Snapchat (2026-09-25) n'envoie pas ces clés. Les lire comme
    // « vidées » effacerait en silence un réglage posé depuis un autre onglet.
    facebook: v.optional(v.union(v.number(), v.null())),
    snapchat: v.optional(v.union(v.number(), v.null())),
  },
  handler: async (ctx, args): Promise<{ updated: true }> => {
    const clean = (v2: number | null, label: string): number | undefined => {
      if (v2 === null) return undefined;
      if (!Number.isInteger(v2) || v2 < WARMUP_DAYS_MIN || v2 > WARMUP_DAYS_MAX) {
        throw err(ERR.WARMUP_DAYS_INVALID, `Durée ${label} invalide : un entier entre ${WARMUP_DAYS_MIN} et ${WARMUP_DAYS_MAX} jours.`, { label, p2: WARMUP_DAYS_MIN, p3: WARMUP_DAYS_MAX });
      }
      return v2;
    };
    const avant = (await ctx.db.get(ctx.projectId))?.warmupTargetDays ?? {};
    const next = {
      tiktok: clean(args.tiktok, "TikTok"),
      instagram: clean(args.instagram, "Instagram"),
      youtube: clean(args.youtube, "YouTube"),
      facebook:
        args.facebook === undefined
          ? avant.facebook
          : clean(args.facebook, "Facebook"),
      snapchat:
        args.snapchat === undefined
          ? avant.snapchat
          : clean(args.snapchat, "Snapchat"),
    };
    // Toutes vides ⇒ on retire le champ : le projet cesse de définir un
    // barème, plutôt que d'en stocker un vide qui voudrait dire la même chose
    // avec une ligne de plus en base.
    const aucune = Object.values(next).every((d) => d === undefined);
    await ctx.db.patch(ctx.projectId, {
      warmupTargetDays: aucune ? undefined : next,
    });
    return { updated: true };
  },
});

/**
 * COOLDOWN DE COMBO DU PROJET — lecture et écriture par l'admin.
 *
 * Un champ vide n'est PAS un zéro : vide = « ce projet ne définit rien » et la
 * durée retombe sur le dernier recours ; `0` = « cooldown désactivé », une
 * décision explicite. Même distinction que le barème de warmup, et pour la même
 * raison : un nombre seul ne sait pas dire lequel des deux on veut.
 *
 * NE TOUCHE PAS aux combos déjà attribués — ils sont figés sur leur assignation
 * et ne sont jamais rejugés. Le réglage n'agit que sur les tirages à venir.
 */
export const getComboCooldownSettings = permissionQuery("project.settings")({
  args: {},
  handler: async (
    ctx,
  ): Promise<{
    /** Valeur posée par le projet. null = aucune (repli sur le défaut). */
    defined: number | null;
    /** Durée réellement appliquée par le tirage. */
    effective: number;
    /** Le défaut, pour l'afficher sous un champ vide. */
    fallback: number;
  }> => {
    const project = await ctx.db.get(ctx.projectId);
    return {
      defined: project?.comboCooldownDays ?? null,
      effective: comboCooldownDaysOf(project ?? {}),
      fallback: COMBO_COOLDOWN_DAYS_FALLBACK,
    };
  },
});

/**
 * LA DURÉE APPLIQUÉE, pour l'écran des scripts — `scripts.manage`, pas
 * `project.settings`.
 *
 * Cette query existe parce que la page d'une campagne affiche « Cooldown →
 * JJ/MM » sur chaque hook, et qu'elle lisait pour cela `getComboCooldownSettings`
 * (bloc « Réglages du projet », que les managers n'ont pas par défaut). La query
 * levait, et la PAGE ENTIÈRE mourait : constaté en production le 12/09/2026, sur
 * le compte d'une manageuse.
 *
 * ⚠️ ELLE NE DIT PAS LA MÊME CHOSE que `getComboCooldownSettings`, et c'est
 * exprès. Celle-là rend le RÉGLAGE — `defined` (posé ou non) et le défaut —, de
 * quoi remplir un formulaire ; celle-ci ne rend que la durée EFFECTIVEMENT
 * appliquée, de quoi dater un badge. Régler reste fermé ; savoir quelle règle
 * s'applique à un tirage qu'on est en train de faire ne l'est pas.
 *
 * Un repli côté client sur la constante par défaut ferait MENTIR le badge dès
 * qu'un projet règle sa durée — c'est précisément ce que cette query évite.
 */
export const getComboCooldownDays = permissionQuery("scripts.manage")({
  args: {},
  handler: async (ctx): Promise<number> =>
    comboCooldownDaysOf((await ctx.db.get(ctx.projectId)) ?? {}),
});

export const setComboCooldownDays = permissionMutation("project.settings")({
  args: { days: v.union(v.number(), v.null()) },
  handler: async (ctx, { days }): Promise<{ updated: true }> => {
    // La validation vit dans le module pur (bornes + message), pas ici : c'est
    // elle que les tests vitest exercent.
    let clean: number | undefined;
    try {
      clean = assertValidComboCooldownDays(days);
    } catch (e) {
      throw err(
        ERR.COOLDOWN_DAYS_INVALID,
        e instanceof Error ? e.message : "Durée de cooldown invalide.",
        { min: COMBO_COOLDOWN_DAYS_MIN, max: COMBO_COOLDOWN_DAYS_MAX },
      );
    }
    await ctx.db.patch(ctx.projectId, { comboCooldownDays: clean });
    return { updated: true };
  },
});
