/**
 * QUI UTILISE QUEL BARÈME — le calcul derrière les onglets « En service /
 * Dormants / Jamais servis » et les pastilles de créateurs de l'écran Barèmes.
 *
 * Pur (aucun accès base), dans convex/ pour être partagé avec l'écran comme
 * convex/moneyFormat.ts : la query `pricing.listPricingUsage` lui passe les
 * lignes déjà lues, et les tests le nourrissent à la main.
 *
 * Deux sources disent qu'un créateur « est sur » un barème, et l'écran les
 * distingue parce qu'elles ne disent pas la même chose :
 *   - la FICHE (`creators.bonusPricingId`) : le barème qu'on lui a posé ;
 *   - ses MISSIONS (`assignments.pricingSnapshot.pricingId`) : celui qui la
 *     paie vraiment, figé à l'attribution.
 * Un barème sur la fiche sans aucune mission dessus se dessine en pointillés.
 */

/**
 * Fenêtre de « récent » : une mission plus vieille ne fait plus vivre un barème.
 * Elle regarde le PASSÉ seul — une mission datée de demain compte dans « à
 * venir », jamais aussi dans « sur 30 jours » (sinon 3 faites + 6 à venir se
 * lisaient « 9 sur 30 jours · 6 à venir »).
 */
export const USAGE_WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;

export type PricingUsage = "service" | "dormant" | "jamais";

export type UsageCreatorStatus = "invited" | "onboarding" | "active" | "paused" | "churned";

export type UsageAssignment = {
  pricingId: string | null | undefined;
  creatorId: string;
  status: string;
  /** Jour de la mission : publication si connue, sinon échéance. */
  day: number;
};

export type UsageCreator = {
  _id: string;
  name: string;
  status: UsageCreatorStatus;
  bonusPricingId: string | null | undefined;
};

export type PricingPerson = {
  creatorId: string;
  name: string;
  status: UsageCreatorStatus;
  /** Ce barème est celui posé sur sa fiche. */
  onFiche: boolean;
  /** Missions (non annulées) sur ce barème, datées des 30 derniers jours (passé seul). */
  missions30: number;
  /** Missions sur ce barème pas encore publiées (à tourner ou à publier). */
  upcoming: number;
  /**
   * Il a au moins une mission vivante sur ce barème : datée des 30 derniers
   * jours OU d'après (une vidéo en validation pour demain compte), ou à venir.
   * C'est ce qui rend sa pastille pleine — les deux chiffres ne suffisent pas.
   */
  hasMissions: boolean;
};

export type PricingUsageRow = {
  pricingId: string;
  usage: PricingUsage;
  /** Jour de la dernière mission non annulée, quel qu'en soit le créateur. */
  lastMissionAt: number | null;
  /** Créateur de cette dernière mission — null s'il n'existe plus ou est hors périmètre. */
  lastCreatorName: string | null;
  /** Défi OUVERT qui paie avec ce barème : il le garde en service sans mission. */
  challengeName: string | null;
  /** Missions du barème sur les 30 derniers jours / à venir, TOUS créateurs (même non nommés). */
  missions30: number;
  upcoming: number;
  people: PricingPerson[];
};

export type CreatorUsageRow = {
  creatorId: string;
  name: string;
  status: UsageCreatorStatus;
  bonusPricingId: string | null;
  missions30: number;
  upcoming: number;
};

/** Le jour d'une mission : la publication prévue, sinon l'échéance de production. */
export function missionDay(a: { postDate?: number | null; dueDate: number }): number {
  return a.postDate ?? a.dueDate;
}

function isUpcoming(status: string): boolean {
  return status === "todo" || status === "to_publish";
}

const STATUS_ORDER: Record<UsageCreatorStatus, number> = {
  active: 0,
  onboarding: 1,
  invited: 1,
  paused: 2,
  churned: 3,
};

/** Les plus chargés d'abord, puis les actifs avant les arrêtés, puis l'alphabet. */
function comparePeople(a: PricingPerson, b: PricingPerson): number {
  return (
    b.missions30 + b.upcoming - (a.missions30 + a.upcoming) ||
    STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
    a.name.localeCompare(b.name, "fr")
  );
}

export function summarizePricingUsage({
  pricingIds,
  assignments,
  creators,
  activeChallenges,
  now,
  inScope = () => true,
}: {
  pricingIds: readonly string[];
  assignments: readonly UsageAssignment[];
  creators: readonly UsageCreator[];
  activeChallenges: readonly { name: string; pricingId: string }[];
  now: number;
  /** Périmètre du lecteur : un créateur hors périmètre n'est jamais NOMMÉ. */
  inScope?: (creatorId: string) => boolean;
}): { pricings: PricingUsageRow[]; creators: CreatorUsageRow[] } {
  const since = now - USAGE_WINDOW_DAYS * DAY_MS;
  const byId = new Map(creators.map((c) => [c._id, c]));

  type Acc = {
    recent: number;
    upcoming: number;
    /** Missions datées de la fenêtre ou d'après : ce qui garde le barème en service. */
    live: number;
    last: number | null;
    lastCreatorId: string | null;
    perCreator: Map<string, { missions30: number; upcoming: number; live: number }>;
  };
  const acc = new Map<string, Acc>();
  const perCreatorTotal = new Map<string, { missions30: number; upcoming: number }>();

  for (const a of assignments) {
    if (a.status === "cancelled") continue;
    const live = a.day >= since ? 1 : 0;
    const recent = live && a.day <= now ? 1 : 0;
    const up = isUpcoming(a.status) ? 1 : 0;
    const tot = perCreatorTotal.get(a.creatorId) ?? { missions30: 0, upcoming: 0 };
    tot.missions30 += recent;
    tot.upcoming += up;
    perCreatorTotal.set(a.creatorId, tot);

    if (!a.pricingId) continue;
    const row: Acc = acc.get(a.pricingId) ?? {
      recent: 0,
      upcoming: 0,
      live: 0,
      last: null,
      lastCreatorId: null,
      perCreator: new Map(),
    };
    row.recent += recent;
    row.upcoming += up;
    row.live += live;
    if (row.last === null || a.day > row.last) {
      row.last = a.day;
      row.lastCreatorId = a.creatorId;
    }
    const mine = row.perCreator.get(a.creatorId) ?? { missions30: 0, upcoming: 0, live: 0 };
    mine.missions30 += recent;
    mine.upcoming += up;
    mine.live += live;
    row.perCreator.set(a.creatorId, mine);
    acc.set(a.pricingId, row);
  }

  const challengeOf = new Map<string, string>();
  for (const c of activeChallenges) {
    if (!challengeOf.has(c.pricingId)) challengeOf.set(c.pricingId, c.name);
  }

  const pricings = pricingIds.map((pricingId): PricingUsageRow => {
    const row = acc.get(pricingId);
    const people = new Map<string, PricingPerson>();
    for (const c of creators) {
      if (c.bonusPricingId !== pricingId || !inScope(c._id)) continue;
      people.set(c._id, {
        creatorId: c._id,
        name: c.name,
        status: c.status,
        onFiche: true,
        missions30: 0,
        upcoming: 0,
        hasMissions: false,
      });
    }
    for (const [creatorId, n] of row?.perCreator ?? []) {
      const c = byId.get(creatorId);
      // Supprimé, ou hors du périmètre du lecteur : ses missions comptent pour
      // l'usage du barème, mais on ne le nomme pas.
      if (!c || !inScope(creatorId)) continue;
      const known = people.get(creatorId);
      const hasMissions = n.live > 0 || n.upcoming > 0;
      if (known) {
        known.missions30 = n.missions30;
        known.upcoming = n.upcoming;
        known.hasMissions = hasMissions;
      } else if (hasMissions) {
        people.set(creatorId, {
          creatorId,
          name: c.name,
          status: c.status,
          onFiche: false,
          missions30: n.missions30,
          upcoming: n.upcoming,
          hasMissions,
        });
      }
    }
    const challengeName = challengeOf.get(pricingId) ?? null;
    const usage: PricingUsage =
      (row && (row.live > 0 || row.upcoming > 0)) || challengeName
        ? "service"
        : row?.last != null
          ? "dormant"
          : "jamais";
    const last = row?.lastCreatorId ? byId.get(row.lastCreatorId) : undefined;
    return {
      pricingId,
      usage,
      lastMissionAt: row?.last ?? null,
      lastCreatorName: last && inScope(last._id) ? last.name : null,
      challengeName,
      missions30: row?.recent ?? 0,
      upcoming: row?.upcoming ?? 0,
      people: [...people.values()].sort(comparePeople),
    };
  });

  const creatorRows = creators
    .filter((c) => inScope(c._id))
    .map((c): CreatorUsageRow => {
      const n = perCreatorTotal.get(c._id) ?? { missions30: 0, upcoming: 0 };
      return {
        creatorId: c._id,
        name: c.name,
        status: c.status,
        bonusPricingId: c.bonusPricingId ?? null,
        missions30: n.missions30,
        upcoming: n.upcoming,
      };
    });

  return { pricings, creators: creatorRows };
}

/** Onglets de la vue « Par créateur ». Un créateur est dans un seul. */
export type CreatorTab = "actifs" | "pause" | "sans" | "arretes";

export function creatorTab(c: { status: UsageCreatorStatus; bonusPricingId: string | null }): CreatorTab {
  if (c.status === "churned") return "arretes";
  if (!c.bonusPricingId) return "sans";
  if (c.status === "paused") return "pause";
  return "actifs";
}

/** Le plus chargé en haut, puis l'alphabet. */
export function compareCreatorRows(a: CreatorUsageRow, b: CreatorUsageRow): number {
  return (
    b.missions30 + b.upcoming - (a.missions30 + a.upcoming) ||
    a.name.localeCompare(b.name, "fr")
  );
}

/** Nom comparable : accents, casse et espaces ne séparent pas deux écritures. */
export function searchKey(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Ce qui compose le tarif d'un barème, dans l'ordre où on le dit :
 * le fixe pour N vidéos, le CPM, puis le bonus (par vidéo, sinon les paliers).
 * Les MOTS sont à l'écran, qui les met en forme (« 300 € pour 30 vidéos +
 * bonus de vues ») : ce module est dans le périmètre traduit, l'écran admin
 * non. Une liste vide = rien de payé.
 */
export type TermPart =
  | { kind: "fixe"; amount: number; videos: number }
  | { kind: "cpm"; amount: number }
  | { kind: "videoBonus" }
  | { kind: "tiers" };

export function termParts(p: {
  montantFixe: number;
  nbVideosCible: number;
  tauxCPM: number;
  hasVideoBonus: boolean;
  hasTiers: boolean;
}): TermPart[] {
  const parts: TermPart[] = [];
  if (p.montantFixe > 0) parts.push({ kind: "fixe", amount: p.montantFixe, videos: p.nbVideosCible });
  if (p.tauxCPM > 0) parts.push({ kind: "cpm", amount: p.tauxCPM });
  if (p.hasVideoBonus) parts.push({ kind: "videoBonus" });
  else if (p.hasTiers) parts.push({ kind: "tiers" });
  return parts;
}

/** Montant rond sans « ,00 », sinon au centime : 300 € mais 1,50 $. */
export function wholeOrCents(
  n: number,
  whole: (n: number) => string,
  cents: (n: number) => string,
): string {
  return Number.isInteger(n) ? whole(n) : cents(n);
}
