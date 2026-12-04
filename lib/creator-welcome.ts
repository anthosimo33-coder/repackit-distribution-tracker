/**
 * LES PREMIERS PAS (axe 8 de l'audit du 04/12, choix A, maquettes A1 et A2) —
 * l'arrivée d'une créatrice devient une liste de trois étapes :
 *
 *   1. son compte (TikTok) — ajouté sur place, puis sa CHAUFFE (3 jours), puis,
 *      en régime strict (Snytch), la validation par l'équipe : l'étape n'est
 *      faite que quand le compte peut recevoir une mission (décision du 04/12 :
 *      la chauffe se suit DANS l'étape 1, pas en étape à part) ;
 *   2. ses coordonnées de paiement ;
 *   3. « Comment tu es payée » — le guide, lu une fois.
 *
 * Puis « Tout est prêt » (A2) jusqu'à sa première mission.
 *
 * Ce module remplace l'ancienne checklist d'onboarding du régime strict sur
 * l'accueil : même ligne d'arrivée pour le compte (« actif », validé par
 * l'équipe), et même règle quand elle a DÉJÀ des missions — la liste ne revient
 * que si son compte ne peut plus en recevoir (strict), comme avant.
 *
 * Module PUR : testé en vitest (lib/creator-welcome.test.ts).
 */
import type { Plateforme } from "../convex/platforms";

/** Un compte PROPRE de la créatrice (les comptes gérés par l'équipe sont exclus
 *  côté serveur : elle n'a rien à y faire), au format compact. */
export type WelcomeAccount = {
  id: string;
  handle: string;
  plateforme: Plateforme;
  status: "warmup" | "actif" | "shadowban" | "archived";
  checksDone: number;
  targetDays: number;
  warmupDone: boolean;
  dueToday: boolean;
  bio: "none" | "to_apply" | "applied";
  /** Le compte peut recevoir une mission (cf convex/warmup.isAccountAvailable). */
  ready: boolean;
};

/** Le payload serveur (`comptes.getMyWelcomeState`). */
export type WelcomeServerState = {
  strict: boolean;
  fullyManaged: boolean;
  accounts: WelcomeAccount[];
  guideSeen: boolean;
};

type AccountRef = { handle: string; plateforme: string };

export type AccountStep =
  | { kind: "add" }
  | ({ kind: "warmup"; done: number; target: number; dueToday: boolean } & AccountRef)
  | ({ kind: "validation" } & AccountRef)
  | ({ kind: "bio" } & AccountRef)
  | ({ kind: "done" } & AccountRef)
  | { kind: "managed" };

export type Welcome = {
  /** `list` = les étapes (A1) ; `ready` = « Tout est prêt » (A2) ; null = l'accueil. */
  show: "list" | "ready" | null;
  account: AccountStep;
  payment: boolean;
  guide: boolean;
  /** Étapes faites, sur 3. */
  done: number;
  /** La première étape à faire (dépliée), ou null. */
  current: 1 | 2 | 3 | null;
};

/** Avancement d'un compte : prêt > chauffe finie > en chauffe > hors parcours. */
function rank(a: WelcomeAccount): number {
  if (a.ready) return 4;
  if (a.status === "warmup") return a.warmupDone ? 3 : 2;
  return 0;
}

export function accountStep(state: WelcomeServerState): AccountStep {
  if (state.fullyManaged) return { kind: "managed" };
  const journey = state.accounts.filter((a) => a.ready || a.status === "warmup");
  if (journey.length === 0) return { kind: "add" };
  const best = journey.reduce((a, b) => (rank(b) > rank(a) ? b : a));
  const ref = { handle: best.handle, plateforme: best.plateforme };
  if (best.ready) return best.bio === "to_apply" ? { kind: "bio", ...ref } : { kind: "done", ...ref };
  if (!best.warmupDone) {
    return {
      kind: "warmup",
      ...ref,
      done: Math.min(best.checksDone, best.targetDays),
      target: best.targetDays,
      dueToday: best.dueToday,
    };
  }
  // Chauffe finie sans être prête : seul le régime strict attend encore l'équipe.
  return { kind: "validation", ...ref };
}

export function welcomeState(input: {
  state: WelcomeServerState;
  /** Méthode ou coordonnées de paiement manquantes (cf lib/creator-payment). */
  needsPayment: boolean;
  /** Au moins une mission, quel que soit son état. */
  hasMissions: boolean;
}): Welcome {
  const account = accountStep(input.state);
  const accountDone = account.kind === "done" || account.kind === "managed";
  const payment = !input.needsPayment;
  const guide = input.state.guideSeen;
  const steps = [accountDone, payment, guide];
  const done = steps.filter(Boolean).length;
  const first = steps.indexOf(false);
  const current = first === -1 ? null : ((first + 1) as 1 | 2 | 3);
  const show: Welcome["show"] = input.hasMissions
    ? input.state.strict && !accountDone
      ? "list"
      : null
    : done === 3
      ? "ready"
      : "list";
  return { show, account, payment, guide, done, current };
}
