"use client";

import { Children } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useAuthActions } from "@convex-dev/auth/react";
import { ChevronsLeftIcon, ChevronsRightIcon, LogOutIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { AdminSidebarItem } from "./AdminSidebarItem";
import { VersMonEspace } from "./EspaceSwitch";
import { NewButton } from "./NewButton";
import { LanguageSelector } from "./LanguageSelector";
import { TEAM_LOCALES } from "@/i18n/locales";
import { ProjectSwitcher } from "@/components/project/ProjectSwitcher";
import { cn } from "@/lib/utils";
import { ConnecterClaudeBouton } from "@/components/mcp/McpAccessDialog";
import { ThemeToggle } from "./ThemeToggle";
import { useAdminNav, type AdminNavItem } from "./use-admin-nav";

type SidebarProps = {
  isCollapsed: boolean;
  onToggle: () => void;
  /** Optional callback fired après chaque clic d'un item — utilisé par le
   *  drawer mobile pour se refermer automatiquement. */
  onNavigate?: () => void;
  /** En mode drawer mobile : force expanded et masque le toggle footer. */
  isMobileDrawer?: boolean;
};

// P3 — items de nav scopés au projet courant (préfixe /admin/<slug>). Les hrefs
// sont construits via useProjectPath ; l'état actif compare le pathname scopé.
//
// Nav regroupée par fréquence d'usage : PILOTAGE (quotidien) / CRÉATEURS /
// CONTENU / VEILLE, et « Comment ça marche » (config) en bas. Les vues legacy
// du tracker interne (Carrousels/Shorts/ScreenRecorder/Biblio Hooks) ne sont
// plus listées dans la sidebar — leurs routes restent accessibles par URL
// directe.
export function Sidebar({
  isCollapsed,
  onToggle,
  onNavigate,
  isMobileDrawer,
}: SidebarProps) {
  const router = useRouter();
  const { signOut } = useAuthActions();
  const t = useTranslations("nav");
  const { groups, externalLinkItems, me, droits } = useAdminNav();
  const collapsed = isMobileDrawer ? false : isCollapsed;

  // Remédiation sécurité — déconnexion Convex Auth. push /login explicite :
  // le proxy redirigerait de toute façon à la prochaine navigation, mais on
  // évite l'état Unauthenticated transitoire (loader plein écran d'AppShell).
  async function handleSignOut() {
    await signOut();
    router.push("/login");
  }

  // i18n — le libellé d'un lien EXTERNE (project.sidebarLinks) reste tel quel :
  // c'est de la DONNÉE saisie par l'admin, pas du texte d'interface.
  const renderItem = (it: AdminNavItem) => (
    <AdminSidebarItem
      key={it.href}
      {...it}
      isCollapsed={collapsed}
      onNavigate={onNavigate}
    />
  );

  // `.jv` porte la typographie et les jetons de la maquette ; `.card.side`
  // est la carte flottante de la barre (app/admin-jarvia.css).
  return (
    <div className="jv h-full">
    <aside
      className={cn(
        "card side",
        collapsed && "col",
        isMobileDrawer
          ? "w-full rounded-none border-0 shadow-none"
          : collapsed
            ? "w-[76px]"
            : "w-[248px]",
      )}
    >
      <div className="brand">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/brand/jarvia-logo.png"
          // i18n-exempt: nom de l'outil, pas un libellé traduisible
          alt="Jarvia"
        />
        {/* i18n-exempt: nom de l'outil, identique dans toutes les langues */}
        {!collapsed && "Jarvia"}
      </div>

      <ProjectSwitcher isCollapsed={collapsed} onNavigate={onNavigate} />

      {/* Bouton + Nouveau — ouvre le modal de création de publication, qui écrit
          sous `tracker.manage`. Proposé sans ce bloc, il mène à un formulaire
          dont les étapes lèvent une à une : on ne propose pas la porte. Comme
          partout, ce n'est pas la barrière (le serveur refuse `createPublication`
          de toute façon). */}
      {droits.has("tracker.manage") && (
        <NewButton isCollapsed={collapsed} onNavigate={onNavigate} />
      )}

      <div className="jv-side-scroll">
        <nav className="nav" aria-label={t("section.navigation")}>
          {groups.map((g) => (
            <SidebarSection key={g.key} collapsed={collapsed} label={g.label}>
              {g.items.map(renderItem)}
            </SidebarSection>
          ))}

          {/* Outils — liens externes propres au projet (configurable). Masqué
              quand le projet n'en a aucun. */}
          {externalLinkItems.length > 0 && (
            <SidebarSection collapsed={collapsed} label={t("section.outils")}>
              {externalLinkItems.map((it) => (
                <AdminSidebarItem
                  key={it.href}
                  {...it}
                  isCollapsed={collapsed}
                  onNavigate={onNavigate}
                />
              ))}
            </SidebarSection>
          )}
        </nav>
      </div>

      {/* Pied : autre espace, Claude, langue, déconnexion, puis — tout en bas
          à gauche — la bascule Blanc / Noir et le repli de la barre. */}
      <div className="jv-side-foot">
        {/* La porte vers son autre espace — rendue seulement pour qui en a un
            (cf EspaceSwitch). Placée AVANT l'e-mail : c'est une navigation, pas
            une information de compte. */}
        <VersMonEspace collapsed={collapsed} />
        <ConnecterClaudeBouton collapsed={collapsed} />
        <LanguageSelector collapsed={collapsed} locales={TEAM_LOCALES} />
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleSignOut}
                  aria-label={t("action.logout")}
                >
                  <LogOutIcon />
                </Button>
              }
            />
            <TooltipContent side="right" sideOffset={8}>
              {t("action.logout")}
            </TooltipContent>
          </Tooltip>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            onClick={handleSignOut}
            className="justify-start"
            aria-label={t("action.logout")}
          >
            <LogOutIcon />
            <span>{t("action.logout")}</span>
          </Button>
        )}
        {!collapsed && me?.email && (
          <div className="jv-side-mail" title={me.email}>
            {me.email}
          </div>
        )}
        <div className="jv-side-row">
          <ThemeToggle collapsed={collapsed} />
          {!isMobileDrawer && (
            <button
              type="button"
              onClick={onToggle}
              className="jv-side-ib"
              aria-label={
                collapsed ? t("action.expandSidebar") : t("action.collapseSidebar")
              }
            >
              {collapsed ? (
                <ChevronsRightIcon className="size-[17px]" strokeWidth={1.8} />
              ) : (
                <ChevronsLeftIcon className="size-[17px]" strokeWidth={1.8} />
              )}
            </button>
          )}
        </div>
      </div>
    </aside>
    </div>
  );
}

function SidebarSection({
  collapsed,
  label,
  children,
}: {
  collapsed: boolean;
  label: string;
  children: React.ReactNode;
}) {
  if (Children.count(children) === 0) return null;
  return (
    <>
      {/* Repliée, l'en-tête de groupe devient un simple trait de séparation. */}
      <span className="ng" aria-hidden={collapsed || undefined}>
        {label}
      </span>
      {children}
    </>
  );
}
