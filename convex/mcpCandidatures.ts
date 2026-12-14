import { v } from "convex/values";
import type { ActionCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import { internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { ERR, err } from "./errorCodes";
import { textResult, ToolError, type McpTool, type ToolResult } from "./mcpProtocol";
import { CAREER_ROLE_SLUGS } from "./careersMath";
import { paysDuPoste } from "./careers";
import { parisDayKey } from "./viewsDaily";

/**
 * OUTIL CLAUDE `candidatures` — les candidatures Country Manager déposées sur
 * la page carrières du site, EN ENTIER (contacts compris). En attendant l'écran
 * « Candidatures » de l'admin, qui n'a pas encore de maquette, c'est la seule
 * façon de les lire : l'alerte Telegram n'en porte que le résumé, sans contact.
 *
 * RÉSERVÉ AUX SUPERADMINS. Une candidature n'appartient à aucun projet : aucun
 * bloc de droits de projet ne la couvre, et un manager d'une app n'a pas à lire
 * l'e-mail et le numéro de quelqu'un qui postule au studio. L'outil est listé
 * pour tous (la liste des outils ne dépend pas de la personne), il refuse à
 * l'appel.
 */

const JOURS_DEFAUT = 30;
const JOURS_MAX = 365;
const MAX = 100;
const DAY = 86_400_000;

export const OUTIL_CANDIDATURES: McpTool = {
  name: "candidatures",
  title: "Candidatures",
  description:
    "Les candidatures déposées sur la page carrières du site (Country Manager : Allemagne, Italie, Espagne, États-Unis), la plus récente d'abord, EN ENTIER : nom, e-mail, WhatsApp, vit dans le pays, comptes TikTok/Instagram, expérience de gestion de créateurs, créateurs possibles le premier mois, exclusivité, « pourquoi moi ». Réservé aux superadmins. Par défaut, les 30 derniers jours. Ce sont des données personnelles : ne les recopie nulle part sans qu'on te le demande.",
  inputSchema: {
    type: "object",
    properties: {
      poste: {
        type: "string",
        description: `Seulement ce poste : ${CAREER_ROLE_SLUGS.join(", ")} (ou le pays en français).`,
      },
      jours: { type: "number", description: `Fenêtre en jours (défaut ${JOURS_DEFAUT}, ${JOURS_MAX} au plus).` },
    },
    additionalProperties: false,
  },
};

export const NOMS_CANDIDATURES = new Set([OUTIL_CANDIDATURES.name]);

const GERE = { never: "jamais", a_few: "quelques-uns", whole_team: "une équipe entière" } as const;
const PREMIER_MOIS = { "0_4": "0 à 4", "5_8": "5 à 8", "9_plus": "9 ou plus" } as const;

export const lireCandidatures = internalQuery({
  args: { userId: v.id("users"), depuis: v.number(), poste: v.union(v.string(), v.null()) },
  handler: async (ctx, { userId, depuis, poste }) => {
    const user = await ctx.db.get(userId);
    if (user?.role !== "superadmin") throw err(ERR.SUPERADMIN_ONLY, "Réservé aux superadmins.");
    const rows = await ctx.db
      .query("jobApplications")
      .withIndex("by_creation_time", (q) => q.gt("_creationTime", depuis))
      .order("desc")
      .collect();
    const retenues = rows.filter((a) => poste === null || a.role === poste);
    // Projection EXPLICITE : aucun champ ne sort sans avoir été nommé ici.
    return {
      total: retenues.length,
      candidatures: retenues.slice(0, MAX).map((a) => ({
        recueLe: parisDayKey(a._creationTime),
        poste: `Country Manager · ${paysDuPoste(a.role)}`,
        nom: a.name,
        email: a.email,
        whatsapp: a.whatsapp,
        vitDansLePays: a.livesInCountry,
        comptes: a.accounts.map((c) => `${c.platform === "tiktok" ? "TikTok" : "Instagram"} @${c.handle}`),
        aDejaGereDesCreateurs: GERE[a.managed],
        pourQui: a.managedFor ?? null,
        createursPremierMois: PREMIER_MOIS[a.firstMonth],
        exclusivite: a.exclusive ? (a.exclusiveWith ?? "oui, app non précisée") : "non",
        pourquoiMoi: a.why,
      })),
    };
  },
});

/** Le poste demandé : un slug, ou le pays écrit en français (« Italie »). */
function posteDe(brut: unknown): string | null {
  if (brut === undefined) return null;
  if (typeof brut !== "string" || brut.trim() === "") throw new ToolError("« poste » : un texte.");
  const plier = (s: string) =>
    s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
  const voulu = plier(brut);
  const trouve = CAREER_ROLE_SLUGS.find((s) => s === voulu || plier(paysDuPoste(s)) === voulu);
  if (trouve === undefined) {
    throw new ToolError(`« poste » inconnu : ${brut}. Postes : ${CAREER_ROLE_SLUGS.join(", ")}.`);
  }
  return trouve;
}

export async function appelerCandidatures(
  ctx: ActionCtx,
  args: Record<string, unknown>,
  userId: Id<"users">,
  lire: <T>(f: () => Promise<T>) => Promise<T>,
): Promise<ToolResult> {
  const brut = args.jours;
  if (brut !== undefined && (typeof brut !== "number" || !Number.isInteger(brut) || brut < 1 || brut > JOURS_MAX)) {
    throw new ToolError(`« jours » : un nombre entier de 1 à ${JOURS_MAX}.`);
  }
  const jours = typeof brut === "number" ? brut : JOURS_DEFAUT;
  const poste = posteDe(args.poste);
  const r = await lire(() =>
    ctx.runQuery(internal.mcpCandidatures.lireCandidatures, {
      userId,
      depuis: Date.now() - jours * DAY,
      poste,
    }),
  );
  return textResult(
    JSON.stringify(
      {
        fenetre: `${jours} derniers jours`,
        ...r,
        lecture: [
          `La plus récente d'abord, ${MAX} au plus (total = toutes celles de la fenêtre).`,
          "Réponse promise au candidat : sous 24 h. Les contacts sont personnels : ne les recopie que si on te le demande.",
        ],
      },
      null,
      1,
    ),
  );
}
