import { describe, expect, it } from "vitest";
import { accountStep, welcomeState, type WelcomeAccount, type WelcomeServerState } from "./creator-welcome";

function account(over: Partial<WelcomeAccount> = {}): WelcomeAccount {
  return {
    id: "c1",
    handle: "@lea.snytch",
    plateforme: "TikTok",
    status: "warmup",
    checksDone: 0,
    targetDays: 3,
    warmupDone: false,
    dueToday: true,
    bio: "none",
    ready: false,
    ...over,
  };
}
function state(over: Partial<WelcomeServerState> = {}): WelcomeServerState {
  return { strict: false, fullyManaged: false, accounts: [], guideSeen: false, ...over };
}

describe("accountStep — l'étape 1 suit le compte jusqu'à ce qu'il puisse recevoir une mission", () => {
  it("aucun compte, ou seulement des comptes archivés : l'ajouter", () => {
    expect(accountStep(state())).toEqual({ kind: "add" });
    expect(accountStep(state({ accounts: [account({ status: "archived" })] }))).toEqual({ kind: "add" });
  });

  it("en chauffe : jours faits sur l'objectif, et le check du jour", () => {
    expect(accountStep(state({ accounts: [account({ checksDone: 1 })] }))).toEqual({
      kind: "warmup",
      handle: "@lea.snytch",
      plateforme: "TikTok",
      done: 1,
      target: 3,
      dueToday: true,
    });
  });

  it("chauffe finie, pas encore prêt (strict) : l'équipe valide", () => {
    const a = account({ checksDone: 3, warmupDone: true, dueToday: false });
    expect(accountStep(state({ strict: true, accounts: [a] })).kind).toBe("validation");
  });

  it("prêt : fait, sauf une bio à poser ; le compte le plus avancé l'emporte", () => {
    const ready = account({ id: "c2", handle: "@lea.ig", plateforme: "Instagram", status: "actif", ready: true });
    expect(accountStep(state({ accounts: [account(), ready] }))).toMatchObject({ kind: "done", handle: "@lea.ig" });
    expect(accountStep(state({ accounts: [{ ...ready, bio: "to_apply" }] })).kind).toBe("bio");
  });

  it("comptes tenus par l'équipe : rien à faire", () => {
    expect(accountStep(state({ fullyManaged: true }))).toEqual({ kind: "managed" });
  });
});

describe("welcomeState — la liste, « Tout est prêt », ou l'accueil", () => {
  const ready = account({ status: "actif", ready: true, warmupDone: true, checksDone: 3 });

  it("sans mission : la liste tant qu'une étape manque, la première à faire dépliée", () => {
    const w = welcomeState({ state: state(), needsPayment: true, hasMissions: false });
    expect(w).toMatchObject({ show: "list", done: 0, current: 1, payment: false, guide: false });
    const w2 = welcomeState({ state: state({ accounts: [ready] }), needsPayment: true, hasMissions: false });
    expect(w2).toMatchObject({ show: "list", done: 1, current: 2 });
    const w3 = welcomeState({ state: state({ accounts: [ready] }), needsPayment: false, hasMissions: false });
    expect(w3).toMatchObject({ show: "list", done: 2, current: 3 });
  });

  it("sans mission, tout fait : « Tout est prêt »", () => {
    const w = welcomeState({ state: state({ accounts: [ready], guideSeen: true }), needsPayment: false, hasMissions: false });
    expect(w).toMatchObject({ show: "ready", done: 3, current: null });
  });

  it("le compte en chauffe n'est pas fait : pas de « Tout est prêt » avant la fin", () => {
    const w = welcomeState({ state: state({ accounts: [account()], guideSeen: true }), needsPayment: false, hasMissions: false });
    expect(w).toMatchObject({ show: "list", done: 2, current: 1 });
  });

  it("avec des missions : l'accueil, sauf en strict quand son compte ne peut plus en recevoir", () => {
    expect(welcomeState({ state: state(), needsPayment: true, hasMissions: true }).show).toBeNull();
    expect(welcomeState({ state: state({ strict: true, accounts: [ready] }), needsPayment: true, hasMissions: true }).show).toBeNull();
    expect(welcomeState({ state: state({ strict: true, accounts: [account()] }), needsPayment: false, hasMissions: true }).show).toBe("list");
  });
});
