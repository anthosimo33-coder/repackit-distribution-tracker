import { ConvexHttpClient } from "convex/browser";
import { test, expect } from "./fixtures/auth-fixture";
import { createE2eClient, E2E_SECRET } from "./helpers/authed-client";
import { availableTarget } from "./helpers/targets";
import { createFormatWithRate } from "./helpers/formats";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { config } from "dotenv";

config({ path: ".env.local" });

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) throw new Error("NEXT_PUBLIC_CONVEX_URL not set");
const admin = createE2eClient(convexUrl);
const DAY = 86_400_000;

/** Le code d'un refus serveur (ConvexError structurée), ou « (aucun refus) ». */
async function refus(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const data = (e as { data?: unknown }).data;
    if (data && typeof data === "object" && "code" in data) return String((data as { code: string }).code);
    return e instanceof Error ? e.message : String(e);
  }
  return "(aucun refus)";
}

/**
 * DEVISE DU BARÈME D'UN DÉFI — un défi paie dans la devise de son barème, et
 * un créateur n'a qu'une devise de paie.
 *
 * Le cas d'origine : un défi monté sur un barème créé en dollars (défaut du
 * projet) pour des créateurs déjà payés en euros. Chacun se faisait refuser
 * « Je prends ce script » avec un message d'admin, et la devise du barème ne
 * se corrigeait plus, parce qu'un défi le référençait.
 *
 * Ce que la spec prouve :
 *  1. un créateur payé dans une autre devise n'entre plus dans le défi ;
 *  2. celui qui y est déjà lit un message pour LUI, pas « choisis un barème » ;
 *  3. le barème refuse de changer de devise tant qu'un participant est payé
 *     dans l'ancienne ;
 *  4. un défi SANS vidéo ni victoire ne fige plus la devise de son barème —
 *     on la corrige, et le créateur prend le script ;
 *  5. dès que le défi porte une vidéo, la devise est figée.
 */
test.describe("Défi : la devise de son barème", () => {
  test("participants, message au créateur, devise corrigible tant que rien n'est engagé", async () => {
    test.setTimeout(180_000);
    const ts = Date.now();
    const slug = `e2e-defi-devise-${ts}`;
    const nom = `E2E Défi devise ${ts}`;
    const { projectId } = (await admin.mutation(api.projects.e2eEnsureProjectBySlug, {
      secret: E2E_SECRET,
      slug,
      name: nom,
    })) as { projectId: Id<"projects"> };

    try {
      // ── Paie en dollars, revenu en euros : les deux devises sont admises ──────
      await admin.mutation(api.whopSync.e2eSetProjectWhop, {
        secret: E2E_SECRET,
        projectId,
        whop: { companyId: `biz_e2e_defi_devise_${ts}`, apiKeyEnvVar: "WHOP_API_KEY_E2E_ABSENTE" },
      });
      await admin.mutation(api.projects.e2eSetProjectCurrency, {
        secret: E2E_SECRET,
        projectId,
        payCurrency: "usd",
        fxRateToRevenue: 0.86,
      });
      // La devise du revenu se lit sur les paiements : sans l'un d'eux, l'euro
      // n'est pas convertible et le barème en euros serait refusé.
      await admin.mutation(api.whopSync.e2eSeedWhopPayment, {
        secret: E2E_SECRET,
        projectId,
        whopId: `pay_e2e_defi_devise_${ts}`,
        status: "paid",
        grossAmount: 1999,
        netAmount: 1873.42,
        paidAt: Date.now(),
        currency: "eur",
      });

      async function createur(prenom: string, cle: string) {
        const email = `e2e-defi-devise-${cle}-${ts}@repackit.test`;
        const { creatorId, token } = await admin.mutation(api.creators.inviteCreator, {
          projectId,
          name: `[E2E_TEST] ${prenom} ${ts}`,
          email,
        });
        const client = new ConvexHttpClient(convexUrl!);
        const res = await client.action(api.auth.signIn, {
          provider: "password",
          params: { email, password: `defi-devise-${ts}-12345`, flow: "signUp", inviteToken: token },
        });
        client.setAuth(res.tokens!.token);
        return { creatorId, client };
      }
      const camille = await createur("Camille Roux", "camille");
      const ethan = await createur("Ethan Brooks", "ethan");

      const bareme = (name: string, currency: string) =>
        admin.mutation(api.pricing.createPricing, {
          projectId,
          name: `[E2E_TEST] ${name} ${ts}`,
          currency,
          montantFixe: 0,
          nbVideosCible: 1,
          tauxCPM: 1,
        });
      const { pricingId: eur } = await bareme("FR CPM", "eur");
      const { pricingId: usd } = await bareme("US CPM", "usd");
      // Le barème du défi : en dollars, comme le défaut d'un barème créé à l'écran.
      const nomDefi = `[E2E_TEST] Défi CPM ${ts}`;
      const { pricingId: baremeDefi } = await admin.mutation(api.pricing.createPricing, {
        projectId,
        name: nomDefi,
        montantFixe: 0,
        nbVideosCible: 1,
        tauxCPM: 1,
      });
      const passeEn = (currency: string) =>
        admin.mutation(api.pricing.updatePricing, {
          projectId,
          id: baremeDefi,
          name: nomDefi,
          currency,
          montantFixe: 0,
          nbVideosCible: 1,
          tauxCPM: 1,
        });

      const defi = async (tag: string) =>
        (
          await admin.mutation(api.challenges.createChallenge, {
            projectId,
            name: `[E2E_TEST] Défi ${tag} ${ts}`,
            targetViews: 50_000,
            mode: "cumulative",
            reward: { type: "cash", amount: 100 },
            winnerRule: { kind: "first" },
            deadline: Date.now() + 14 * DAY,
            pricingId: baremeDefi,
            script: "[E2E_TEST] script du défi",
          })
        ).challengeId;
      const participants = (id: Id<"challenges">, creatorIds: Id<"creators">[]) =>
        admin.mutation(api.challenges.setChallengeParticipants, { projectId, id, creatorIds });

      // Tous deux VIERGES : ils entrent dans le défi en dollars sans refus.
      const noel = await defi("Noël");
      await participants(noel, [camille.creatorId, ethan.creatorId]);

      // Puis chacun est payé ailleurs : Camille en euros, Ethan en dollars.
      const formatId = await createFormatWithRate(admin, {
        projectId,
        name: `[E2E_TEST] Défi devise ${ts}`,
        type: "short",
        rateModel: { basePerPost: 0 },
      });
      const cible = (c: { creatorId: Id<"creators"> }, handle: string) =>
        availableTarget({ e2eClient: admin, creatorId: c.creatorId, platform: "TikTok", handle });
      async function attribue(c: { creatorId: Id<"creators"> }, pricingId: Id<"pricings">, handle: string) {
        await admin.mutation(api.assignments.assignFormat, {
          projectId,
          formatId,
          creatorId: c.creatorId,
          targets: [await cible(c, handle)],
          postsPerCreator: 1,
          dueDate: Date.now() + 7 * DAY,
          pricingId,
        });
      }
      await attribue(camille, eur, `@camille.roux_${ts}`);
      await attribue(ethan, usd, `@ethan.brooks_${ts}`);
      const deviseDe = async (id: Id<"creators">) =>
        (await admin.query(api.creators.getCreator, { projectId, id }))!.payCurrency;
      expect(await deviseDe(camille.creatorId)).toBe("eur");
      expect(await deviseDe(ethan.creatorId)).toBe("usd");

      // ── 1. Un créateur payé en euros n'ENTRE plus dans un défi en dollars ─────
      const autre = await defi("Nouvel an");
      expect(await refus(participants(autre, [camille.creatorId]))).toBe(
        "ERR_CHALLENGE_PARTICIPANT_CURRENCY_MISMATCH",
      );
      // Celui qui y est DÉJÀ n'empêche pas de réenregistrer la liste.
      await participants(noel, [camille.creatorId, ethan.creatorId]);

      // ── 2. Le créateur bloqué lit un message pour lui ─────────────────────────
      await admin.mutation(api.challenges.openChallenge, { projectId, id: noel });
      const prend = async (c: { creatorId: Id<"creators">; client: ConvexHttpClient }, handle: string) =>
        c.client.mutation(api.challengePortal.startChallengeVideo, {
          projectId,
          challengeId: noel,
          targets: [await cible(c, handle)],
        });
      expect(await refus(prend(camille, `@camille.defi_${ts}`))).toBe("ERR_CHALLENGE_CURRENCY_ASK_TEAM");

      // ── 3. La devise ne bascule pas sous un participant payé dans l'ancienne ──
      expect(await refus(passeEn("eur"))).toBe("ERR_PRICING_CURRENCY_CHALLENGE_PARTICIPANT");

      // ── 4. Sans lui, et sans vidéo ni victoire : la devise se corrige ─────────
      await participants(noel, [camille.creatorId]);
      const ligne = async () =>
        (await admin.query(api.pricing.listPricings, { projectId })).find((p) => p._id === baremeDefi)!;
      expect((await ligne()).currencyLocked).toBe(false);
      await passeEn("eur");
      expect((await ligne()).currency).toBe("eur");
      await prend(camille, `@camille.defi.bis_${ts}`);

      // ── 5. Le défi porte une vidéo : la devise est figée ──────────────────────
      expect((await ligne()).currencyLocked).toBe(true);
      expect(await refus(passeEn("usd"))).toBe("ERR_PRICING_CURRENCY_LOCKED");
    } finally {
      await admin.mutation(api.projectLifecycle.deleteProject, { projectId, confirmation: nom });
    }
  });
});
