/**
 * RATTACHEMENT D'UN HISTORIQUE À UNE FICHE RECRÉÉE — l'inverse de
 * `hardDeleteCreatorFiche` (convex/creators.ts).
 *
 * ─── POURQUOI ────────────────────────────────────────────────────────────────
 * Supprimer une fiche garde l'historique publié et payé, mais orphelin : les
 * missions, les paiements et les messages portent l'id d'une fiche qui n'existe
 * plus. Quand la personne REVIENT, une nouvelle fiche repart de zéro, et rien à
 * l'écran ne permet de lui rendre ce qu'elle avait. Ici, une nouvelle fiche est
 * créée, reliée au compte que la personne a déjà, et tout ce qui portait l'ancien
 * id est repointé vers elle.
 *
 * ─── CE QUI NE REVIENT PAS ───────────────────────────────────────────────────
 * La suppression a DÉTRUIT, pas seulement détaché : les contrats (et leur PDF),
 * les tournages de scénario, les missions jamais publiées, les invitations. Rien
 * de cela n'est recréé. Le périmètre des managers restreints (`creatorScope`) a
 * été nettoyé sans trace : à redonner à l'écran si besoin.
 *
 * ─── SÛRETÉ ──────────────────────────────────────────────────────────────────
 *  1. Tous les refus tombent AVANT la première écriture : ancienne fiche encore
 *     là, personne déjà présente sur le projet, compte social ambigu ou déjà
 *     pris, ref déjà portée, grille d'un autre projet ou d'une autre devise.
 *  2. L'ANCRE DE PAIE EST DÉDUITE, PUIS PROUVÉE. `firstPostAt` a disparu avec la
 *     fiche ; c'est la première publication. Or toutes les périodes payées en
 *     dérivent : si une seule ne retombe pas sur un cycle de cette ancre, on
 *     refuse — une ancre décalée d'un jour referait payer des cycles déjà réglés.
 *  3. La remise en paie ne touche QUE les posts tracés par la suppression
 *     (`publicationFlagChanges`, un seul instant), et refuse s'il s'en trouve un
 *     dans un cycle déjà payé. Un post sorti de la paie à la main reste sorti.
 *  4. `attendu` est obligatoire pour écrire : les volumes lus à la simulation
 *     doivent être ceux qu'on retrouve au moment d'écrire.
 *  5. Une seule transaction : tout passe, ou rien.
 *
 * ─── SIMULATION PAR DÉFAUT ───────────────────────────────────────────────────
 * Sans `commit: true`, la transaction est exécutée EN ENTIER puis annulée par une
 * erreur qui porte le rapport. La commande « échoue » donc exprès : c'est ce qui
 * garantit que rien n'est écrit, et que la simulation a rencontré les mêmes
 * limites de transaction que l'exécution réelle.
 *
 *   ./scripts/convex-prod.sh run rattachementFiche:rattacherHistorique '{…}'
 *
 * Rejouer après coup est refusé (la personne a déjà une fiche sur le projet).
 */
import { ConvexError, v, type ObjectType } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { e2eMutation } from "./functions";
import { patcherMission, remplirActivite } from "./creatorActivity";
import { creatorPayCurrency, pricingPayCurrency } from "./creatorPayCurrency";
import { assertRefSlugFree } from "./creators";
import { countryValidator } from "./countries";
import { cycleIndexOf, cyclePeriodKey, cycleWindow } from "./payCycle";
import { normalizeCurrency } from "./payCurrency";
import type { Plateforme } from "./platforms";
import { assignmentCycleIsPaid, repayPostsOfReattachedCreator } from "./publications";
import { normalizeRef } from "./conversionAttribution";
import { rolesOf, roleSetProblem, withPortalRole } from "./roles";

const argsRattachement = {
  /** L'id de la fiche SUPPRIMÉE, lu sur ses missions. */
  ancienneFiche: v.id("creators"),
  projectId: v.id("projects"),
  /** Une fiche vivante de la même personne : son compte et son identité. */
  ficheSource: v.id("creators"),
  /** Qui signe la remise en paie dans le registre des drapeaux. */
  acteur: v.id("users"),
  /**
   * Instant de la suppression (`sortiesDePaie[].at` du rapport). Présent = les
   * posts qu'elle a sortis de la paie y rentrent. Absent = ils restent dehors.
   */
  sortieDePaieAt: v.optional(v.number()),
  refSlug: v.optional(v.string()),
  bonusPricingId: v.optional(v.id("pricings")),
  payCurrency: v.optional(v.string()),
  /** Réglages des comptes sociaux recréés. Sans réglage : actif, sans URL. */
  comptes: v.optional(
    v.array(
      v.object({
        ancienId: v.id("comptes"),
        status: v.optional(
          v.union(v.literal("actif"), v.literal("shadowban"), v.literal("archived")),
        ),
        url: v.optional(v.string()),
        targetCountry: v.optional(countryValidator),
      }),
    ),
  ),
  attendu: v.optional(
    v.object({ missions: v.number(), paiements: v.number(), postsRemisEnPaie: v.number() }),
  ),
  commit: v.optional(v.boolean()),
};

type ArgsRattachement = ObjectType<typeof argsRattachement>;

export interface RapportRattachement {
  simulation: boolean;
  nouvelleFiche: Id<"creators">;
  firstPostAt: number | null;
  missions: number;
  paiements: number;
  comptes: { plateforme: string; handle: string; status: string }[];
  relevesAbonnes: number;
  /** Suppressions retrouvées dans le registre : instant et nombre de posts. */
  sortiesDePaie: { at: number; posts: number }[];
  postsRemisEnPaie: number;
  paliersBonus: number;
  messages: number;
  messagesMission: number;
  validations: number;
  echecsEnvoi: number;
  experiences: number;
  defis: number;
  fichiers: number;
  roles: string[];
}

function refus(message: string): never {
  throw new ConvexError(`Rattachement refusé : ${message}`);
}

const publicationsDe = (a: Doc<"assignments">): Id<"publications">[] => [
  ...new Set(
    [...(a.targets ?? []).map((t) => t.publicationId), a.publicationId].filter(
      (p): p is Id<"publications"> => p !== undefined,
    ),
  ),
];

/** Première publication réelle : l'ancre de paie que la fiche portait. */
function ancreDePaie(missions: readonly Doc<"assignments">[]): number | undefined {
  const dates = missions.flatMap((a) => {
    const cibles = (a.targets ?? []).flatMap((t) =>
      t.publishedAt === undefined ? [] : [t.publishedAt],
    );
    return cibles.length > 0 || a.publishedAt === undefined ? cibles : [a.publishedAt];
  });
  return dates.length === 0 ? undefined : Math.min(...dates);
}

/** Chaque période payée doit être un cycle de cette ancre (cf SÛRETÉ, 2). */
function verifierAncre(
  firstPostAt: number | undefined,
  paiements: readonly Doc<"payments">[],
  now: number,
): void {
  const payees = paiements.filter((p) => p.status === "paid").map((p) => p.period);
  if (payees.length === 0) return;
  if (firstPostAt === undefined) refus("des paiements réglés, mais aucune publication datée.");
  const cycles = new Set<string>();
  for (let k = 0; k <= cycleIndexOf(firstPostAt, now); k++) {
    cycles.add(cyclePeriodKey(cycleWindow(firstPostAt, k).cycleStart));
  }
  const horsCycle = payees.filter((p) => !cycles.has(p));
  if (horsCycle.length > 0) {
    refus(`ces périodes payées ne tombent sur aucun cycle : ${horsCycle.join(", ")}.`);
  }
}

/** Les comptes supprimés, déduits des posts qu'ils ont publiés. */
async function comptesARecreer(
  ctx: MutationCtx,
  projectId: Id<"projects">,
  missions: readonly Doc<"assignments">[],
  publications: ReadonlyMap<string, Doc<"publications">>,
): Promise<{ ancienId: Id<"comptes">; plateforme: Plateforme; handle: string }[]> {
  const vus = new Map<Id<"comptes">, { plateforme: Plateforme; handle: string } | null>();
  for (const a of missions) {
    if (a.accountId !== undefined && !vus.has(a.accountId)) vus.set(a.accountId, null);
    for (const t of a.targets ?? []) {
      if (t.accountId === undefined) continue;
      const pub = t.publicationId ? publications.get(t.publicationId) : undefined;
      const deja = vus.get(t.accountId) ?? null;
      if (!pub?.compte) {
        vus.set(t.accountId, deja);
        continue;
      }
      if (deja && (deja.plateforme !== pub.plateforme || deja.handle !== pub.compte)) {
        refus(`le compte ${t.accountId} a publié sous deux noms (${deja.handle}, ${pub.compte}).`);
      }
      vus.set(t.accountId, { plateforme: pub.plateforme, handle: pub.compte });
    }
  }
  const out: { ancienId: Id<"comptes">; plateforme: Plateforme; handle: string }[] = [];
  for (const [ancienId, compte] of vus) {
    // Encore là : il a été repris par quelqu'un d'autre, on n'y touche pas.
    if (await ctx.db.get(ancienId)) continue;
    if (!compte) refus(`le compte ${ancienId} n'a rien publié, son nom est introuvable.`);
    const pris = (
      await ctx.db
        .query("comptes")
        .withIndex("by_project_plateforme", (q) =>
          q.eq("projectId", projectId).eq("plateforme", compte.plateforme),
        )
        .collect()
    ).some((c) => c.handle.toLowerCase() === compte.handle.toLowerCase());
    if (pris) refus(`${compte.handle} (${compte.plateforme}) existe déjà sur le projet.`);
    out.push({ ancienId, ...compte });
  }
  return out;
}

async function rattacher(
  ctx: MutationCtx,
  args: ArgsRattachement,
): Promise<RapportRattachement> {
  const { ancienneFiche, projectId } = args;
  const now = Date.now();

  // ── 1. Lectures et refus ──────────────────────────────────────────────────
  if (await ctx.db.get(ancienneFiche)) refus("l'ancienne fiche existe encore.");
  const project = await ctx.db.get(projectId);
  if (!project) refus("projet introuvable.");
  const source = await ctx.db.get(args.ficheSource);
  if (!source?.userId) refus("la fiche source n'est reliée à aucun compte.");
  const userId = source.userId;
  if (!(await ctx.db.get(userId))) refus("le compte de la fiche source n'existe plus.");
  if (!(await ctx.db.get(args.acteur))) refus("acteur introuvable.");
  const fiches = await ctx.db
    .query("creators")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  if (fiches.some((c) => c.userId === userId || c.email === source.email)) {
    refus("cette personne a déjà une fiche sur le projet.");
  }

  const missions = await ctx.db
    .query("assignments")
    .withIndex("by_creator", (q) => q.eq("creatorId", ancienneFiche))
    .collect();
  if (missions.length === 0) refus("aucune mission ne porte cette ancienne fiche.");
  if (missions.some((a) => a.projectId !== projectId)) {
    refus("des missions de cette fiche sont sur un autre projet.");
  }
  const paiements = await ctx.db
    .query("payments")
    .withIndex("by_creator", (q) => q.eq("creatorId", ancienneFiche))
    .collect();
  const firstPostAt = ancreDePaie(missions);
  verifierAncre(firstPostAt, paiements, now);

  // Chaque publication est lue UNE fois : la même carte sert aux comptes et à la
  // paie (la limite de lectures par transaction est à portée d'un long historique).
  const publications = new Map<string, Doc<"publications">>();
  const missionDe = new Map<string, Doc<"assignments">>();
  for (const a of missions) {
    const pubs = await Promise.all(publicationsDe(a).map((id) => ctx.db.get(id)));
    for (const pub of pubs) {
      if (!pub || pub.projectId !== projectId) continue;
      publications.set(pub._id, pub);
      missionDe.set(pub._id, a);
    }
  }

  const aRecreer = await comptesARecreer(ctx, projectId, missions, publications);
  const reglages = new Map((args.comptes ?? []).map((c) => [c.ancienId, c]));
  for (const id of reglages.keys()) {
    if (!aRecreer.some((c) => c.ancienId === id)) refus(`réglage d'un compte inconnu : ${id}.`);
  }

  // Le registre des drapeaux : ce que la suppression a sorti de la paie.
  const sorties = new Map<number, Set<Id<"publications">>>();
  const drapeaux = await ctx.db
    .query("publicationFlagChanges")
    .withIndex("by_project_at", (q) => q.eq("projectId", projectId))
    .collect();
  for (const d of drapeaux) {
    if (d.flag !== "remunerated" || !d.before || d.after) continue;
    if (!publications.has(d.publicationId)) continue;
    const lot = sorties.get(d.at) ?? new Set();
    lot.add(d.publicationId);
    sorties.set(d.at, lot);
  }
  const aRemettre =
    args.sortieDePaieAt === undefined ? new Set<never>() : sorties.get(args.sortieDePaieAt);
  if (!aRemettre) refus("aucune sortie de paie à cet instant pour cette fiche.");
  for (const id of aRemettre) {
    if (assignmentCycleIsPaid(firstPostAt, missionDe.get(id)!, paiements)) {
      refus(`le post ${id} est dans un cycle déjà payé.`);
    }
  }

  await assertRefSlugFree(ctx, projectId, args.refSlug, ancienneFiche);
  const payCurrency = normalizeCurrency(args.payCurrency) ?? undefined;
  if (args.payCurrency !== undefined && payCurrency === undefined) refus("devise inconnue.");
  if (args.bonusPricingId !== undefined) {
    const grille = await ctx.db.get(args.bonusPricingId);
    if (!grille || grille.projectId !== projectId) refus("grille de paliers d'un autre projet.");
    if (pricingPayCurrency(grille, project) !== creatorPayCurrency({ payCurrency }, project)) {
      refus("la grille de paliers n'est pas dans la devise de la fiche.");
    }
  }

  const membership = await ctx.db
    .query("memberships")
    .withIndex("by_user_project", (q) => q.eq("userId", userId).eq("projectId", projectId))
    .first();
  const roles = withPortalRole(membership ? rolesOf(membership) : new Set(), "creator");
  const probleme = roleSetProblem(roles);
  if (probleme) refus(probleme);

  // ── 2. La fiche, son accès, ses comptes ───────────────────────────────────
  const nouvelleFiche = await ctx.db.insert("creators", {
    projectId,
    userId,
    name: source.name,
    email: source.email,
    phone: source.phone,
    locale: source.locale,
    timezone: source.timezone,
    timezoneSource: source.timezoneSource,
    paymentMethod: source.paymentMethod,
    paymentDetails: source.paymentDetails,
    status: "active",
    refSlug: normalizeRef(args.refSlug ?? null) ?? undefined,
    bonusPricingId: args.bonusPricingId,
    payCurrency,
    firstPostAt,
    // La fiche n'est pas « nouvelle » : une création datée d'aujourd'hui ferait
    // passer les ventes d'avant pour des ventes sans personne derrière la ref.
    createdAt: Math.min(firstPostAt ?? now, ...missions.map((a) => a.createdAt)),
  });
  if (membership) {
    await ctx.db.patch(membership._id, { roles, role: undefined });
  } else {
    await ctx.db.insert("memberships", { userId, projectId, roles });
  }

  const nouveauCompte = new Map<Id<"comptes">, Id<"comptes">>();
  const comptes: RapportRattachement["comptes"] = [];
  let relevesAbonnes = 0;
  for (const { ancienId, plateforme, handle } of aRecreer) {
    const r = reglages.get(ancienId);
    const status = r?.status ?? "actif";
    const id = await ctx.db.insert("comptes", {
      projectId,
      handle,
      plateforme,
      notes: "",
      status,
      actif: status === "actif",
      creatorId: nouvelleFiche,
      ...(r?.url ? { url: r.url } : {}),
      ...(r?.targetCountry
        ? { targetCountry: r.targetCountry, targetCountrySource: "admin" as const }
        : {}),
    });
    nouveauCompte.set(ancienId, id);
    comptes.push({ plateforme, handle, status });
    const releves = await ctx.db
      .query("accountProfileSnapshots")
      .withIndex("by_compte_capturedAt", (q) => q.eq("compteId", ancienId))
      .collect();
    for (const s of releves) await ctx.db.patch(s._id, { compteId: id });
    relevesAbonnes += releves.length;
  }

  // ── 3. Tout ce qui portait l'ancien id ────────────────────────────────────
  for (const a of missions) {
    await patcherMission(ctx, a._id, {
      creatorId: nouvelleFiche,
      creatorNameSnapshot: undefined,
      ...(a.accountId && nouveauCompte.has(a.accountId)
        ? { accountId: nouveauCompte.get(a.accountId) }
        : {}),
      ...(a.targets
        ? {
            targets: a.targets.map((t) =>
              t.accountId && nouveauCompte.has(t.accountId)
                ? { ...t, accountId: nouveauCompte.get(t.accountId) }
                : t,
            ),
          }
        : {}),
    });
  }
  for (const p of paiements) {
    await ctx.db.patch(p._id, { creatorId: nouvelleFiche, creatorNameSnapshot: undefined });
  }

  const paliers = await ctx.db
    .query("bonusUnlocks")
    .withIndex("by_creator", (q) => q.eq("creatorId", ancienneFiche))
    .collect();
  for (const l of paliers) await ctx.db.patch(l._id, { creatorId: nouvelleFiche });

  const participations = await ctx.db
    .query("challengeParticipants")
    .withIndex("by_creator", (q) => q.eq("creatorId", ancienneFiche))
    .collect();
  for (const l of participations) await ctx.db.patch(l._id, { creatorId: nouvelleFiche });
  const victoires = await ctx.db
    .query("challengeWins")
    .withIndex("by_creator", (q) => q.eq("creatorId", ancienneFiche))
    .collect();
  for (const l of victoires) await ctx.db.patch(l._id, { creatorId: nouvelleFiche });

  const messages = await ctx.db
    .query("creatorMessages")
    .withIndex("by_creator_envoye", (q) => q.eq("creatorId", ancienneFiche))
    .collect();
  for (const l of messages) await ctx.db.patch(l._id, { creatorId: nouvelleFiche });

  const fichiers = await ctx.db
    .query("snytchDriveFiles")
    .withIndex("by_creator", (q) => q.eq("creatorId", ancienneFiche))
    .collect();
  for (const l of fichiers) await ctx.db.patch(l._id, { creatorId: nouvelleFiche });

  // Sans index par créatrice : lues par projet, puis filtrées.
  const messagesMission = (
    await ctx.db
      .query("missionMessages")
      .withIndex("by_project_at", (q) => q.eq("projectId", projectId))
      .collect()
  ).filter((l) => l.creatorId === ancienneFiche);
  for (const l of messagesMission) await ctx.db.patch(l._id, { creatorId: nouvelleFiche });
  const validations = (
    await ctx.db
      .query("videoReviews")
      .withIndex("by_project_decidedAt", (q) => q.eq("projectId", projectId))
      .collect()
  ).filter((l) => l.creatorId === ancienneFiche);
  for (const l of validations) await ctx.db.patch(l._id, { creatorId: nouvelleFiche });
  const echecsEnvoi = (
    await ctx.db
      .query("videoSendFailures")
      .withIndex("by_project_at", (q) => q.eq("projectId", projectId))
      .collect()
  ).filter((l) => l.creatorId === ancienneFiche);
  for (const l of echecsEnvoi) await ctx.db.patch(l._id, { creatorId: nouvelleFiche });
  const experiences = (
    await ctx.db
      .query("hookExperiments")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect()
  ).filter((x) => x.cellules.some((c) => c.creatorId === ancienneFiche));
  for (const x of experiences) {
    await ctx.db.patch(x._id, {
      cellules: x.cellules.map((c) =>
        c.creatorId === ancienneFiche ? { ...c, creatorId: nouvelleFiche } : c,
      ),
    });
  }

  // ── 4. La paie, puis le registre d'activité ───────────────────────────────
  const postsRemisEnPaie = await repayPostsOfReattachedCreator(
    ctx,
    [...aRemettre].map((id) => publications.get(id)!),
    args.acteur,
  );
  const fiche = await ctx.db.get(nouvelleFiche);
  if (fiche) await remplirActivite(ctx, fiche);

  const rapport: RapportRattachement = {
    simulation: args.commit !== true,
    nouvelleFiche,
    firstPostAt: firstPostAt ?? null,
    missions: missions.length,
    paiements: paiements.length,
    comptes,
    relevesAbonnes,
    sortiesDePaie: [...sorties]
      .map(([at, lot]) => ({ at, posts: lot.size }))
      .sort((x, y) => x.at - y.at),
    postsRemisEnPaie,
    paliersBonus: paliers.length,
    messages: messages.length,
    messagesMission: messagesMission.length,
    validations: validations.length,
    echecsEnvoi: echecsEnvoi.length,
    experiences: experiences.length,
    defis: participations.length + victoires.length,
    fichiers: fichiers.length,
    roles,
  };

  const { attendu } = args;
  if (args.commit === true && !attendu) refus("`attendu` est obligatoire pour écrire.");
  if (
    attendu &&
    (attendu.missions !== rapport.missions ||
      attendu.paiements !== rapport.paiements ||
      attendu.postsRemisEnPaie !== rapport.postsRemisEnPaie)
  ) {
    refus(
      `volumes différents de l'attendu (${rapport.missions} missions, ` +
        `${rapport.paiements} paiements, ${rapport.postsRemisEnPaie} posts remis en paie).`,
    );
  }

  // Dans leur PROPRE transaction : le cumul de vues relit tout l'historique, et
  // il est juste dès que celle-ci est écrite — l'ordre d'arrivée ne change rien.
  await ctx.scheduler.runAfter(0, internal.bonusSync.syncBonusForCreator, {
    projectId,
    creatorId: nouvelleFiche,
  });
  await ctx.scheduler.runAfter(0, internal.snytchDrive.ensureCreatorFolder, {
    creatorId: nouvelleFiche,
  });

  // LE RETOUR EN ARRIÈRE DE LA SIMULATION : lever annule toute la transaction.
  if (rapport.simulation) throw new ConvexError({ ...rapport });
  return rapport;
}

export const rattacherHistorique = internalMutation({
  args: argsRattachement,
  handler: async (ctx, args): Promise<RapportRattachement> => rattacher(ctx, args),
});

/** La même, pour les tests e2e : injoignable en production (gate E2E_SECRET). */
export const e2eRattacherHistorique = e2eMutation({
  args: argsRattachement,
  handler: async (ctx, args): Promise<RapportRattachement> => rattacher(ctx, args),
});
