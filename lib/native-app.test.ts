import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isInOwnSpace,
  isNativeApp,
  mustLeaveApp,
  nativePlatform,
  openInSystemBrowser,
  siteUrlForPortal,
} from "./native-app";

const SITE = { origin: "https://jarvia-creator-studio.com", search: "" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("détection de l'app", () => {
  it("hors navigateur (rendu serveur) : jamais l'app", () => {
    expect(isNativeApp()).toBe(false);
    expect(nativePlatform()).toBeNull();
  });

  it("navigateur sans pont Capacitor : pas l'app", () => {
    vi.stubGlobal("window", {});
    expect(isNativeApp()).toBe(false);
    expect(nativePlatform()).toBeNull();
  });

  it("pont présent mais plateforme web : pas l'app", () => {
    vi.stubGlobal("window", { Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" } });
    expect(isNativeApp()).toBe(false);
  });

  it("app iPhone et Android", () => {
    vi.stubGlobal("window", { Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios" } });
    expect(isNativeApp()).toBe(true);
    expect(nativePlatform()).toBe("ios");
    vi.stubGlobal("window", { Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } });
    expect(nativePlatform()).toBe("android");
  });
});

describe("qui doit quitter l'app", () => {
  it("un créateur reste, même s'il a aussi un rôle d'équipe", () => {
    expect(mustLeaveApp({ role: "creator", roles: ["creator"] })).toBe(false);
    expect(mustLeaveApp({ role: "manager", roles: ["manager", "creator"] })).toBe(false);
  });

  it("l'équipe, les clippeurs et les talents sont renvoyés vers le site", () => {
    expect(mustLeaveApp({ role: "admin", roles: ["admin"] })).toBe(true);
    expect(mustLeaveApp({ role: "admin", roles: [] })).toBe(true); // superadmin sans membership
    expect(mustLeaveApp({ role: "manager", roles: ["manager"] })).toBe(true);
    expect(mustLeaveApp({ role: "clipper", roles: ["clipper"] })).toBe(true);
    expect(mustLeaveApp({ role: "talent", roles: ["talent"] })).toBe(true);
  });

  it("sans aucun rôle : pas de renvoi (rien à ouvrir sur le site non plus)", () => {
    expect(mustLeaveApp({ role: "none", roles: [] })).toBe(false);
  });
});

describe("adresse ouverte dans le navigateur", () => {
  const admin = { role: "admin", slug: "repackit" };

  it("la page courante si elle est dans son espace, query comprise", () => {
    expect(
      siteUrlForPortal({ ...SITE, pathname: "/admin/repackit/missions", search: "?tab=2" }, admin),
    ).toBe("https://jarvia-creator-studio.com/admin/repackit/missions?tab=2");
    expect(siteUrlForPortal({ ...SITE, pathname: "/clip/gains" }, { role: "clipper", slug: null })).toBe(
      "https://jarvia-creator-studio.com/clip/gains",
    );
  });

  it("sinon l'accueil de son espace (l'app s'ouvre sur /app)", () => {
    expect(siteUrlForPortal({ ...SITE, pathname: "/app" }, admin)).toBe(
      "https://jarvia-creator-studio.com/admin/repackit/dashboard",
    );
    expect(siteUrlForPortal({ ...SITE, pathname: "/app" }, { role: "talent", slug: null })).toBe(
      "https://jarvia-creator-studio.com/talent",
    );
    // Équipe sans projet résolu : `/` la route.
    expect(siteUrlForPortal({ ...SITE, pathname: "/app" }, { role: "manager", slug: null })).toBe(
      "https://jarvia-creator-studio.com/",
    );
  });

  it("un préfixe qui ressemble ne compte pas", () => {
    expect(isInOwnSpace("/clipboard", { role: "clipper", slug: null })).toBe(false);
    expect(isInOwnSpace("/administration", admin)).toBe(false);
    expect(isInOwnSpace("/admin", admin)).toBe(true);
  });
});

describe("ouverture dans le navigateur", () => {
  it("passe par le plugin natif quand il est là", async () => {
    const openUrl = vi.fn().mockResolvedValue({ completed: true });
    const open = vi.fn();
    vi.stubGlobal("window", { Capacitor: { Plugins: { AppLauncher: { openUrl } } }, open });
    await openInSystemBrowser("https://jarvia-creator-studio.com/clip");
    expect(openUrl).toHaveBeenCalledWith({ url: "https://jarvia-creator-studio.com/clip" });
    expect(open).not.toHaveBeenCalled();
  });

  it("se replie sur window.open sans plugin ou si le plugin échoue", async () => {
    const open = vi.fn();
    vi.stubGlobal("window", { Capacitor: {}, open });
    await openInSystemBrowser("https://jarvia-creator-studio.com/talent");
    expect(open).toHaveBeenCalledWith("https://jarvia-creator-studio.com/talent", "_blank");

    const failing = vi.fn().mockRejectedValue(new Error("indisponible"));
    vi.stubGlobal("window", { Capacitor: { Plugins: { AppLauncher: { openUrl: failing } } }, open });
    await openInSystemBrowser("https://jarvia-creator-studio.com/");
    expect(open).toHaveBeenLastCalledWith("https://jarvia-creator-studio.com/", "_blank");
  });
});
