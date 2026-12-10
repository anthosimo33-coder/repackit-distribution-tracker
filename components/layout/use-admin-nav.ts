"use client";

import { usePathname } from "next/navigation";
import { useQuery } from "convex/react";
import { useTranslations } from "next-intl";
import {
  ArchiveRestoreIcon,
  BarChart3Icon,
  BellIcon,
  BookmarkIcon,
  BookOpenCheckIcon,
  CalendarRangeIcon,
  ClapperboardIcon,
  ClipboardCheckIcon,
  ClipboardListIcon,
  CoinsIcon,
  FilmIcon,
  HandCoinsIcon,
  HelpCircleIcon,
  ImagesIcon,
  LayoutDashboardIcon,
  MessageCircleHeartIcon,
  MessagesSquareIcon,
  ReceiptTextIcon,
  ShieldCheckIcon,
  TrophyIcon,
  UserPlusIcon,
  Users2Icon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import {
  useProject,
  useProjectPath,
} from "@/components/project/ProjectProvider";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { usePermissions } from "@/components/project/use-permissions";
import { resolveSidebarLinkIcon } from "@/lib/sidebar-link-icon";

export type AdminNavItem = {
  icon: LucideIcon;
  label: string;
  href: string;
  isActive: boolean;
  badge?: number;
  external?: true;
};

/**
 * Le menu de l'app interne — groupes, entrées, compteurs et droits. Une seule
 * source pour la barre latérale et la recherche de l'en-tête : une page
 * ajoutée ici est aussitôt trouvable, et jamais proposée à qui ne peut pas
 * l'ouvrir.
 */
export function useAdminNav() {
  const pathname = usePathname();
  const projectPath = useProjectPath();
  const { project } = useProject();
  const me = useQuery(api.projects.getMe, {});
  // Droits de la personne — sert UNIQUEMENT à ne pas proposer une porte fermée.
  // Un admin les reçoit tous, donc son menu est strictement inchangé.
  const droits = usePermissions();
  // Badge file de validation = nb de vidéos en attente de revue (video_submitted).
  // Prises déposées par les talents et pas encore tranchées (chantier rushes).
  //
  // ⚠️ `skipUnless` N'EST PAS DÉCORATIF ICI. Ces deux compteurs sont gardés par
  // `review.manage`. Appelés sans condition, ils LÈVENT pour un manager qui n'a
  // pas ce bloc — et comme la sidebar vit dans le LAYOUT, c'est TOUTE l'app
  // interne qui tombe, écran par écran, pas seulement la Validation. Décocher
  // « Validation et Rushes » — une configuration parfaitement légitime, et la
  // raison d'être des 21 cases — rendait donc le compte inutilisable.
  //
  // Même défaut que les quatre écrans corrigés en #156, un cran plus haut : au
  // lieu d'emporter une page, il emportait la coquille. Trouvé par le parcours
  // manager de `e2e/manager-journey.spec.ts`, au premier run.
  const submittedCount = useProjectQuery(
    api.assignments.countVideoSubmitted,
    droits.skipUnless("review.manage", {}),
  );
  const rushesCount = useProjectQuery(
    api.rushes.countRushesToReview,
    droits.skipUnless("review.manage", {}),
  );

  const t = useTranslations("nav");

  const item = (href: string) => ({
    href,
    isActive: pathname.startsWith(href),
  });

  // « /admin/<slug>/paiements » → « /paiements ». Le catalogue déclare les
  // routes RELATIVES au projet : le slug ne le regarde pas.
  const routeOf = (href: string) =>
    href.replace(projectPath(""), "").replace(/^\/?/, "/");

  // ── LES GROUPES DU MENU ─────────────────────────────────────────────────────
  //
  // PILOTAGE avait NEUF entrées : la moitié du menu dans un seul tas, où
  // « Notifications » voisinait avec « Validation » sans qu'aucun rapport les
  // relie. Un groupe de neuf ne se lit plus, il se parcourt.
  //
  // Le découpage suit celui du CATALOGUE DE DROITS (convex/permissions.ts :
  // Créateurs, Production, Contenu, Argent, Système). Ce n'est pas une
  // coquetterie : c'est la seule façon pour qu'un manager voie disparaître un
  // GROUPE ENTIER quand on lui retire une section de droits, au lieu de trous
  // épars. Le menu et l'écran des droits parlent alors la même langue.

  // PILOTAGE — regarder l'état des choses. Deux entrées, et c'est voulu : c'est
  // là qu'on arrive, pas là qu'on travaille.
  const pilotageItems = [
    {
      icon: LayoutDashboardIcon,
      label: t("item.dashboard"),
      ...item(projectPath("/dashboard")),
    },
    {
      icon: BarChart3Icon,
      label: t("item.analytics"),
      ...item(projectPath("/analytics")),
    },
  ];

  // PRODUCTION — le flux quotidien d'une vidéo : elle est assignée, tournée,
  // validée. Les DÉFIS y sont : un défi se pilote au jour le jour (qui
  // participe, qui a franchi, qui a gagné), il ne se range pas avec les
  // ressources de production.
  const productionItems = [
    {
      icon: ClipboardCheckIcon,
      label: t("item.validation"),
      // badge = nb d'assignments soumis en attente de validation (P8).
      badge: submittedCount,
      ...item(projectPath("/validation")),
    },
    {
      icon: FilmIcon,
      label: t("item.rushes"),
      // badge = prises en attente de décision (monter un script / refuser).
      badge: rushesCount,
      ...item(projectPath("/rushes")),
    },
    {
      icon: ClipboardListIcon,
      label: t("item.assignments"),
      ...item(projectPath("/assignments")),
    },
    // Pilote : la semaine de chaque créatrice proposée depuis ses gagnants
    // (bloc `assignments.manage`, route déclarée au catalogue).
    {
      icon: CalendarRangeIcon,
      label: t("item.pilote"),
      ...item(projectPath("/pilote")),
    },
    // Vidéos des missions supprimées, gardées 30 jours (télécharger,
    // rattacher). Même bloc que la suppression : assignments.manage.
    {
      icon: ArchiveRestoreIcon,
      label: t("item.videosSupprimees"),
      ...item(projectPath("/videos-supprimees")),
    },
    {
      icon: TrophyIcon,
      label: t("item.defis"),
      ...item(projectPath("/defis")),
    },
  ];

  // ARGENT — ce qu'on doit et comment on le calcule. Même nom que la section du
  // catalogue, et même frontière : aucun de ces deux écrans n'est ouvert par
  // défaut à un manager.
  const argentItems = [
    {
      icon: CoinsIcon,
      label: t("item.pricings"),
      ...item(projectPath("/pricings")),
    },
    {
      icon: WalletIcon,
      label: t("item.paiements"),
      ...item(projectPath("/paiements")),
    },
    // COMPTA — le compte d'exploitation (grand livre Whop + charges). Proposé
    // aux seuls projets reliés à Whop : sans grand livre, l'écran n'aurait que
    // des charges à montrer.
    ...(project.whopConfigured
      ? [
          {
            icon: ReceiptTextIcon,
            label: t("item.compta"),
            ...item(projectPath("/compta")),
          },
        ]
      : []),
    // SA paie au CPM (convex/managerCpm.ts) — pour le manager seul. Ce n'est
    // pas un bloc du catalogue : on ne l'accorde pas, c'est sa rémunération.
    // Un admin n'en a pas (il la regarde depuis « Rôles et droits »).
    ...(droits.role === "manager"
      ? [
          {
            icon: HandCoinsIcon,
            label: t("item.maRemuneration"),
            ...item(projectPath("/ma-remuneration")),
          },
        ]
      : []),
  ];

  // CRÉATEURS — gestion des créateurs et de leurs comptes.
  const creatorsItems = [
    {
      icon: UserPlusIcon,
      label: t("item.createurs"),
      ...item(projectPath("/createurs")),
    },
    {
      icon: Users2Icon,
      label: t("item.comptes"),
      ...item(projectPath("/comptes")),
    },
  ];

  // CONTENU — ressources de production.
  const contenuItems = [
    {
      icon: ClapperboardIcon,
      label: t("item.scripts"),
      ...item(projectPath("/scripts")),
    },
    // Scénarios : les bibles des fausses conversations (bloc `scripts.manage`,
    // route déclarée au catalogue).
    {
      icon: MessageCircleHeartIcon,
      label: t("item.scenarios"),
      ...item(projectPath("/scenarios")),
    },
    // Playbook : les fiches des formats qui ont gagné (bloc `scripts.manage`,
    // route déclarée au catalogue).
    {
      icon: BookOpenCheckIcon,
      label: t("item.playbook"),
      ...item(projectPath("/playbook")),
    },
    {
      icon: BookmarkIcon,
      label: t("item.inspirations"),
      ...item(projectPath("/inspirations")),
    },
    {
      icon: ImagesIcon,
      label: t("item.assets"),
      ...item(projectPath("/assets")),
    },
    {
      icon: HelpCircleIcon,
      label: t("item.guide"),
      ...item(projectPath("/guide")),
    },
    // Masquée sans le bloc `conversations.use` (route déclarée au catalogue).
    {
      icon: MessagesSquareIcon,
      label: t("item.conversations"),
      ...item(projectPath("/conversations")),
    },
  ];

  // ADMINISTRATION — rôles et droits. SUPERADMIN uniquement : `me.isSuperadmin`
  // vient de `projects.getMe`, déjà lu plus haut pour l'e-mail du pied de page.
  //
  // ⚠️ Masquer l'entrée n'est PAS la protection : les fonctions de l'écran
  // passent par `superadminQuery`/`superadminMutation`, et la page elle-même
  // rend un refus. On retire le lien pour ne pas proposer une porte fermée, pas
  // pour fermer la porte.
  const administrationItems = [
    {
      icon: BellIcon,
      label: t("item.notifications"),
      ...item(projectPath("/notifications")),
    },
    ...(me?.isSuperadmin
      ? [
          {
            icon: ShieldCheckIcon,
            label: t("item.equipe"),
            ...item(projectPath("/equipe")),
          },
        ]
      : []),
  ];

  // OUTILS — liens externes configurés PAR PROJET (project.sidebarLinks). Vide
  // pour les projets qui n'en ont pas (ex. RepackIt) → la section ne s'affiche
  // pas. Chaque lien ouvre son URL dans un nouvel onglet. href = URL externe
  // (clé de rendu = url, stable). icon résolu depuis le nom lucide configuré.
  const externalLinkItems = (project.sidebarLinks ?? []).map((link) => ({
    icon: resolveSidebarLinkIcon(link.icon),
    label: link.label,
    href: link.url,
    isActive: false,
    external: true as const,
  }));

  // MASQUAGE — la correspondance écran → bloc vit dans le CATALOGUE
  // (convex/permissions.ts, champ `routes`), jamais ici : un bloc ajouté demain
  // avec sa route masque son entrée sans qu'on touche à ce fichier.
  //
  // Un item dont AUCUN bloc ne déclare la route reste VISIBLE. C'est voulu :
  // montrer à tort coûte un refus propre, cacher à tort casse le rôle en silence.
  const visible = (it: { href: string; external?: true }) =>
    it.external === true || droits.canSeeRoute(routeOf(it.href));


  const groups = [
    { key: "pilotage", label: t("section.pilotage"), items: pilotageItems },
    { key: "production", label: t("section.production"), items: productionItems },
    { key: "createurs", label: t("section.createurs"), items: creatorsItems },
    { key: "contenu", label: t("section.contenu"), items: contenuItems },
    { key: "argent", label: t("section.argent"), items: argentItems },
    {
      key: "administration",
      label: t("section.administration"),
      items: administrationItems,
    },
  ].map((g) => ({ ...g, items: (g.items as AdminNavItem[]).filter(visible) }));

  return { groups, externalLinkItems, me, droits, project };
}
