import { describe, it, expect } from "vitest";
import { postPayBlock, payBlockNeedsAccount, type PayBlockPost } from "../convex/missionPayBlock";
import {
  unavailabilityOf,
  TIKTOK_SELF_SEE_LABEL,
  TIKTOK_DELETED_LABEL,
  SNAPCHAT_GONE_LABEL,
} from "../convex/postUnavailable";
import { refusalLabel, SELF_SEE_STATUS_CODE, CROSS_BORDER_STATUS_CODE } from "../convex/tiktokPublicPage";
import { scFailureReason } from "../convex/scrapeCreatorsViews";

/**
 * UN MAUVAIS POST ET LA MISSION N'EST PAS PAYÉE — arbitrage du 01/12/2026.
 *
 * Les entrées ont la FORME de l'export prod du 01/12 : motifs tels que le relevé
 * les écrit, drapeaux avec leurs vrais champs, séries d'échecs à 20-29 nuits.
 */

/** Relevé réussi le 08/11/2026 (Paris), comme un post vu public avant le ban. */
const RELEVE_AVANT_BAN = 1_794_150_000_000;

/** Un post sain, relevé, rémunéré (ni chauffe, ni drapeau). */
const SAIN: PayBlockPost = {
  isWarmup: false,
  latestSnapshotAt: RELEVE_AVANT_BAN,
};

describe("postPayBlock — ce qui fait tomber une mission", () => {
  it("un post sain ne bloque rien", () => {
    expect(postPayBlock(SAIN, false)).toBeNull();
  });

  it("DOUBLON : le lien d'une autre mission (cas réel : un même reel collé sur 7 missions)", () => {
    const post: PayBlockPost = {
      isWarmup: false,
      duplicateOf: { publicationId: "j97a1keeperpublication00000000a2", at: 1_795_209_358_702 },
      collectFailureStreak: 1,
      lastCollectFailureReason: "lien déjà rattaché à une autre mission",
    };
    expect(postPayBlock(post, false)).toBe("doublon");
  });

  it("AUTRE COMPTE : post prouvé à quelqu'un d'autre (un reel d'un compte tiers)", () => {
    const post: PayBlockPost = {
      isWarmup: false,
      foreignOwner: { at: 1_794_438_563_470, username: "maelys.conseils02" },
      collectFailureStreak: 12,
      lastCollectFailureReason: "ScrapeCreators en erreur (404) — Post not found",
    };
    expect(postPayBlock(post, false)).toBe("autre_compte");
  });

  it("PRIVÉ jamais vu public (TikTok du 11/11, 20 nuits « visible par son autrice »)", () => {
    const post: PayBlockPost = {
      isWarmup: false,
      collectFailureStreak: 20,
      lastCollectFailureReason: TIKTOK_SELF_SEE_LABEL,
    };
    expect(postPayBlock(post, false)).toBe("privee");
    // Compte banni ensuite : jamais vu public, il reste fautif.
    expect(postPayBlock(post, true)).toBe("privee");
  });

  it("SUPPRIMÉ après relevé sur un compte VIVANT (82 vues relevées, puis supprimé)", () => {
    const post: PayBlockPost = {
      isWarmup: false,
      latestSnapshotAt: RELEVE_AVANT_BAN,
      collectFailureStreak: 9,
      lastCollectFailureReason: TIKTOK_DELETED_LABEL,
    };
    expect(postPayBlock(post, false)).toBe("supprimee");
  });

  it("vu public PUIS tombé avec son compte archivé (ban du 12/11) : pas fautif", () => {
    const post: PayBlockPost = {
      isWarmup: false,
      latestSnapshotAt: RELEVE_AVANT_BAN,
      collectFailureStreak: 19,
      lastCollectFailureReason: TIKTOK_SELF_SEE_LABEL,
    };
    expect(postPayBlock(post, true)).toBeNull();
    // Le même post sur un compte vivant, lui, l'est.
    expect(postPayBlock(post, false)).toBe("privee");
  });

  it("panne de RELEVÉ, pas de la plateforme : payé (on ne sait pas)", () => {
    for (const reason of [
      "Apify n'a pas rendu le post (aucun repli sur cette plateforme)",
      "crédit ScrapeCreators épuisé",
      "ScrapeCreators n'a pas rendu le post (privé, supprimé, ou photo sans vues)",
      "Apify en erreur (502) — Bad Gateway",
      "bloqué hors de sa région par TikTok",
    ]) {
      expect(
        postPayBlock({ isWarmup: false, collectFailureStreak: 21, lastCollectFailureReason: reason }, false),
        reason,
      ).toBeNull();
    }
  });

  it("un motif d'échec RESTÉ après un relevé réussi (série remise à zéro) ne bloque pas", () => {
    expect(
      postPayBlock(
        {
          isWarmup: false,
          latestSnapshotAt: RELEVE_AVANT_BAN,
          collectFailureStreak: 0,
          lastCollectFailureReason: TIKTOK_SELF_SEE_LABEL,
        },
        false,
      ),
    ).toBeNull();
  });

  it("un post de CHAUFFE ne juge rien, même en doublon ou privé", () => {
    expect(
      postPayBlock(
        { isWarmup: true, duplicateOf: { publicationId: "x", at: 1 }, collectFailureStreak: 3 },
        false,
      ),
    ).toBeNull();
    expect(
      postPayBlock(
        { isWarmup: true, collectFailureStreak: 3, lastCollectFailureReason: TIKTOK_SELF_SEE_LABEL },
        false,
      ),
    ).toBeNull();
  });

  it("un post de chauffe RÉMUNÉRÉ (exception historique) juge comme un post payé", () => {
    expect(
      postPayBlock(
        { isWarmup: true, remunere: true, collectFailureStreak: 3, lastCollectFailureReason: TIKTOK_DELETED_LABEL },
        false,
      ),
    ).toBe("supprimee");
  });
});

describe("payBlockNeedsAccount — la fiche du compte n'est lue que si elle tranche", () => {
  it("vrai pour un post relevé puis déclaré privé", () => {
    expect(
      payBlockNeedsAccount({
        latestSnapshotAt: RELEVE_AVANT_BAN,
        collectFailureStreak: 19,
        lastCollectFailureReason: TIKTOK_SELF_SEE_LABEL,
      }),
    ).toBe(true);
  });

  it("faux sinon : jamais relevé, sain, ou panne de relevé", () => {
    expect(
      payBlockNeedsAccount({ collectFailureStreak: 20, lastCollectFailureReason: TIKTOK_SELF_SEE_LABEL }),
    ).toBe(false);
    expect(payBlockNeedsAccount(SAIN)).toBe(false);
    expect(
      payBlockNeedsAccount({
        latestSnapshotAt: RELEVE_AVANT_BAN,
        collectFailureStreak: 4,
        lastCollectFailureReason: "crédit ScrapeCreators épuisé",
      }),
    ).toBe(false);
  });
});

/**
 * Les motifs sont du TEXTE écrit par les relevés. Ce bloc lie la règle de paie
 * à ce que les producteurs écrivent réellement : reformuler un motif chez eux
 * sans passer par convex/postUnavailable fait rougir ici.
 */
describe("unavailabilityOf — lit ce que les relevés écrivent", () => {
  it("refus TikTok : privé, supprimé, inexistant", () => {
    expect(unavailabilityOf(refusalLabel(SELF_SEE_STATUS_CODE, "item_privacy_authorization&status_self_see"))).toBe(
      "privee",
    );
    expect(unavailabilityOf(refusalLabel(SELF_SEE_STATUS_CODE, "status_deleted"))).toBe("supprimee");
    expect(unavailabilityOf(refusalLabel(10_216, "item doesn't exist"))).toBe("supprimee");
    // Code seul, message absent : le repli dit « privé ».
    expect(unavailabilityOf(refusalLabel(SELF_SEE_STATUS_CODE, ""))).toBe("privee");
  });

  it("refus TikTok qui n'en est pas un : restriction de région, code inconnu", () => {
    expect(unavailabilityOf(refusalLabel(CROSS_BORDER_STATUS_CODE, "cross_border_violation"))).toBeNull();
    expect(unavailabilityOf(refusalLabel(10_000, "unknown"))).toBeNull();
  });

  it("ScrapeCreators 404, seul ou derrière l'échec de la page TikTok", () => {
    const motif = scFailureReason({ status: 404, message: "Post not found" });
    expect(motif).toBe("ScrapeCreators en erreur (404) — Post not found");
    expect(unavailabilityOf(motif)).toBe("supprimee");
    expect(
      unavailabilityOf(
        `webapp.video-detail absent ; ${scFailureReason({ status: 404, message: "Video not found" })}`,
      ),
    ).toBe("supprimee");
    // Les autres statuts ScrapeCreators sont des pannes.
    expect(unavailabilityOf(scFailureReason({ status: 500, message: "Internal error" }))).toBeNull();
    expect(unavailabilityOf(scFailureReason({ status: 402, message: "Payment required" }))).toBeNull();
  });

  it("Snapchat 404, et rien du tout", () => {
    expect(unavailabilityOf(SNAPCHAT_GONE_LABEL)).toBe("supprimee");
    expect(unavailabilityOf("Snapchat sert la page sans la vidéo (Spotlight retiré ou pas encore public)")).toBeNull();
    expect(unavailabilityOf(undefined)).toBeNull();
    expect(unavailabilityOf("")).toBeNull();
  });
});
