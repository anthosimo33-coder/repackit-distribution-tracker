"use client";

import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useProjectQuery,
  useProjectMutation,
  useProjectQueryEnVeille,
} from "@/components/project/use-project-convex";
import { useProject, useProjectPath } from "@/components/project/ProjectProvider";
import { CreatorAvatarDe } from "@/components/creators/VisageAv";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { PricingCreatorsDialog } from "@/components/pricing/PricingCreatorsDialog";
import { ApplyPricingDialog } from "@/components/pricing/ApplyPricingDialog";
import { usePermissions } from "@/components/project/use-permissions";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertTriangleIcon,
  Layers3Icon,
  Loader2Icon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { convexErrorMessage } from "@/lib/convex-error";
import { formatMoney, formatMoneyWhole } from "@/lib/format-rate";
import { formatDate } from "@/lib/format";
import { PAY_CURRENCY_CHOICES, currencySymbol } from "@/lib/currency";
import {
  compareLadders,
  fixedPerVideo,
  formatSeuil,
  ladderSummary,
  pricingKind,
  sameVideoBonus,
  sortedTiers,
  videoBonusSummary,
  PRICING_KIND_LABEL,
  type PricingKind,
} from "@/lib/pricing-shape";
import {
  estimateMissionEarnings,
  missionFixedPrice,
  evaluateBonusTiers,
  tiersOf,
  videoBonusAmount,
  type BonusTier,
  type VideoBonusGrid,
} from "@/lib/pricing-engine";
import {
  VideoBonusEditor,
  emptyVideoBonusForm,
  formToVideoBonus,
  videoBonusToForm,
  type VideoBonusForm,
} from "@/components/pricing/VideoBonusEditor";
import { PayCurrencyWarning } from "@/components/PayCurrencyWarning";
import { FxRatesButton } from "@/components/pricing/FxRatesPanel";
import type { FunctionReturnType } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import { PermissionGate } from "@/components/project/PermissionGate";
import { useIntlLocale } from "@/lib/use-intl-locale";
import {
  compareCreatorRows,
  creatorTab,
  termParts,
  searchKey,
  wholeOrCents,
  type CreatorTab,
  type CreatorUsageRow,
  type PricingPerson,
  type PricingUsage,
  type PricingUsageRow,
} from "@/convex/pricingUsage";

type Pricing = FunctionReturnType<typeof api.pricing.listPricings>[number];

/**
 * Onglets de la vue « Par barème » : l'USAGE d'abord (sert-il encore, et à
 * qui ?), l'archivage ensuite. Un barème archivé sort des trois onglets
 * d'usage : il ne s'attribue plus, quoi qu'en disent ses vieilles missions.
 */
type UsageTab = PricingUsage | "tous" | "archived";
type Section = PricingUsage | "archived";
const SECTIONS: readonly Section[] = ["service", "dormant", "jamais", "archived"];
const SECTION_LABEL: Record<Section, string> = {
  service: "En service",
  dormant: "Dormants",
  jamais: "Jamais servis",
  archived: "Archivés",
};
const SECTION_HINT: Record<Section, string> = {
  service: "missions dans les 30 derniers jours, à venir, ou défi ouvert",
  dormant: "ont servi, plus rien depuis 30 jours",
  jamais: "aucune mission, jamais",
  archived: "ne s'attribuent plus",
};
const SECTION_EMPTY: Record<Section, string> = {
  service: "Aucun barème en service.",
  dormant: "Aucun barème dormant.",
  jamais: "Tous les barèmes ont déjà servi.",
  archived: "Aucun barème archivé.",
};

const CREATOR_TABS: readonly CreatorTab[] = ["actifs", "pause", "sans", "arretes"];
const CREATOR_TAB_LABEL: Record<CreatorTab, string> = {
  actifs: "Actifs",
  pause: "En pause",
  sans: "Sans barème",
  arretes: "Arrêtés",
};

/** Statut écrit à côté du nom — l'actif n'en porte pas, c'est le cas normal. */
const STATUT_LABEL: Record<PricingPerson["status"], string | null> = {
  active: null,
  onboarding: "En démarrage",
  invited: "Invité",
  paused: "En pause",
  churned: "Arrêté",
};
type Template = FunctionReturnType<
  typeof api.pricing.listBonusTemplates
>[number];

type TierForm = {
  seuilVues: string;
  rewardType: "cash" | "nature";
  montant: string;
  libelle: string;
  /** NATURE — ce que l'objet nous coûte réellement (jamais son prix public). */
  coutReel: string;
};

const EMPTY = {
  name: "",
  /** Devise du barème (code ISO minuscule) — "" ⇒ celle du projet. */
  currency: "",
  montantFixe: "",
  nbVideosCible: "",
  tauxCPM: "",
  seuilVuesFixe: "",
  /** Minimum de vues par vidéo activé ? Séparé du nombre : vider le champ ne doit pas replier le bloc. */
  minVuesActif: false,
  /** Pré-rempli à 200, la valeur demandée ; modifiable. */
  minVuesParVideo: "200",
};

function emptyTier(): TierForm {
  return {
    seuilVues: "",
    rewardType: "cash",
    montant: "",
    libelle: "",
    coutReel: "",
  };
}

function tiersToForm(tiers: BonusTier[]): TierForm[] {
  return sortedTiers(tiers).map((t) => ({
    seuilVues: String(t.seuilVues),
    rewardType: t.rewardType,
    montant: t.montant != null ? String(t.montant) : "",
    libelle: t.libelle ?? "",
    coutReel: t.coutReel != null ? String(t.coutReel) : "",
  }));
}

/**
 * Paliers saisis → paliers du domaine. `coutReel` vide reste ABSENT, jamais 0 :
 * « pas encore chiffré » n'est pas « gratuit », et un 0 entrerait tel quel dans
 * le coût complet du moteur.
 */
function formToTiers(tiers: TierForm[]): BonusTier[] {
  return tiers.map((t) => ({
    seuilVues: Number(t.seuilVues),
    rewardType: t.rewardType,
    montant: t.rewardType === "cash" ? Number(t.montant) : undefined,
    libelle: t.rewardType === "nature" ? t.libelle.trim() : undefined,
    coutReel:
      t.rewardType === "nature" && t.coutReel.trim() !== ""
        ? Number(t.coutReel)
        : undefined,
  }));
}

/**
 * Fenêtres à la maquette : carte de 28 px et 26 px d'air. Ce sont des classes
 * UTILITAIRES — seules à passer devant celles du composant (`p-4`, `gap-4`…) ;
 * une règle de app/refonte/reglages.css, rangée dans la couche `components`,
 * perdrait face à elles.
 */
const FEN =
  "jv gap-[18px] rounded-[28px] p-[26px] text-[15px] [&>[data-slot=dialog-close]]:top-[18px] [&>[data-slot=dialog-close]]:right-[18px]";
const FEN_TITRE = "pr-10 text-[22px] leading-[1.2] font-semibold tracking-[-0.025em]";
const FEN_DESC = "text-[14.5px] leading-relaxed text-[var(--jv-tx2)]";
const FEN_PIED =
  "-mx-[26px] -mb-[26px] mt-1 gap-2.5 border-[var(--jv-line)] bg-transparent px-[26px] pt-[18px] pb-[22px]";
const BTN = "h-10 rounded-full px-[18px] text-[14.5px] font-semibold";
const CHAMP = "h-10 px-4 text-[15px] md:text-[14.5px]";
const SELECT = "h-10 data-[size=default]:h-10 rounded-full pl-4 pr-3 text-[14.5px]";

/** Nature du barème : étiquette neutre (aucune nature n'est « bonne » ou « mauvaise »). */
const KIND_CLASS: Record<PricingKind, string> = {
  cpm: "jv-reglages-tg0",
  fixe: "jv-reglages-tg0",
  mixte: "jv-reglages-tg0",
  aucun: "jv-reglages-tg0",
};

/** Type d'un modèle — absent = cumulatif (tous les modèles d'avant). */
function templateKind(t: Template): "cumulative" | "per_video" {
  return t.kind ?? "cumulative";
}

/** Grille par vidéo portée par un modèle « par vidéo ». */
function templateVideoBonus(t: Template): VideoBonusGrid {
  return {
    tiers: t.tiers.map((x) => ({ seuilVues: x.seuilVues, montant: x.montant ?? 0 })),
    cumulative: t.cumulative === true,
  };
}

/** Grille saisie → argument serveur : vide = `null` (« aucun bonus par vidéo »). */
function videoBonusArg(form: VideoBonusForm): VideoBonusGrid | null {
  const grid = formToVideoBonus(form);
  return grid.tiers.length > 0 ? grid : null;
}

/**
 * Admin — barèmes de paie (pricings) du projet, et bibliothèque de MODÈLES
 * d'échelle de bonus.
 *
 * L'écran rendait ses barèmes en prose (« Fixe 0,00 $ pour 60 vidéos · CPM
 * 1,00 $/1000 vues · 1 000 000 → 200,00 $ · … ») : rien n'était aligné, donc
 * rien ne se comparait. Il aligne désormais les termes en colonnes, dit la
 * NATURE d'un barème là où il affichait un « 0,00 $ » trompeur, et signale
 * qu'une échelle de bonus a divergé de son modèle.
 *
 * Deux règles de fond, rappelées partout où elles mordent :
 *   - Fixe et CPM sont FIGÉS à l'attribution (pricingSnapshot) → les modifier
 *     n'affecte que les futures attributions ;
 *   - les PALIERS sont lus EN DIRECT → les modifier change la grille de toutes
 *     les créatrices qui en dépendent, tout de suite.
 */
function PricingsPageContenu() {
  // Devise de paie du PROJET — la devise par défaut d'un barème neuf, et celle
  // des modèles de bonus (qui n'en ont pas). Chaque barème, lui, s'affiche dans
  // SA devise (`p.currency`, résolue serveur) : un barème en euros ne se lit
  // jamais en dollars (cf convex/payCurrency).
  const loc = useIntlLocale();
  const payCurrency = useProject().project.payCurrency;
  const t = useTranslations("admin.money.PricingsPage");
  const money = useMemo(
    () => (n: number) => formatMoney(n, payCurrency, loc),
    [payCurrency, loc],
  );
  const moneyIn = (currency: string | null | undefined) => (n: number) =>
    formatMoney(n, currency ?? payCurrency, loc);

  const pricings = useProjectQueryEnVeille(api.pricing.listPricings, {
    includeArchived: true,
  });
  const templates = useProjectQuery(api.pricing.listBonusTemplates, {});
  const create = useProjectMutation(api.pricing.createPricing);
  const update = useProjectMutation(api.pricing.updatePricing);
  const archive = useProjectMutation(api.pricing.archivePricing);
  const remove = useProjectMutation(api.pricing.deletePricing);
  const setDefaultBonus = useProjectMutation(api.pricing.setDefaultBonusPricing);
  const createTemplate = useProjectMutation(api.pricing.createBonusTemplate);

  // Assignations dont le barème FIGÉ ne correspond plus aux termes actuels du
  // pricing. Éditer un barème en place n'affecte que les futures attributions —
  // rien ne le montrait jusqu'ici, et l'écart restait invisible parce que le
  // pricingId, lui, ne change pas.
  const drift = useProjectQueryEnVeille(api.pricing.listPricingSnapshotDrift, {});
  const [driftFor, setDriftFor] = useState<string | null>(null);
  // « Créatrices sur cette grille » écrit `creators.bonusPricingId`, un champ de
  // RÉMUNÉRATION : le droit qui le garde côté serveur (setPricingCreators) est
  // celui qui décide si l'entrée de menu existe. Un manager sans ce droit garde
  // l'écran des barèmes sans pouvoir déplacer l'argent de quelqu'un.
  const peutPoserLesGrilles = usePermissions().has("creators.pay_terms");
  const [creatorsFor, setCreatorsFor] = useState<Pricing | null>(null);
  // « Appliquer à des vidéos déjà attribuées » : le seul geste qui change le
  // barème FIGÉ de vidéos existantes (nouveau contrat d'une créatrice).
  const [applyFor, setApplyFor] = useState<Pricing | null>(null);

  // Qui utilise quel barème : onglets d'usage, pastilles, vue « Par créateur ».
  const usage = useProjectQueryEnVeille(api.pricing.listPricingUsage, {});
  const [view, setView] = useState<"bareme" | "createur">("bareme");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<UsageTab>("service");
  const [creatorTabSel, setCreatorTabSel] = useState<CreatorTab>("actifs");

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Pricing | null>(null);
  const [form, setForm] = useState({ ...EMPTY });
  const [tiers, setTiers] = useState<TierForm[]>([]);
  const [templateId, setTemplateId] = useState<Id<"bonusTemplates"> | null>(
    null,
  );
  // Grille de BONUS PAR VIDÉO du barème en cours d'édition + sa provenance.
  const [videoBonus, setVideoBonus] = useState<VideoBonusForm>(
    videoBonusToForm(null),
  );
  const [videoBonusTemplateId, setVideoBonusTemplateId] =
    useState<Id<"bonusTemplates"> | null>(null);
  const [busy, setBusy] = useState(false);

  const defaultPricing = pricings?.find((p) => p.isDefaultBonus) ?? null;

  const usageById = useMemo(
    () => new Map((usage?.pricings ?? []).map((u) => [u.pricingId as string, u])),
    [usage],
  );
  const ficheOf = useMemo(() => {
    const m = new Map((usage?.creators ?? []).map((c) => [c.creatorId as string, c.bonusPricingId]));
    return (creatorId: string) => m.get(creatorId) ?? null;
  }, [usage]);

  // Une recherche porte sur TOUS les barèmes, quel que soit l'onglet : on
  // cherche un nom, pas un état — « Juliette » doit trouver ses barèmes
  // dormants comme celui qui sert.
  const q = searchKey(query);
  const searching = q !== "";
  const effectiveTab: UsageTab = searching ? "tous" : tab;

  const counts = useMemo(() => {
    const c: Record<Section, number> = { service: 0, dormant: 0, jamais: 0, archived: 0 };
    for (const p of pricings ?? []) {
      c[p.status === "archived" ? "archived" : (usageById.get(p._id)?.usage ?? "jamais")] += 1;
    }
    return c;
  }, [pricings, usageById]);

  const sections = useMemo(() => {
    if (!pricings || !usage) return null;
    const matches = (p: Pricing) => {
      if (!searching) return true;
      if (searchKey(p.name).includes(q)) return true;
      const u = usageById.get(p._id);
      return (
        !!u &&
        (u.people.some((x) => searchKey(x.name).includes(q)) ||
          (u.lastCreatorName !== null && searchKey(u.lastCreatorName).includes(q)))
      );
    };
    const charge = (p: Pricing) => {
      const u = usageById.get(p._id);
      return (u?.missions30 ?? 0) + (u?.upcoming ?? 0);
    };
    const wanted = effectiveTab === "tous" ? SECTIONS : [effectiveTab];
    return wanted
      .map((section) => {
        const rows = pricings.filter(
          (p) =>
            (p.status === "archived" ? "archived" : (usageById.get(p._id)?.usage ?? "jamais")) ===
              section && matches(p),
        );
        // En service : les plus chargés en haut. Dormants : le plus récemment
        // quitté d'abord. Le reste garde l'ordre alphabétique du serveur.
        if (section === "service") {
          rows.sort((a, b) => charge(b) - charge(a) || a.name.localeCompare(b.name, "fr"));
        } else if (section === "dormant") {
          rows.sort(
            (a, b) =>
              (usageById.get(b._id)?.lastMissionAt ?? 0) -
              (usageById.get(a._id)?.lastMissionAt ?? 0),
          );
        }
        return { section, rows };
      })
      .filter((x) => effectiveTab !== "tous" || x.rows.length > 0);
  }, [pricings, usage, usageById, effectiveTab, searching, q]);
  const visibleCount = sections?.reduce((n, x) => n + x.rows.length, 0) ?? 0;
  const pricingTabs: [UsageTab, string, number][] = [
    ["service", "En service", counts.service],
    ["dormant", "Dormants", counts.dormant],
    ["jamais", "Jamais servis", counts.jamais],
    ["tous", "Tous", pricings?.length ?? 0],
    ...(counts.archived > 0 ? [["archived", "Archivés", counts.archived] as [UsageTab, string, number]] : []),
  ];

  /** « Voir son barème » depuis la vue Par créateur : la ligne, retrouvée par son nom. */
  function showPricing(name: string) {
    setView("bareme");
    setQuery(name);
  }

  function openCreate() {
    setEditing(null);
    setForm({ ...EMPTY, currency: payCurrency ?? "" });
    setTiers([]);
    setTemplateId(null);
    setVideoBonus(videoBonusToForm(null));
    setVideoBonusTemplateId(null);
    setOpen(true);
  }

  function openEdit(p: Pricing) {
    setEditing(p);
    setForm({
      name: p.name,
      currency: p.currency ?? payCurrency ?? "",
      montantFixe: String(p.montantFixe),
      nbVideosCible: String(p.nbVideosCible),
      tauxCPM: String(p.tauxCPM),
      seuilVuesFixe: p.seuilVuesFixe > 0 ? String(p.seuilVuesFixe) : "",
      minVuesActif: p.minVuesParVideo > 0,
      minVuesParVideo: p.minVuesParVideo > 0 ? String(p.minVuesParVideo) : EMPTY.minVuesParVideo,
    });
    setTiers(tiersToForm(p.bonusTiers ?? []));
    setTemplateId(p.bonusTemplateId ?? null);
    setVideoBonus(videoBonusToForm(p.videoBonus));
    setVideoBonusTemplateId(p.videoBonusTemplateId ?? null);
    setOpen(true);
  }

  /** Duplique un barème : le geste JUSTE pour changer un tarif, puisque
   *  modifier en place ne restampe aucune vidéo déjà attribuée. */
  function openDuplicate(p: Pricing) {
    setEditing(null);
    setForm({
      name: `${p.name} (copie)`,
      // La copie part dans la même devise, mais elle reste CHOISISSABLE : c'est
      // le geste pour passer un barème déjà utilisé dans une autre devise.
      currency: p.currency ?? payCurrency ?? "",
      montantFixe: String(p.montantFixe),
      nbVideosCible: String(p.nbVideosCible),
      tauxCPM: String(p.tauxCPM),
      seuilVuesFixe: p.seuilVuesFixe > 0 ? String(p.seuilVuesFixe) : "",
      minVuesActif: p.minVuesParVideo > 0,
      minVuesParVideo: p.minVuesParVideo > 0 ? String(p.minVuesParVideo) : EMPTY.minVuesParVideo,
    });
    setTiers(tiersToForm(p.bonusTiers ?? []));
    setTemplateId(p.bonusTemplateId ?? null);
    setVideoBonus(videoBonusToForm(p.videoBonus));
    setVideoBonusTemplateId(p.videoBonusTemplateId ?? null);
    setOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const args = {
      name: form.name.trim(),
      // Le serveur n'écrit la devise que si elle change vraiment (cf
      // updatePricing) : la renvoyer à chaque enregistrement est sans risque.
      ...(form.currency ? { currency: form.currency } : {}),
      montantFixe: Number(form.montantFixe),
      nbVideosCible: Number(form.nbVideosCible),
      tauxCPM: Number(form.tauxCPM),
      // Champ VIDE = aucune condition, jamais 0 : `Number("")` vaut 0 et aurait
      // enregistré « seuil de 0 vue » sur tous les barèmes qui n'en ont pas.
      seuilVuesFixe:
        form.seuilVuesFixe.trim() === "" ? 0 : Number(form.seuilVuesFixe),
      // Désactivé ou vide = aucun minimum (0, normalisé en absence côté serveur).
      minVuesParVideo:
        form.minVuesActif && form.minVuesParVideo.trim() !== ""
          ? Number(form.minVuesParVideo)
          : 0,
      bonusTiers: formToTiers(tiers),
      // Toujours transmis, y compris à null : sans ça, une simple modification
      // de nom effacerait la provenance et l'écran cesserait de signaler la
      // divergence.
      bonusTemplateId: templateId,
      // Même règle : toujours transmise. `null` = aucun bonus par vidéo.
      videoBonus: videoBonusArg(videoBonus),
      videoBonusTemplateId: videoBonusArg(videoBonus) ? videoBonusTemplateId : null,
    };
    setBusy(true);
    try {
      if (editing) await update({ id: editing._id, ...args });
      else {
        await create(args);
        // Un barème neuf n'a encore servi à personne : sans ça, il naîtrait
        // dans un onglet qu'on ne regarde pas.
        setView("bareme");
        setQuery("");
        setTab("jamais");
      }
      toast.success(editing ? "Barème mis à jour" : "Barème créé");
      setOpen(false);
    } catch (err) {
      toast.error(convexErrorMessage(err, "Une erreur est survenue."));
    } finally {
      setBusy(false);
    }
  }

  async function toggleArchive(p: Pricing) {
    try {
      await archive({ id: p._id, archived: p.status === "active" });
      toast.success(p.status === "active" ? "Barème archivé" : "Barème réactivé");
    } catch (e) {
      toast.error(convexErrorMessage(e, "Une erreur est survenue."));
    }
  }

  async function handleDelete(p: Pricing) {
    try {
      await remove({ id: p._id });
      toast.success("Barème supprimé");
    } catch (e) {
      toast.error(convexErrorMessage(e, "Une erreur est survenue."));
    }
  }

  async function handleSetDefaultBonus(value: string | null) {
    const none = value === null || value === "none";
    try {
      const res = await setDefaultBonus({
        pricingId: none ? null : (value as Id<"pricings">),
      });
      toast.success(
        none
          ? "Grille de bonus par défaut retirée"
          : `Grille par défaut appliquée${
              res.synced > 0
                ? ` · ${res.synced} créateur${res.synced > 1 ? "s" : ""} concernée${res.synced > 1 ? "s" : ""}`
                : ""
            }`,
      );
    } catch (e) {
      toast.error(convexErrorMessage(e, "Une erreur est survenue."));
    }
  }

  /** Fait d'une échelle existante un modèle réutilisable, en un geste. */
  async function saveAsTemplate(p: Pricing) {
    try {
      await createTemplate({
        name: `Échelle — ${p.name}`,
        tiers: tiersOf(p),
      });
      toast.success(`Modèle « Échelle — ${p.name} » créé`);
    } catch (e) {
      toast.error(convexErrorMessage(e, "Une erreur est survenue."));
    }
  }

  const grillesDispo =
    pricings?.filter(
      (p) => p.status === "active" && (p.bonusTiers?.length ?? 0) > 0,
    ) ?? [];
  // Le projet paie-t-il dans plus d'une devise ? Alors la grille par défaut ne
  // vaut que pour SA devise (cf effectiveBonusPricing), et il faut le dire.
  const plusieursDevises =
    new Set((pricings ?? []).map((p) => p.currency ?? payCurrency)).size > 1;

  return (
    <div className="main">
      <PayCurrencyWarning payCurrency={payCurrency} />

      <AdminPageHeader
        title="Pricings"
        subtitle="Fixe mensuel par vidéo, CPM aux vues, paliers de bonus au cumul à vie, bonus par vidéo."
        actions={
          <>
            {/* Un barème dans une autre devise que celle du projet attend son
                taux : il se règle ici (bloc « Réglages du projet »). */}
            <FxRatesButton />
            <button type="button" onClick={openCreate} className="jv-reglages-hb go">
              <PlusIcon aria-hidden />
              Nouveau pricing
            </button>
          </>
        }
      />

      <section className="card" aria-labelledby="pricings-baremes">
        <div className="ch">
          <h2 id="pricings-baremes" className="cti">
            {t("baremes")}
          </h2>
          <div className="jv-reglages-seg" role="group" aria-label="Vue">
            {(
              [
                ["bareme", "Par barème"],
                ["createur", "Par créateur"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={view === key}
                onClick={() => setView(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="ca jv-reglages-caw">
            <label className="jv-reglages-srch jv-reglages-srchw">
              <SearchIcon aria-hidden />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Rechercher un barème ou un créateur…"
                aria-label="Rechercher un barème ou un créateur"
              />
            </label>
          </div>
        </div>

        {view === "bareme" ? (
          <>
            <div className="chips jv-reglages-tabs" role="group" aria-label="Usage des barèmes">
              {pricingTabs.map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setTab(key);
                    setQuery("");
                  }}
                  aria-pressed={effectiveTab === key}
                  className="fc jv-reglages-fc"
                >
                  {label}
                  {pricings !== undefined && usage !== undefined && (
                    <>
                      {" · "}
                      <b>{count}</b>
                    </>
                  )}
                </button>
              ))}
            </div>

            {/* Grille de bonus par défaut — UNE ligne, sur la même surface que ce
                qu'elle désigne. C'était une carte de 200 px avec quatre lignes
                d'explication, qui repoussait la liste sous la ligne de flottaison. */}
            {grillesDispo.length > 0 && (
              <div className="jv-reglages-defbar">
                <span className="mut text-[14.5px] font-medium">Grille de bonus par défaut</span>
                <Select
                  value={defaultPricing?._id ?? "none"}
                  onValueChange={handleSetDefaultBonus}
                  items={[
                    { value: "none", label: "Aucune (grille par créateur)" },
                    ...grillesDispo.map((p) => ({ value: p._id, label: p.name })),
                  ]}
                >
                  <SelectTrigger
                    className={cn(SELECT, "w-full min-w-0 sm:w-80")}
                    aria-label="Grille de bonus par défaut du projet"
                  >
                    {/* Sans SelectValue, le déclencheur ne rend RIEN ; sans `items`
                        sur la racine, il rend la valeur brute (un id Convex). */}
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Aucune (grille par créateur)</SelectItem>
                    {grillesDispo.map((p) => (
                      <SelectItem key={p._id} value={p._id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="jv-reglages-hint">
                  {defaultPricing
                    ? `${defaultPricing.bonusCreatorCount} créateur${defaultPricing.bonusCreatorCount > 1 ? "s" : ""} en héritent · une grille perso prime${
                        plusieursDevises && defaultPricing.currency
                          ? ` · seulement les créateurs payés en ${defaultPricing.currency.toUpperCase()}`
                          : ""
                      }`
                    : "Chaque créateur n'a que sa grille perso, s'il y en a une"}
                </span>
              </div>
            )}

            {sections === null ? (
              <Skeleton className="h-56 w-full rounded-[18px]" />
            ) : visibleCount === 0 ? (
              <div className="jv-reglages-empty">
                <Layers3Icon aria-hidden />
                {pricings!.length === 0
                  ? "Aucun barème. Crée ton premier barème de paie."
                  : searching
                    ? "Aucun barème ne correspond."
                    : effectiveTab === "tous"
                      ? "Aucun barème."
                      : SECTION_EMPTY[effectiveTab]}
              </div>
            ) : (
              <div className="tw">
                <table className="tb jv-reglages-bt">
                  <thead>
                    <tr>
                      <th scope="col">Barème</th>
                      <th scope="col">Créateurs</th>
                      <th scope="col" className="nu">
                        Fixe / vidéo
                      </th>
                      <th scope="col" className="nu">
                        CPM
                      </th>
                      <th scope="col">Bonus</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sections.map(({ section, rows }) => (
                      <Fragment key={section}>
                        {effectiveTab === "tous" && (
                          <tr className="jv-reglages-grp" data-testid="pricing-section">
                            <th scope="colgroup" colSpan={6}>
                              <b>{SECTION_LABEL[section]}</b>
                              <span>{rows.length}</span>
                              <em>{SECTION_HINT[section]}</em>
                            </th>
                          </tr>
                        )}
                        {rows.map((p) => (
                          <PricingRow
                            key={p._id}
                            pricing={p}
                            usage={usageById.get(p._id) ?? null}
                            ficheOf={ficheOf}
                            money={moneyIn(p.currency)}
                            isDefaultRow={p.isDefaultBonus}
                            templates={templates ?? []}
                            driftCount={
                              drift?.find((x) => x.pricingId === p._id)?.driftCount ?? 0
                            }
                            onEdit={() => openEdit(p)}
                            onDuplicate={() => openDuplicate(p)}
                            onShowDrift={() => setDriftFor(p._id)}
                            onSetDefault={() => handleSetDefaultBonus(p._id)}
                            onEditCreators={
                              peutPoserLesGrilles ? () => setCreatorsFor(p) : null
                            }
                            onApplyToVideos={() => setApplyFor(p)}
                            onSaveAsTemplate={() => saveAsTemplate(p)}
                            onArchive={() => toggleArchive(p)}
                            onDelete={() => handleDelete(p)}
                          />
                        ))}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          <CreatorsView
            creators={usage?.creators}
            pricings={pricings}
            usageById={usageById}
            q={q}
            tab={creatorTabSel}
            onTab={(k) => {
              setCreatorTabSel(k);
              setQuery("");
            }}
            payCurrency={payCurrency}
            onShowPricing={showPricing}
          />
        )}
      </section>

      <TemplatesSection
        templates={templates}
        pricings={pricings ?? []}
        money={money}
        payCurrency={payCurrency}
      />

      {creatorsFor && (
        <PricingCreatorsDialog
          pricingId={creatorsFor._id}
          pricingName={creatorsFor.name}
          open
          onOpenChange={(o) => !o && setCreatorsFor(null)}
        />
      )}

      {applyFor && (
        <ApplyPricingDialog
          pricingId={applyFor._id}
          pricingName={applyFor.name}
          open
          onOpenChange={(o) => !o && setApplyFor(null)}
        />
      )}

      {/* Détail de la dérive — les barèmes figés qui ne correspondent plus. */}
      <Dialog
        open={driftFor !== null}
        onOpenChange={(o) => !o && setDriftFor(null)}
      >
        <DialogContent className={cn(FEN, "max-h-[80vh] overflow-y-auto sm:max-w-lg")}>
          {(() => {
            const d = drift?.find((x) => x.pricingId === driftFor);
            if (!d) return null;
            // Chaque génération dans SA devise figée : une vidéo figée à 465 $
            // sous un barème passé en euros ne se lit pas « 465 € ».
            const terms = (
              m: number,
              n: number,
              c: number,
              currency: string | null,
              conditions: { seuilVuesFixe: number; minVuesParVideo: number },
            ) => {
              const enDevise = moneyIn(currency);
              const nombre = (v: number) => new Intl.NumberFormat(loc).format(v);
              return (
                `${enDevise(m)} / ${n} vidéos · CPM ${enDevise(c)}` +
                (conditions.seuilVuesFixe > 0
                  ? ` · fixe conditionné à ${nombre(conditions.seuilVuesFixe)} vues`
                  : "") +
                (conditions.minVuesParVideo > 0
                  ? ` · min. ${nombre(conditions.minVuesParVideo)} vues / vidéo`
                  : " · sans minimum par vidéo")
              );
            };
            return (
              <>
                <DialogHeader>
                  <DialogTitle className={FEN_TITRE}>
                    Barèmes figés — {d.pricingName}
                  </DialogTitle>
                  <DialogDescription className={FEN_DESC}>
                    Le barème est figé à l&apos;attribution : ces assignations
                    gardent les termes en vigueur ce jour-là, et leur paie ne
                    changera pas si tu modifies le barème. Termes actuels :{" "}
                    {terms(
                      d.current.montantFixe,
                      d.current.nbVideosCible,
                      d.current.tauxCPM,
                      d.current.currency,
                      d.current,
                    )}
                    .
                  </DialogDescription>
                </DialogHeader>
                {/* min-w-0 : DialogContent est une GRILLE — sans lui, l'enfant
                    prend sa largeur de contenu et le `truncate` plus bas ne
                    s'applique jamais (le dialogue déborde à l'horizontale). */}
                <div className="flex min-w-0 flex-col gap-3">
                  {d.generations.map((g) => (
                    <div
                      key={`${g.montantFixe}-${g.nbVideosCible}-${g.tauxCPM}-${g.seuilVuesFixe}-${g.minVuesParVideo}-${g.currency ?? ""}`}
                      className="jv-reglages-sub flex flex-col gap-2.5"
                    >
                      <p className="text-[15px] leading-snug font-medium">
                        {g.count} assignation{g.count > 1 ? "s" : ""} à{" "}
                        {terms(g.montantFixe, g.nbVideosCible, g.tauxCPM, g.currency, g)}
                      </p>
                      <ul className="flex flex-col gap-1 text-[13.5px] text-[var(--jv-tx2)]">
                        {g.sample.map((a) => (
                          <li key={a.assignmentId} className="flex min-w-0 gap-3">
                            <span className="w-24 shrink-0 tabular-nums text-[var(--jv-tx3)]">
                              {formatDate(a.createdAt)}
                            </span>
                            <span className="flex-1 truncate text-[var(--jv-tx)]">
                              {a.creatorName}
                            </span>
                            <span className="shrink-0">{a.status}</span>
                          </li>
                        ))}
                        {g.count > g.sample.length && (
                          <li className="text-[var(--jv-tx3)]">
                            … et {g.count - g.sample.length} autre
                            {g.count - g.sample.length > 1 ? "s" : ""} (échantillon
                            borné)
                          </li>
                        )}
                      </ul>
                    </div>
                  ))}
                </div>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      <PricingEditorDialog
        open={open}
        onOpenChange={setOpen}
        editing={editing}
        form={form}
        setForm={setForm}
        tiers={tiers}
        setTiers={setTiers}
        templateId={templateId}
        setTemplateId={setTemplateId}
        videoBonus={videoBonus}
        setVideoBonus={setVideoBonus}
        videoBonusTemplateId={videoBonusTemplateId}
        setVideoBonusTemplateId={setVideoBonusTemplateId}
        templates={templates ?? []}
        pricings={pricings ?? []}
        editingId={editing?._id ?? null}
        payCurrency={payCurrency}
        busy={busy}
        onSubmit={handleSubmit}
      />
    </div>
  );
}

/** Une ligne de barème : nom + nature à gauche, termes alignés, échelle, menu. */
function PricingRow({
  pricing: p,
  usage,
  ficheOf,
  money,
  isDefaultRow,
  templates,
  driftCount,
  onEdit,
  onDuplicate,
  onShowDrift,
  onSetDefault,
  onEditCreators,
  onApplyToVideos,
  onSaveAsTemplate,
  onArchive,
  onDelete,
}: {
  pricing: Pricing;
  /** Qui l'utilise — null tant que la lecture n'est pas arrivée. */
  usage: PricingUsageRow | null;
  /** Barème posé sur la fiche d'un créateur (pour l'infobulle de sa pastille). */
  ficheOf: (creatorId: string) => string | null;
  money: (n: number) => string;
  isDefaultRow: boolean;
  templates: Template[];
  driftCount: number;
  onEdit: () => void;
  onDuplicate: () => void;
  onShowDrift: () => void;
  onSetDefault: () => void;
  /** null = l'utilisateur n'a pas le droit de toucher aux conditions de paie. */
  onEditCreators: (() => void) | null;
  onApplyToVideos: () => void;
  onSaveAsTemplate: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const loc = useIntlLocale();
  const kind = pricingKind(p);
  const tiers = tiersOf(p);
  const perVideo = fixedPerVideo(p);
  const canDelete = p.assignmentCount === 0;

  return (
    <tr
      data-testid="pricing-row"
      data-pricing={p.name}
      data-usage={p.status === "archived" ? "archived" : (usage?.usage ?? undefined)}
      className={cn(
        p.status === "archived" && "jv-reglages-off",
        isDefaultRow && "jv-reglages-def",
      )}
    >
      <th scope="row">
        <span className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onEdit} className="jv-reglages-nm">
            {p.name}
          </button>
          {isDefaultRow && (
            <span className="tg v jv-reglages-tgs">Grille par défaut</span>
          )}
          {p.status === "archived" && (
            <span className="tg jv-reglages-tg0 jv-reglages-tgs">Archivé</span>
          )}
        </span>
        <span className="jv-reglages-meta">
          <span className={`tg jv-reglages-tgs ${KIND_CLASS[kind]}`}>
            {PRICING_KIND_LABEL[kind]}
          </span>
          {/* CONDITION DE VUES — à côté de la nature du barème, parce qu'elle en
              change la nature : un « fixe seul » conditionné n'est pas un
              forfait, c'est un forfait sous réserve. Absente = rien n'est rendu,
              les huit barèmes existants ne bougent pas. */}
          {p.seuilVuesFixe > 0 && (
            <span
              className="tg a jv-reglages-tgs"
              title={`Le fixe n'est dû que si les vidéos du mois cumulent au moins ${new Intl.NumberFormat(loc).format(p.seuilVuesFixe)} vues.`}
            >
              conditionné · {formatSeuil(p.seuilVuesFixe, loc)} vues
            </span>
          )}
          {/* MINIMUM PAR VIDÉO — même famille que la condition du mois : il
              change ce que paie le fixe, donc il se lit à côté de la nature. */}
          {p.minVuesParVideo > 0 && (
            <span
              className="tg a jv-reglages-tgs"
              title={`Une vidéo sous ${new Intl.NumberFormat(loc).format(p.minVuesParVideo)} vues ne touche pas son fixe.`}
            >
              min. {formatSeuil(p.minVuesParVideo, loc)} vues / vidéo
            </span>
          )}
          <span>
            {p.nbVideosCible} vidéo{p.nbVideosCible > 1 ? "s" : ""}
          </span>
        </span>
        {driftCount > 0 && (
          <button type="button" onClick={onShowDrift} className="jv-reglages-drift">
            {driftCount} assignation{driftCount > 1 ? "s" : ""} sur un barème figé
            différent
          </button>
        )}
      </th>

      <td className="jv-reglages-who">
        <CreatorChips usage={usage} ficheOf={ficheOf} />
      </td>

      <NumCell
        value={kind === "cpm" || kind === "aucun" ? null : money(perVideo)}
        unit={
          kind === "cpm" || kind === "aucun"
            ? "pas de fixe"
            : `${money(p.montantFixe)} / ${p.nbVideosCible}`
        }
      />
      <NumCell
        value={kind === "fixe" || kind === "aucun" ? null : money(p.tauxCPM)}
        unit={kind === "fixe" || kind === "aucun" ? "pas de CPM" : "/ 1 000 vues"}
      />

      <td className="jv-reglages-bonus">
        <LadderCell
          tiers={tiers}
          money={money}
          template={templates.find((t) => t._id === p.bonusTemplateId) ?? null}
          quietWhenEmpty={(p.videoBonus?.tiers.length ?? 0) > 0}
        />
        <VideoBonusCell
          grid={p.videoBonus}
          money={money}
          template={templates.find((t) => t._id === p.videoBonusTemplateId) ?? null}
        />
      </td>

      <td className="nu">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={`Actions du barème ${p.name}`}
              className="ib sm jv-reglages-i"
            >
              <MoreHorizontalIcon aria-hidden />
            </button>
          }
        />
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuItem onClick={onEdit}>Modifier le barème</DropdownMenuItem>
          <DropdownMenuItem onClick={onDuplicate}>Dupliquer</DropdownMenuItem>
          {onEditCreators && (
            <DropdownMenuItem onClick={onEditCreators}>
              Créateurs sur cette grille…
            </DropdownMenuItem>
          )}
          {/* Un barème archivé ne s'attribue plus : il ne se ré-applique pas
              non plus (le serveur refuserait, comme à l'assignation). */}
          {p.status === "active" && (
            <DropdownMenuItem onClick={onApplyToVideos}>
              Appliquer à des vidéos déjà attribuées…
            </DropdownMenuItem>
          )}
          {/* Amorce la bibliothèque depuis une échelle qui EXISTE : sans elle,
              le seul chemin vers un premier modèle était de retaper les six
              paliers à la main — exactement ce qu'un modèle sert à éviter. */}
          {tiers.length > 0 && (
            <DropdownMenuItem onClick={onSaveAsTemplate}>
              Enregistrer l&apos;échelle comme modèle
            </DropdownMenuItem>
          )}
          {tiers.length > 0 && !isDefaultRow && p.status === "active" && (
            <DropdownMenuItem onClick={onSetDefault}>
              Définir comme grille par défaut
            </DropdownMenuItem>
          )}
          {driftCount > 0 && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onShowDrift}>
                Voir les {driftCount} barèmes figés
              </DropdownMenuItem>
            </>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={onArchive}>
            {p.status === "active" ? "Archiver" : "Réactiver"}
          </DropdownMenuItem>
          {/* Désactivé AVEC son motif plutôt que proposé puis refusé par le
              serveur : `deletePricing` lève dès qu'une vidéo porte le barème. */}
          <DropdownMenuItem
            variant="destructive"
            disabled={!canDelete}
            onClick={canDelete ? onDelete : undefined}
          >
            <span className="flex w-full items-baseline justify-between gap-2">
              Supprimer
              {!canDelete && (
                <small className="text-[12px] text-[var(--jv-tx3)]">
                  {p.assignmentCount} vidéo{p.assignmentCount > 1 ? "s" : ""}
                </small>
              )}
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      </td>
    </tr>
  );
}

/** Jour court dans le fuseau de l'équipe : « 9 nov. ». */
function useJourCourt() {
  const loc = useIntlLocale();
  return useMemo(() => {
    const f = new Intl.DateTimeFormat(loc, {
      day: "numeric",
      month: "short",
      timeZone: "Europe/Paris",
    });
    return (ms: number) => f.format(ms);
  }, [loc]);
}

/**
 * À QUI sert un barème : une pastille par créateur, trois au plus.
 *   - pleine : il a des missions sur ce barème (30 derniers jours ou à venir) ;
 *   - en pointillés : le barème est sur sa fiche, sans aucune mission dessus ;
 *   - grisée : il est en pause ou arrêté.
 */
function CreatorChips({
  usage,
  ficheOf,
}: {
  usage: PricingUsageRow | null;
  ficheOf: (creatorId: string) => string | null;
}) {
  const jour = useJourCourt();
  if (!usage) return null;
  const shown = usage.people.slice(0, 3);
  const rest = usage.people.slice(3);
  const nobody = usage.people.length === 0;
  const last =
    usage.usage === "dormant" && usage.lastMissionAt !== null ? (
      <span className="jv-reglages-last">
        Dernière mission le {jour(usage.lastMissionAt)}
        {nobody && usage.lastCreatorName ? ` · ${usage.lastCreatorName}` : ""}
      </span>
    ) : null;

  return (
    <div className="jv-reglages-chips">
      {nobody &&
        (usage.challengeName ? (
          <span className="jv-reglages-defi">{usage.challengeName}</span>
        ) : (
          <span className="jv-reglages-nobody">
            {usage.usage === "dormant"
              ? "Plus personne"
              : usage.usage === "jamais"
                ? "Personne"
                : "—"}
          </span>
        ))}
      {shown.map((person) => (
        <CreatorChip key={person.creatorId} person={person} fiche={ficheOf(person.creatorId)} />
      ))}
      {rest.length > 0 && (
        <Tooltip>
          <TooltipTrigger
            render={
              <span className="jv-reglages-more" tabIndex={0}>
                +{rest.length}
              </span>
            }
          />
          <TooltipContent className="max-w-72">
            {rest.map((x) => x.name).join(", ")}
          </TooltipContent>
        </Tooltip>
      )}
      {last}
    </div>
  );
}

function CreatorChip({ person, fiche }: { person: PricingPerson; fiche: string | null }) {
  const active = person.missions30 > 0 || person.upcoming > 0;
  const off = person.status === "paused" || person.status === "churned";
  // Un prénom suffit dans une pastille ; le nom complet est dans l'infobulle.
  const label = person.name.length > 12 ? person.name.split(/\s+/)[0] : person.name;
  const statut = STATUT_LABEL[person.status];
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className="jv-reglages-chip"
            data-testid="pricing-creator-chip"
            data-creator={person.name}
            data-state={active ? "missions" : "fiche"}
            data-off={off ? "" : undefined}
            tabIndex={0}
          >
            <CreatorAvatarDe
              creatorId={person.creatorId}
              name={person.name}
              jv
              className="size-6 text-[10px]"
            />
            {label}
          </span>
        }
      />
      <TooltipContent className="flex-col items-start gap-0.5 rounded-[12px] px-3.5 py-2.5 text-[13px]">
        <b className="text-[13.5px] font-semibold">
          {person.name}
          {statut ? ` · ${statut.toLowerCase()}` : ""}
        </b>
        <span className="opacity-75">
          {person.missions30} mission{person.missions30 > 1 ? "s" : ""} sur 30 jours ·{" "}
          {person.upcoming} à venir
        </span>
        <span className="opacity-75">
          {person.onFiche
            ? "Barème de sa fiche"
            : fiche
              ? "Autre barème sur sa fiche"
              : "Aucun barème sur sa fiche"}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * La même question à l'envers : chaque créateur, le barème de sa fiche et son
 * tarif en une phrase, à côté de son nom.
 */
function CreatorsView({
  creators,
  pricings,
  usageById,
  q,
  tab,
  onTab,
  payCurrency,
  onShowPricing,
}: {
  creators: CreatorUsageRow[] | undefined;
  pricings: Pricing[] | undefined;
  usageById: Map<string, PricingUsageRow>;
  q: string;
  tab: CreatorTab;
  onTab: (tab: CreatorTab) => void;
  payCurrency: string | null | undefined;
  onShowPricing: (name: string) => void;
}) {
  const loc = useIntlLocale();
  const projectPath = useProjectPath();
  const router = useRouter();
  const pricingById = useMemo(
    () => new Map((pricings ?? []).map((p) => [p._id as string, p])),
    [pricings],
  );
  const searching = q !== "";

  const counts = useMemo(() => {
    const c: Record<CreatorTab, number> = { actifs: 0, pause: 0, sans: 0, arretes: 0 };
    for (const r of creators ?? []) c[creatorTab(r)] += 1;
    return c;
  }, [creators]);

  const groups = useMemo(() => {
    if (!creators) return null;
    const matches = (r: CreatorUsageRow) => {
      if (!searching) return true;
      if (searchKey(r.name).includes(q)) return true;
      const p = r.bonusPricingId ? pricingById.get(r.bonusPricingId) : undefined;
      return !!p && searchKey(p.name).includes(q);
    };
    const wanted = searching ? CREATOR_TABS : [tab];
    return wanted
      .map((k) => ({
        tab: k,
        rows: creators.filter((r) => creatorTab(r) === k && matches(r)).sort(compareCreatorRows),
      }))
      .filter((g) => !searching || g.rows.length > 0);
  }, [creators, pricingById, searching, q, tab]);
  const total = groups?.reduce((n, g) => n + g.rows.length, 0) ?? 0;

  function tarif(p: Pricing): string {
    const cur = p.currency ?? payCurrency;
    const amount = (n: number) =>
      wholeOrCents(
        n,
        (x) => formatMoneyWhole(x, cur, loc),
        (x) => formatMoney(x, cur, loc),
      );
    const parts = termParts({
      montantFixe: p.montantFixe,
      nbVideosCible: p.nbVideosCible,
      tauxCPM: p.tauxCPM,
      hasVideoBonus: (p.videoBonus?.tiers.length ?? 0) > 0,
      hasTiers: tiersOf(p).length > 0,
    }).map((part) => {
      switch (part.kind) {
        case "fixe":
          return `${amount(part.amount)} pour ${part.videos} vidéo${part.videos > 1 ? "s" : ""}`;
        case "cpm":
          return `${amount(part.amount)} CPM`;
        case "videoBonus":
          return "bonus de vues";
        case "tiers":
          return "paliers de vues";
      }
    });
    return parts.length > 0 ? parts.join(" + ") : "Rien de payé";
  }

  return (
    <>
      <div className="chips jv-reglages-tabs" role="group" aria-label="Statut des créateurs">
        {CREATOR_TABS.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => onTab(k)}
            aria-pressed={!searching && tab === k}
            className="fc jv-reglages-fc"
          >
            {CREATOR_TAB_LABEL[k]}
            {creators !== undefined && (
              <>
                {" · "}
                <b>{counts[k]}</b>
              </>
            )}
          </button>
        ))}
      </div>

      {groups === null || pricings === undefined ? (
        <Skeleton className="h-56 w-full rounded-[18px]" />
      ) : total === 0 ? (
        <div className="jv-reglages-empty">
          <Layers3Icon aria-hidden />
          {searching ? "Aucun créateur ne correspond." : "Aucun créateur ici."}
        </div>
      ) : (
        <div className="tw">
          <table className="tb jv-reglages-bt jv-reglages-ct">
            <thead>
              <tr>
                <th scope="col">Créateur</th>
                <th scope="col">Barème de sa fiche</th>
                <th scope="col" className="nu">
                  Missions 30 j
                </th>
                <th scope="col" className="nu">
                  À venir
                </th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.tab}>
                  {searching && (
                    <tr className="jv-reglages-grp">
                      <th scope="colgroup" colSpan={5}>
                        <b>{CREATOR_TAB_LABEL[g.tab]}</b>
                        <span>{g.rows.length}</span>
                      </th>
                    </tr>
                  )}
                  {g.rows.map((r) => {
                    const p = r.bonusPricingId ? pricingById.get(r.bonusPricingId) : undefined;
                    const statut = STATUT_LABEL[r.status];
                    const etat = p
                      ? p.status === "archived"
                        ? "archived"
                        : (usageById.get(p._id)?.usage ?? "jamais")
                      : null;
                    return (
                      <tr
                        key={r.creatorId}
                        data-testid="pricing-creator-row"
                        data-creator={r.name}
                        className={cn(
                          (r.status === "paused" || r.status === "churned") && "jv-reglages-off",
                        )}
                      >
                        <th scope="row">
                          <span className="jv-reglages-cr">
                            <CreatorAvatarDe
                              creatorId={r.creatorId}
                              name={r.name}
                              jv
                              className="size-8 text-[12px]"
                            />
                            <Link
                              href={projectPath(`/createurs/${r.creatorId}`)}
                              prefetch={false}
                              className="jv-reglages-nm"
                            >
                              {r.name}
                            </Link>
                            {statut && (
                              <span className="tg jv-reglages-tg0 jv-reglages-tgs">{statut}</span>
                            )}
                            {p && (
                              <span className="jv-reglages-tarif" data-testid="pricing-creator-terms">
                                {tarif(p)}
                              </span>
                            )}
                          </span>
                        </th>
                        <td>
                          {p ? (
                            <span className="jv-reglages-bdot" data-usage={etat ?? undefined}>
                              {p.name}
                            </span>
                          ) : (
                            <span className="tg a jv-reglages-tgs">Aucun barème sur sa fiche</span>
                          )}
                        </td>
                        <td className="nu">
                          <span className={cn("jv-reglages-amt", r.missions30 === 0 && "x")}>
                            {r.missions30 || "—"}
                          </span>
                        </td>
                        <td className="nu">
                          <span className={cn("jv-reglages-amt", r.upcoming === 0 && "x")}>
                            {r.upcoming || "—"}
                          </span>
                        </td>
                        <td className="nu">
                          <DropdownMenu>
                            <DropdownMenuTrigger
                              render={
                                <button
                                  type="button"
                                  aria-label={`Actions pour ${r.name}`}
                                  className="ib sm jv-reglages-i"
                                >
                                  <MoreHorizontalIcon aria-hidden />
                                </button>
                              }
                            />
                            <DropdownMenuContent align="end" className="w-52">
                              <DropdownMenuItem
                                onClick={() => router.push(projectPath(`/createurs/${r.creatorId}`))}
                              >
                                Ouvrir sa fiche
                              </DropdownMenuItem>
                              {p && (
                                <DropdownMenuItem onClick={() => onShowPricing(p.name)}>
                                  Voir son barème
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      </tr>
                    );
                  })}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/**
 * Cellule numérique alignée. `value` à null = le barème ne paie PAS par ce
 * canal : un tiret, pas un « 0,00 $ » qui inviterait à comparer ce qui n'est
 * pas comparable.
 */
function NumCell({ value, unit }: { value: string | null; unit: string }) {
  return (
    <td className="nu">
      <span className={cn("jv-reglages-amt", value === null && "x")}>
        {value ?? "—"}
      </span>
      <span className="jv-reglages-unit">{unit}</span>
    </td>
  );
}

/** Micro-échelle + sommet + divergence, UNIQUEMENT face à un modèle assumé. */
function LadderCell({
  tiers,
  money,
  template,
  quietWhenEmpty = false,
}: {
  tiers: BonusTier[];
  money: (n: number) => string;
  template: Template | null;
  /** Le barème porte un bonus par vidéo : « Aucun palier » n'y serait que du bruit. */
  quietWhenEmpty?: boolean;
}) {
  const loc = useIntlLocale();
  const summary = ladderSummary(tiers, money);
  if (summary.count === 0) {
    if (quietWhenEmpty) return null;
    return <span className="text-[14px] text-[var(--jv-tx3)]">Aucun palier</span>;
  }
  // Chaque barre se lit au survol : « 100 k vues → 50 € ».
  const ordre = sortedTiers(tiers);

  // On ne compare QU'À UN MODÈLE — une provenance que quelqu'un a posée.
  //
  // La première version comparait aussi à la grille par défaut du projet : le
  // badge s'allumait alors sur presque chaque ligne (un barème brésilien n'a
  // aucune raison de porter l'échelle française), et un avertissement qui se
  // déclenche partout n'avertit plus de rien. Personne n'a décidé que ces
  // échelles-là devaient coïncider ; le modèle, lui, est un engagement explicite.
  const cmp = template ? compareLadders(tiers, template.tiers) : null;

  return (
    <div className="jv-reglages-ladw">
      <div className="jv-reglages-lad">
        <span className="jv-reglages-bars">
          {summary.steps.map((h, i) => {
            const palier = ordre[i];
            return (
              <i
                key={i}
                style={{ height: `${Math.round(h * 20)}px` }}
                title={
                  palier
                    ? `${formatSeuil(palier.seuilVues, loc)} vues → ${
                        palier.rewardType === "cash"
                          ? money(palier.montant ?? 0)
                          : (palier.libelle ?? "")
                      }`
                    : undefined
                }
              />
            );
          })}
        </span>
        <span className="min-w-0">
          <b>
            {summary.count} palier{summary.count > 1 ? "s" : ""}
          </b>
          {summary.topLabel && <> · jusqu&apos;à {summary.topLabel}</>}
        </span>
      </div>
      {cmp && !cmp.identical && (
        <span className="jv-reglages-div">
          ≠ du modèle « {template!.name} » — {cmp.differing} palier
          {cmp.differing > 1 ? "s divergent" : " diverge"}
        </span>
      )}
      {cmp?.identical && (
        <span className="jv-reglages-same">
          Identique au modèle « {template!.name} »
        </span>
      )}
    </div>
  );
}

/**
 * Grille de BONUS PAR VIDÉO d'un barème, sous l'échelle de paliers. Absente =
 * rien de rendu : les barèmes sans bonus par vidéo gardent leur ligne d'avant.
 */
function VideoBonusCell({
  grid,
  money,
  template,
}: {
  grid: VideoBonusGrid | null;
  money: (n: number) => string;
  template: Template | null;
}) {
  if (!grid || grid.tiers.length === 0) return null;
  const summary = videoBonusSummary(grid);
  const identical = template ? sameVideoBonus(grid, templateVideoBonus(template)) : null;
  return (
    <div className="jv-reglages-ladw">
      <div className="jv-reglages-lad">
        <span className="tg v">Par vidéo</span>
        <span className="min-w-0">
          <b>
            {summary.count} seuil{summary.count > 1 ? "s" : ""}
          </b>{" "}
          · jusqu&apos;à {money(summary.topAmount)}/vidéo ·{" "}
          {summary.cumulative ? "cumulables" : "non cumulables"}
        </span>
      </div>
      {template && identical === false && (
        <span className="jv-reglages-div">≠ du modèle « {template.name} »</span>
      )}
    </div>
  );
}

/**
 * BIBLIOTHÈQUE DE MODÈLES d'échelle. Un modèle ne paie rien : l'appliquer
 * RECOPIE ses paliers dans les barèmes choisis, et c'est le barème qui paie.
 * Deux types : CUMULATIF (paliers sur le cumul à vie de la créatrice, recopiés
 * dans l'échelle du barème) et PAR VIDÉO (seuils sur les vues d'une vidéo,
 * recopiés dans la grille par vidéo du barème).
 */
function TemplatesSection({
  templates,
  pricings,
  money,
  payCurrency,
}: {
  templates: Template[] | undefined;
  pricings: Pricing[];
  money: (n: number) => string;
  payCurrency: string | null | undefined;
}) {
  const createTpl = useProjectMutation(api.pricing.createBonusTemplate);
  const updateTpl = useProjectMutation(api.pricing.updateBonusTemplate);
  const deleteTpl = useProjectMutation(api.pricing.deleteBonusTemplate);
  const applyTpl = useProjectMutation(api.pricing.applyBonusTemplate);

  const [editorFor, setEditorFor] = useState<Template | "new" | null>(null);
  const [applyFor, setApplyFor] = useState<Template | null>(null);

  async function handleDelete(t: Template) {
    try {
      await deleteTpl({ id: t._id });
      toast.success("Modèle supprimé");
    } catch (e) {
      toast.error(convexErrorMessage(e, "Une erreur est survenue."));
    }
  }

  return (
    <section className="card" aria-labelledby="pricings-modeles">
      <div className="ch">
        <h2 id="pricings-modeles" className="cti">
          Modèles de bonus
        </h2>
        <div className="ca">
          <button
            type="button"
            className="ol jv-reglages-i"
            onClick={() => setEditorFor("new")}
          >
            <PlusIcon aria-hidden />
            Nouveau modèle
          </button>
        </div>
      </div>
      <p className="jv-reglages-hint -mt-1.5 max-w-3xl">
        Cumulatifs (paliers sur le total des vues du créateur) ou par
        vidéo (seuils sur les vues d&apos;une vidéo), saisis une fois, à
        piquer dans n&apos;importe quel barème. Un modèle ne paie rien :
        l&apos;appliquer recopie sa grille dans le barème.
      </p>

      {templates === undefined ? (
        <Skeleton className="h-20 w-full rounded-[18px]" />
      ) : templates.length === 0 ? (
        <div className="jv-reglages-empty">
          <Layers3Icon aria-hidden />
          <span className="max-w-md">
            Aucun modèle. Le plus court : sur un barème dont l&apos;échelle te
            convient, menu «&nbsp;···&nbsp;» → «&nbsp;Enregistrer l&apos;échelle
            comme modèle&nbsp;». Sinon, pars d&apos;une page blanche.
          </span>
        </div>
      ) : (
        <div className="lst jv-reglages-lines">
          {templates.map((t) => {
            const perVideo = templateKind(t) === "per_video";
            const users = pricings.filter((p) =>
              perVideo ? p.videoBonusTemplateId === t._id : p.bonusTemplateId === t._id,
            );
            const diverged = users.filter((p) =>
              perVideo
                ? !sameVideoBonus(p.videoBonus, templateVideoBonus(t))
                : !compareLadders(tiersOf(p), t.tiers).identical,
            );
            const summary = ladderSummary(t.tiers, money);
            const vbSummary = perVideo ? videoBonusSummary(templateVideoBonus(t)) : null;
            // ⚠️ Le plus petit `div` qui contient le bouton du nom doit aussi
            // contenir la nature et « Appliquer… » (e2e pricing-video-bonus) :
            // tout ce qui est dans la ligne est en `span`.
            return (
              <div key={t._id} className="tx jv-reglages-tpl">
                <span className="jv-reglages-ic" aria-hidden>
                  <Layers3Icon />
                </span>
                <span className="txm">
                  <span className="n">
                    <button
                      type="button"
                      onClick={() => setEditorFor(t)}
                      className="jv-reglages-nm"
                    >
                      {t.name}
                    </button>
                  </span>
                  <span className="s">
                    <span
                      className={cn(
                        "tg jv-reglages-tgs",
                        perVideo ? "v" : "jv-reglages-tg0",
                      )}
                    >
                      {perVideo ? "Par vidéo" : "Cumulatif"}
                    </span>
                    <span>
                      {vbSummary
                        ? `${vbSummary.count} seuil${vbSummary.count > 1 ? "s" : ""} · jusqu'à ${money(vbSummary.topAmount)}/vidéo · ${vbSummary.cumulative ? "cumulables" : "non cumulables"}`
                        : `${summary.count} palier${summary.count > 1 ? "s" : ""}${summary.topLabel ? ` · jusqu'à ${summary.topLabel}` : ""}`}
                    </span>
                  </span>
                </span>
                <span className="text-[14px] whitespace-nowrap text-[var(--jv-tx3)]">
                  {users.length === 0
                    ? "Aucun barème"
                    : `${users.length} barème${users.length > 1 ? "s" : ""}`}
                  {diverged.length > 0 && (
                    <span className="text-[var(--jv-warn)]">
                      {" "}
                      · {diverged.length} a divergé
                    </span>
                  )}
                </span>
                <span className="ca">
                  <button
                    type="button"
                    className="sp jv-reglages-i"
                    onClick={() => setApplyFor(t)}
                  >
                    Appliquer…
                  </button>
                  <button
                    type="button"
                    className="sp jv-reglages-i neg"
                    onClick={() => handleDelete(t)}
                  >
                    Supprimer
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}

      <TemplateEditorDialog
        target={editorFor}
        onClose={() => setEditorFor(null)}
        payCurrency={payCurrency}
        money={money}
        onSave={async (input) => {
          if (editorFor === "new") await createTpl(input);
          else if (editorFor) await updateTpl({ id: editorFor._id, ...input });
        }}
      />

      <ApplyTemplateDialog
        template={applyFor}
        pricings={pricings}
        money={money}
        onClose={() => setApplyFor(null)}
        onApply={async (pricingIds) => {
          const res = await applyTpl({
            templateId: applyFor!._id,
            pricingIds,
          });
          toast.success(
            `Modèle appliqué à ${res.pricings} barème${res.pricings > 1 ? "s" : ""}` +
              (res.creatorsSynced > 0
                ? ` · ${res.creatorsSynced} créateur${res.creatorsSynced > 1 ? "s" : ""} resynchronisée${res.creatorsSynced > 1 ? "s" : ""}`
                : ""),
          );
        }}
      />
    </section>
  );
}

type TemplateInput = {
  name: string;
  tiers: BonusTier[];
  kind: "cumulative" | "per_video";
  cumulative?: boolean;
};

/**
 * Éditeur de modèle : un TYPE (choisi à la création, figé ensuite), un nom, une
 * échelle. Aucun fixe, aucun CPM.
 */
function TemplateEditorDialog({
  target,
  onClose,
  payCurrency,
  money,
  onSave,
}: {
  target: Template | "new" | null;
  onClose: () => void;
  payCurrency: string | null | undefined;
  money: (n: number) => string;
  onSave: (input: TemplateInput) => Promise<void>;
}) {
  // Clé de remontage : le dialogue se réinitialise à chaque cible plutôt que de
  // garder la saisie du modèle précédent.
  const key = target === "new" ? "new" : (target?._id ?? "none");

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(o) => !o && onClose()}
      key={key}
    >
      <DialogContent className={cn(FEN, "max-h-[88vh] overflow-y-auto sm:max-w-xl")}>
        <DialogHeader>
          <DialogTitle className={FEN_TITRE}>
            {target === "new" ? "Nouveau modèle" : "Modifier le modèle"}
          </DialogTitle>
          <DialogDescription className={FEN_DESC}>
            Modifier un modèle ne change AUCUN barème : rien ne bouge tant que tu
            ne l&apos;appliques pas, et l&apos;application annonce d&apos;abord
            ce qu&apos;elle touche.
          </DialogDescription>
        </DialogHeader>
        {target !== null && (
          <TemplateEditorForm
            target={target}
            onClose={onClose}
            payCurrency={payCurrency}
            money={money}
            onSave={onSave}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Le formulaire, amorcé UNE fois depuis sa cible par ses états initiaux — il
 * est remonté à chaque cible par la clé du dialogue. (La version précédente
 * amorçait en appelant les setters du parent pendant le rendu, ce que React
 * signale comme une mise à jour d'un composant pendant le rendu d'un autre.)
 */
function TemplateEditorForm({
  target,
  onClose,
  payCurrency,
  money,
  onSave,
}: {
  target: Template | "new";
  onClose: () => void;
  payCurrency: string | null | undefined;
  money: (n: number) => string;
  onSave: (input: TemplateInput) => Promise<void>;
}) {
  const initial = target === "new" ? null : target;
  const initialKind = initial ? templateKind(initial) : "cumulative";
  const [name, setName] = useState(initial?.name ?? "");
  const [kind, setKind] = useState<"cumulative" | "per_video">(initialKind);
  const [tiers, setTiers] = useState<TierForm[]>(() =>
    initial && initialKind === "cumulative" ? tiersToForm(initial.tiers) : [emptyTier()],
  );
  const [videoBonus, setVideoBonus] = useState<VideoBonusForm>(() =>
    initial && initialKind === "per_video"
      ? videoBonusToForm(templateVideoBonus(initial))
      : emptyVideoBonusForm(),
  );
  const [busy, setBusy] = useState(false);

  return (
    <form
      className="jv-reglages-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          if (kind === "per_video") {
            const grid = formToVideoBonus(videoBonus);
            await onSave({
              name: name.trim(),
              kind,
              cumulative: grid.cumulative,
              tiers: grid.tiers.map((t) => ({
                seuilVues: t.seuilVues,
                rewardType: "cash",
                montant: t.montant,
              })),
            });
          } else {
            await onSave({ name: name.trim(), kind, tiers: formToTiers(tiers) });
          }
          toast.success(target === "new" ? "Modèle créé" : "Modèle mis à jour");
          onClose();
        } catch (err) {
          toast.error(convexErrorMessage(err, "Une erreur est survenue."));
        } finally {
          setBusy(false);
        }
      }}
    >
      <TemplateKindChooser kind={kind} setKind={setKind} locked={target !== "new"} />
      <div className="jv-reglages-field">
        <Label htmlFor="tpl-name">Nom du modèle</Label>
        <Input
          id="tpl-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={
            kind === "per_video" ? "Bonus par vidéo standard" : "Échelle Snytch standard"
          }
          className={CHAMP}
          required
        />
      </div>
      {kind === "per_video" ? (
        <VideoBonusEditor
          form={videoBonus}
          setForm={setVideoBonus}
          payCurrency={payCurrency}
          money={money}
        />
      ) : (
        <TierEditor tiers={tiers} setTiers={setTiers} payCurrency={payCurrency} />
      )}
      <DialogFooter className={FEN_PIED}>
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={busy}
          className={BTN}
        >
          Annuler
        </Button>
        <Button type="submit" disabled={busy} className={BTN}>
          {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
          {target === "new" ? "Créer" : "Enregistrer"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * TYPE DE MODÈLE — la première question d'un nouveau modèle, parce qu'elle
 * décide de tout le reste du formulaire. Figé ensuite : les deux types se
 * recopient dans deux champs différents du barème.
 */
function TemplateKindChooser({
  kind,
  setKind,
  locked,
}: {
  kind: "cumulative" | "per_video";
  setKind: (k: "cumulative" | "per_video") => void;
  locked: boolean;
}) {
  const options = [
    {
      value: "cumulative" as const,
      title: "Bonus cumulatif",
      hint: "Paliers sur le total des vues du créateur, à vie (ex. 1 M vues cumulées → 200 $).",
    },
    {
      value: "per_video" as const,
      title: "Bonus par vidéo",
      hint: "Seuils sur les vues d'UNE vidéo (ex. 50 k vues → 10 $). Chaque vidéo touche le sien.",
    },
  ];
  return (
    <fieldset className="jv-reglages-field">
      <legend className="mb-2 text-[14px] font-medium text-[var(--jv-tx2)]">
        Type de bonus
      </legend>
      <div className="grid gap-2.5 sm:grid-cols-2">
        {options
          .filter((o) => !locked || o.value === kind)
          .map((o) => (
            <label
              key={o.value}
              className={cn("jv-reglages-kind", locked && "cursor-default")}
            >
              <input
                type="radio"
                name="template-kind"
                value={o.value}
                checked={kind === o.value}
                onChange={() => setKind(o.value)}
                disabled={locked}
              />
              <span className="min-w-0">
                <span className="n">{o.title}</span>
                <span className="s">{o.hint}</span>
              </span>
            </label>
          ))}
      </div>
      {locked && (
        <p className="jv-reglages-hint">
          Le type d&apos;un modèle ne se change pas : crée un nouveau modèle.
        </p>
      )}
    </fieldset>
  );
}

/** Choix des barèmes à réécrire, avec l'effectif touché AVANT d'écrire. */
function ApplyTemplateDialog({
  template,
  pricings,
  money,
  onClose,
  onApply,
}: {
  template: Template | null;
  pricings: Pricing[];
  money: (n: number) => string;
  onClose: () => void;
  onApply: (pricingIds: Id<"pricings">[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const candidates = pricings.filter((p) => p.status === "active");
  const perVideo = template !== null && templateKind(template) === "per_video";
  const tplGrid = template && perVideo ? templateVideoBonus(template) : null;
  const impacted = candidates
    .filter((p) => selected.has(p._id))
    .reduce((s, p) => s + p.bonusCreatorCount, 0);
  // Par vidéo, l'effectif qui compte est celui des VIDÉOS du barème encore
  // ouvertes (ni payées ni annulées) : la grille est lue en direct sur elles.
  const impactedVideos = candidates
    .filter((p) => selected.has(p._id))
    .reduce((s, p) => s + p.openAssignmentCount, 0);

  return (
    <Dialog
      open={template !== null}
      onOpenChange={(o) => !o && onClose()}
      key={template?._id ?? "none"}
    >
      <DialogContent className={cn(FEN, "max-h-[85vh] overflow-y-auto sm:max-w-lg")}>
        <DialogHeader>
          <DialogTitle className={FEN_TITRE}>Appliquer « {template?.name} »</DialogTitle>
          <DialogDescription className={FEN_DESC}>
            {perVideo ? (
              <>
                La grille du modèle REMPLACE le bonus par vidéo des barèmes
                cochés (leur échelle cumulative ne bouge pas). Elle est lue en
                direct : toutes les vidéos de ces barèmes dont le cycle
                n&apos;est pas encore payé y ont droit tout de suite, y compris
                celles déjà publiées. Les cycles déjà payés ne bougent pas.
              </>
            ) : (
              <>
                Les paliers du modèle REMPLACENT l&apos;échelle des barèmes
                cochés. Les paliers sont lus en direct : les créateurs
                concernés voient la nouvelle échelle immédiatement, et ceux
                qui ont déjà franchi un palier ajouté le débloquent tout de
                suite. Les bonus déjà débloqués sont immuables — abaisser un
                seuil en ajoute, le relever n&apos;en retire aucun.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="-mx-3 flex min-w-0 flex-col">
          {candidates.map((p) => {
            const cmp =
              template && !perVideo
                ? compareLadders(tiersOf(p), template.tiers)
                : null;
            const vbStatus = tplGrid
              ? sameVideoBonus(p.videoBonus, tplGrid)
                ? "déjà identique au modèle"
                : p.videoBonus
                  ? "remplace sa grille par vidéo actuelle"
                  : "n'a pas encore de bonus par vidéo"
              : null;
            return (
              <label key={p._id} className="jv-reglages-chk">
                <Checkbox
                  checked={selected.has(p._id)}
                  onCheckedChange={(c) =>
                    setSelected((s) => {
                      const next = new Set(s);
                      if (c) next.add(p._id);
                      else next.delete(p._id);
                      return next;
                    })
                  }
                  className="mt-1"
                />
                <span className="min-w-0 flex-1">
                  <span className="n">{p.name}</span>
                  <span className="s">
                    {vbStatus !== null ? (
                      <>
                        {vbStatus}
                        {p.openAssignmentCount > 0 &&
                          ` · ${p.openAssignmentCount} vidéo${p.openAssignmentCount > 1 ? "s" : ""} non payée${p.openAssignmentCount > 1 ? "s" : ""}`}
                      </>
                    ) : (
                      <>
                        {cmp?.identical
                          ? "déjà identique au modèle"
                          : `${cmp?.differing ?? 0} palier${(cmp?.differing ?? 0) > 1 ? "s" : ""} sera réécrit`}
                        {p.bonusCreatorCount > 0 &&
                          ` · ${p.bonusCreatorCount} créateur${p.bonusCreatorCount > 1 ? "s" : ""}`}
                      </>
                    )}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
        {perVideo && selected.size > 0 && (
          <p className="jv-reglages-note">
            <b>
              {impactedVideos} vidéo{impactedVideos > 1 ? "s" : ""} non payée
              {impactedVideos > 1 ? "s" : ""}
            </b>{" "}
            sur ce{selected.size > 1 ? "s" : ""} barème{selected.size > 1 ? "s" : ""}{" "}
            (dont celles d&apos;un cycle réglé mais pas encore marquées payées,
            qui ne bougeront pas). Maximum par vidéo :{" "}
            {tplGrid ? money(videoBonusSummary(tplGrid).topAmount) : "—"}.
          </p>
        )}
        {!perVideo && impacted > 0 && (
          <p className="jv-reglages-note">
            <b>
              {impacted} créateur{impacted > 1 ? "s" : ""}
            </b>{" "}
            {impacted > 1 ? "verront" : "verra"} cette échelle. Sommet du modèle :{" "}
            {ladderSummary(template?.tiers ?? [], money).topLabel ?? "—"}.
          </p>
        )}
        <DialogFooter className={FEN_PIED}>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
            className={BTN}
          >
            Annuler
          </Button>
          <Button
            className={BTN}
            disabled={busy || selected.size === 0}
            onClick={async () => {
              setBusy(true);
              try {
                await onApply([...selected] as Id<"pricings">[]);
                onClose();
              } catch (e) {
                toast.error(convexErrorMessage(e, "Une erreur est survenue."));
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            Appliquer à {selected.size} barème{selected.size > 1 ? "s" : ""}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Éditeur de barème : termes, simulation vivante, échelle de paliers. */
function PricingEditorDialog({
  open,
  onOpenChange,
  editing,
  form,
  setForm,
  tiers,
  setTiers,
  templateId,
  setTemplateId,
  videoBonus,
  setVideoBonus,
  videoBonusTemplateId,
  setVideoBonusTemplateId,
  templates,
  pricings,
  editingId,
  payCurrency,
  busy,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  editing: Pricing | null;
  form: typeof EMPTY;
  setForm: React.Dispatch<React.SetStateAction<typeof EMPTY>>;
  tiers: TierForm[];
  setTiers: React.Dispatch<React.SetStateAction<TierForm[]>>;
  templateId: Id<"bonusTemplates"> | null;
  setTemplateId: (v: Id<"bonusTemplates"> | null) => void;
  videoBonus: VideoBonusForm;
  setVideoBonus: (f: VideoBonusForm) => void;
  videoBonusTemplateId: Id<"bonusTemplates"> | null;
  setVideoBonusTemplateId: (v: Id<"bonusTemplates"> | null) => void;
  templates: Template[];
  pricings: Pricing[];
  editingId: Id<"pricings"> | null;
  /** Devise du PROJET — celle d'un barème dont le formulaire n'en a pas. */
  payCurrency: string | null | undefined;
  busy: boolean;
  onSubmit: (e: React.FormEvent) => void;
}) {
  const loc = useIntlLocale();
  const createTpl = useProjectMutation(api.pricing.createBonusTemplate);
  const [viewsIdx, setViewsIdx] = useState(4);
  // DEVISE DU BARÈME ÉDITÉ — celle du formulaire, pas celle du projet : tous
  // les libellés, l'aperçu et les paliers se lisent dedans.
  const currency = form.currency || payCurrency;
  const moneyBareme = (n: number) => formatMoney(n, currency, loc);
  const devisesProposees = [
    ...new Set<string>([
      ...PAY_CURRENCY_CHOICES,
      ...(form.currency ? [form.currency] : []),
    ]),
  ];
  const deviseFigee = editing !== null && editing.currencyLocked;
  // Premier barème d'un projet neuf : sa devise devient celle du PROJET (cf
  // convex/creatorPayCurrency.admitPricingCurrency). Annoncé, jamais silencieux.
  const adoptables = useProjectQuery(
    api.pricing.listAdoptablePayCurrencies,
    !open ? "skip" : editing ? { exceptPricingId: editing._id } : {},
  );
  const deviseAdoptee =
    !deviseFigee && form.currency !== "" && (adoptables ?? []).includes(form.currency);
  // Les deux types de modèle ne se piquent pas au même endroit du barème.
  const cumulativeTemplates = templates.filter((t) => templateKind(t) === "cumulative");
  const perVideoTemplates = templates.filter((t) => templateKind(t) === "per_video");
  const vbTemplate = templates.find((t) => t._id === videoBonusTemplateId) ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(FEN, "max-h-[90vh] overflow-y-auto sm:max-w-xl")}>
        <DialogHeader>
          <DialogTitle className={FEN_TITRE}>
            {editing ? "Modifier le barème" : "Nouveau barème"}
          </DialogTitle>
          <DialogDescription className={FEN_DESC}>
            Le fixe et le CPM sont figés à l&apos;attribution : les modifier
            n&apos;affecte que les FUTURES attributions. Les paliers et le bonus
            par vidéo, eux, sont lus en direct.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="jv-reglages-form">
          {/* L'avertissement de dérive, là où la dérive se CRÉE — plutôt que
              constaté après coup dans un bandeau de la liste. */}
          {editing && editing.assignmentCount > 0 && (
            <div className="jv-reglages-note">
              <AlertTriangleIcon aria-hidden />
              <p>
                <b>
                  {editing.assignmentCount} vidéo
                  {editing.assignmentCount > 1 ? "s sont attribuées" : " est attribuée"}{" "}
                  sur ce barème.
                </b>{" "}
                Modifier le fixe ou le CPM ici ne changera rien à leur paie — elle
                est figée au jour de l&apos;attribution. Pour payer un nouveau
                tarif, duplique le barème et attribue le nouveau.
              </p>
            </div>
          )}

          <div className="flex flex-col gap-2.5">
          <div className="grid grid-cols-[minmax(0,1fr)_9rem] gap-3.5">
            <div className="jv-reglages-field">
              <Label htmlFor="name">Nom</Label>
              <Input
                id="name"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                className={CHAMP}
                required
              />
            </div>
            <div className="jv-reglages-field">
              <Label htmlFor="pricing-currency">Devise</Label>
              <Select
                value={form.currency}
                onValueChange={(v) =>
                  v && setForm((f) => ({ ...f, currency: String(v) }))
                }
                disabled={deviseFigee}
                items={devisesProposees.map((c) => ({
                  value: c,
                  label: `${c.toUpperCase()} (${currencySymbol(c, loc)})`,
                }))}
              >
                <SelectTrigger
                  id="pricing-currency"
                  className={cn(SELECT, "w-full min-w-0")}
                  aria-label="Devise du barème"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="start">
                  {devisesProposees.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c.toUpperCase()} ({currencySymbol(c, loc)})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {/* La devise se choisit UNE fois : dès qu'une vidéo, une créatrice
              ou un défi s'appuie sur le barème, la changer réinterpréterait
              ses montants. Le serveur le refuse ; l'écran le dit avant. */}
          {deviseFigee ? (
            <p className="jv-reglages-hint">
              Devise figée : ce barème est déjà utilisé. Pour payer dans une
              autre devise, duplique-le et choisis la nouvelle.
            </p>
          ) : deviseAdoptee ? (
            <p className="jv-reglages-hint">
              Premier barème du projet : le {form.currency.toUpperCase()}{" "}
              deviendra la devise de paie du projet. Rien n&apos;y est encore
              tarifé ni payé, aucun montant ne change.
            </p>
          ) : form.currency && form.currency !== (payCurrency ?? "") ? (
            <p className="jv-reglages-hint">
              Un créateur n&apos;est payé que dans une devise : ce barème ne
              pourra être attribué qu&apos;à des créateurs payés en{" "}
              {form.currency.toUpperCase()}{" "}
              (ou qui n&apos;ont encore rien de tarifé).
            </p>
          ) : null}
          </div>

          <div className="jv-reglages-g3">
            <div className="jv-reglages-field">
              <Label htmlFor="montantFixe">
                Montant fixe ({currencySymbol(currency, loc)})
              </Label>
              <Input
                id="montantFixe"
                type="number"
                step="0.01"
                min={0}
                value={form.montantFixe}
                onChange={(e) =>
                  setForm((f) => ({ ...f, montantFixe: e.target.value }))
                }
                className={cn(CHAMP, "tabular-nums")}
                required
              />
            </div>
            <div className="jv-reglages-field">
              <Label htmlFor="nbVideosCible">Nb vidéos cible</Label>
              <Input
                id="nbVideosCible"
                type="number"
                min={1}
                value={form.nbVideosCible}
                onChange={(e) =>
                  setForm((f) => ({ ...f, nbVideosCible: e.target.value }))
                }
                className={cn(CHAMP, "tabular-nums")}
                required
              />
            </div>
            <div className="jv-reglages-field">
              <Label htmlFor="tauxCPM">
                CPM ({currencySymbol(currency, loc)}/1000 vues)
              </Label>
              <Input
                id="tauxCPM"
                type="number"
                step="0.01"
                min={0}
                value={form.tauxCPM}
                onChange={(e) =>
                  setForm((f) => ({ ...f, tauxCPM: e.target.value }))
                }
                className={cn(CHAMP, "tabular-nums")}
                required
              />
            </div>
          </div>

          {/* CONDITION DE VUES SUR LE FIXE — sous les trois montants, parce
              qu'elle les conditionne. Masquée quand le barème n'a pas de fixe :
              un seuil qui ne conditionne rien n'a pas à se saisir (le serveur le
              refuse d'ailleurs). */}
          {Number(form.montantFixe) > 0 && (
            <div className="jv-reglages-field">
              <Label htmlFor="seuilVuesFixe">
                Seuil de vues qui conditionne le fixe (optionnel)
              </Label>
              <Input
                id="seuilVuesFixe"
                type="number"
                min={0}
                step={1000}
                placeholder="Aucune condition"
                value={form.seuilVuesFixe}
                onChange={(e) =>
                  setForm((f) => ({ ...f, seuilVuesFixe: e.target.value }))
                }
                className={cn(CHAMP, "tabular-nums")}
              />
              <p className="jv-reglages-hint">
                Les vidéos du mois doivent cumuler au moins ce nombre de vues
                payées pour que le fixe soit dû.{" "}
                <strong>En dessous, le fixe du mois vaut 0</strong> — le seuil ne
                s&apos;abaisse pas si moins de vidéos sont livrées. Le CPM et les
                paliers de bonus, eux, ne sont pas concernés.
              </p>
            </div>
          )}

          {/* MINIMUM DE VUES PAR VIDÉO — l'autre condition du fixe, jugée vidéo
              par vidéo. Masqué sans fixe, comme le seuil du mois (le serveur
              refuse un minimum qui ne conditionnerait rien). */}
          {Number(form.montantFixe) > 0 && (
            <MinVuesParVideoField form={form} setForm={setForm} money={moneyBareme} />
          )}

          <PayoutPreview
            form={form}
            tiers={tiers}
            videoBonus={videoBonusArg(videoBonus)}
            money={moneyBareme}
            viewsIdx={viewsIdx}
            setViewsIdx={setViewsIdx}
          />

          <div className="jv-reglages-sec">
            <div className="jv-reglages-sech">
              <Label className="jv-reglages-secti text-[15.5px] font-semibold">
                Paliers de bonus (cumul de vues à vie)
              </Label>
              <div className="flex gap-2">
                <ReuseLadderMenu
                  templates={cumulativeTemplates}
                  pricings={pricings}
                  editingId={editingId}
                  onPickTemplate={(t) => {
                    setTiers(tiersToForm(t.tiers));
                    setTemplateId(t._id);
                    toast.success(`Échelle «\u00a0${t.name}\u00a0» recopiée`);
                  }}
                  onPickPricing={(pr) => {
                    setTiers(tiersToForm(tiersOf(pr)));
                    // La provenance suit l'échelle : reprendre celle d'un barème
                    // issu d'un modèle, c'est en descendre aussi.
                    setTemplateId(pr.bonusTemplateId ?? null);
                    toast.success(`Échelle de «\u00a0${pr.name}\u00a0» recopiée`);
                  }}
                />
                <button
                  type="button"
                  className="sp jv-reglages-i"
                  onClick={() => setTiers((ts) => [...ts, emptyTier()])}
                >
                  + Palier
                </button>
              </div>
            </div>

            {tiers.length === 0 ? (
              <p className="jv-reglages-hint">
                Aucun palier. Reprends l&apos;échelle d&apos;un modèle ou
                d&apos;un autre barème, ou ajoute des paliers cash (
                {currencySymbol(currency, loc)}) ou nature (iPhone…).
              </p>
            ) : (
              <>
                <TierEditor
                  tiers={tiers}
                  setTiers={setTiers}
                  payCurrency={currency}
                />
                <ScaleProvenance
                  template={templates.find((t) => t._id === templateId) ?? null}
                  tiers={tiers}
                  onDetach={() => setTemplateId(null)}
                />
                <button
                  type="button"
                  className="jv-reglages-lnk self-start"
                  onClick={async () => {
                    const name = form.name.trim() || "Nouvelle échelle";
                    try {
                      const res = await createTpl({
                        name: `Échelle — ${name}`,
                        tiers: formToTiers(tiers),
                      });
                      setTemplateId(res.templateId);
                      toast.success("Échelle enregistrée comme modèle");
                    } catch (e) {
                      toast.error(
                        convexErrorMessage(e, "Une erreur est survenue."),
                      );
                    }
                  }}
                >
                  Enregistrer cette échelle comme modèle
                </button>
              </>
            )}
          </div>

          {/* BONUS PAR VIDÉO — à part de l'échelle cumulative : chaque vidéo est
              jugée seule, sur ses propres vues. Lu en direct, comme les paliers :
              le poser sur un barème déjà utilisé vaut pour ses vidéos non payées. */}
          <div className="jv-reglages-sec" data-testid="pricing-video-bonus">
            <div className="jv-reglages-sech">
              <Label className="jv-reglages-secti text-[15.5px] font-semibold">
                Bonus par vidéo (vues d&apos;une vidéo)
              </Label>
              <div className="flex gap-2">
                {perVideoTemplates.length > 0 && (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button type="button" className="sp jv-reglages-i">
                          Reprendre un modèle
                        </button>
                      }
                    />
                    <DropdownMenuContent align="end" className="max-h-80 w-72 overflow-y-auto">
                      <DropdownMenuGroup>
                        <DropdownMenuLabel>Modèles par vidéo</DropdownMenuLabel>
                        {perVideoTemplates.map((t) => (
                          <DropdownMenuItem
                            key={t._id}
                            onClick={() => {
                              setVideoBonus(videoBonusToForm(templateVideoBonus(t)));
                              setVideoBonusTemplateId(t._id);
                              toast.success(`Grille «\u00a0${t.name}\u00a0» recopiée`);
                            }}
                          >
                            <LadderOption name={t.name} count={t.tiers.length} />
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {videoBonus.tiers.length === 0 ? (
                  <button
                    type="button"
                    className="sp jv-reglages-i"
                    onClick={() => setVideoBonus(emptyVideoBonusForm())}
                  >
                    + Bonus par vidéo
                  </button>
                ) : (
                  <button
                    type="button"
                    className="sp jv-reglages-i neg"
                    onClick={() => {
                      setVideoBonus(videoBonusToForm(null));
                      setVideoBonusTemplateId(null);
                    }}
                  >
                    Retirer
                  </button>
                )}
              </div>
            </div>
            {videoBonus.tiers.length === 0 ? (
              <p className="jv-reglages-hint">
                Aucun bonus par vidéo. Ex. 50 000 vues → 10 {currencySymbol(currency, loc)},
                100 000 → 20 {currencySymbol(currency, loc)}.
              </p>
            ) : (
              <>
                {editing && editing.openAssignmentCount > 0 && (
                  <p className="jv-reglages-note">
                    Lu en direct : s&apos;applique aux{" "}
                    <b>
                      {editing.openAssignmentCount} vidéo
                      {editing.openAssignmentCount > 1 ? "s" : ""} non payée
                      {editing.openAssignmentCount > 1 ? "s" : ""}
                    </b>{" "}
                    de ce barème dès l&apos;enregistrement. Les cycles déjà payés
                    ne bougent pas.
                  </p>
                )}
                <VideoBonusEditor
                  form={videoBonus}
                  setForm={setVideoBonus}
                  payCurrency={currency}
                  money={moneyBareme}
                />
                {vbTemplate && (
                  <p className="jv-reglages-hint flex flex-wrap items-center gap-x-3">
                    <span>
                      Grille issue du modèle <b>{vbTemplate.name}</b>
                      {sameVideoBonus(formToVideoBonus(videoBonus), templateVideoBonus(vbTemplate))
                        ? " · identique"
                        : " · modifiée depuis"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setVideoBonusTemplateId(null)}
                      className="jv-reglages-lnk"
                    >
                      Détacher
                    </button>
                  </p>
                )}
              </>
            )}
          </div>

          <DialogFooter className={FEN_PIED}>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={busy}
              className={BTN}
            >
              Annuler
            </Button>
            <Button type="submit" disabled={busy} className={BTN}>
              {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
              {editing ? "Enregistrer" : "Créer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * PROVENANCE de l'échelle en cours de saisie. Dire d'où elle vient — et si elle
 * s'en est écartée — évite le piège du modèle : croire qu'un barème « suit » un
 * modèle alors que l'application ne fait que RECOPIER. Se détacher est explicite,
 * pour qu'une échelle repartie de zéro cesse de se comparer à un modèle dont
 * elle ne descend plus.
 */
function ScaleProvenance({
  template,
  tiers,
  onDetach,
}: {
  template: Template | null;
  tiers: TierForm[];
  onDetach: () => void;
}) {
  if (!template) return null;
  const cmp = compareLadders(formToTiers(tiers), template.tiers);
  return (
    <p className="jv-reglages-hint flex flex-wrap items-center gap-x-3">
      <span>
        Échelle issue du modèle <b>{template.name}</b>
        {cmp.identical
          ? " · identique"
          : ` · ${cmp.differing} palier${cmp.differing > 1 ? "s" : ""} divergent`}
      </span>
      <button type="button" onClick={onDetach} className="jv-reglages-lnk">
        Détacher
      </button>
    </p>
  );
}

/**
 * REPRENDRE UNE ÉCHELLE — modèles d'abord, barèmes existants ensuite.
 *
 * La première version n'offrait que les modèles, et seulement s'il en existait
 * déjà un. Sur un projet qui n'en a aucun, le bouton n'apparaissait donc pas du
 * tout : le seul chemin vers un premier modèle était de retaper les six paliers
 * à la main. C'est l'exact contraire de ce qu'un modèle sert à éviter.
 *
 * Les échelles EXISTENT déjà, sur les barèmes. On les propose donc telles
 * quelles : c'est le stock réel du projet, disponible dès le premier jour.
 */
function ReuseLadderMenu({
  templates,
  pricings,
  editingId,
  onPickTemplate,
  onPickPricing,
}: {
  templates: Template[];
  pricings: Pricing[];
  editingId: Id<"pricings"> | null;
  onPickTemplate: (t: Template) => void;
  onPickPricing: (p: Pricing) => void;
}) {
  // Un barème sans palier n'a rien à prêter, et on ne se reprend pas soi-même.
  const sources = pricings.filter(
    (p) => p._id !== editingId && tiersOf(p).length > 0,
  );
  if (templates.length === 0 && sources.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button type="button" className="sp jv-reglages-i">
            Reprendre une échelle
          </button>
        }
      />
      <DropdownMenuContent align="end" className="max-h-80 w-72 overflow-y-auto">
        {/* Un intitulé de section est une PART DE GROUPE chez base-ui : hors
            d'un <DropdownMenuGroup>, il lève « MenuGroupRootContext is missing »
            à l'ouverture du menu. Ni tsc ni eslint ne le voient — seule
            l'ouverture réelle du menu le montre. */}
        {templates.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>Modèles</DropdownMenuLabel>
            {templates.map((t) => (
              <DropdownMenuItem key={t._id} onClick={() => onPickTemplate(t)}>
                <LadderOption name={t.name} count={t.tiers.length} />
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        )}
        {sources.length > 0 && (
          <>
            {templates.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuGroup>
              <DropdownMenuLabel>Barèmes existants</DropdownMenuLabel>
              {sources.map((p) => (
                <DropdownMenuItem key={p._id} onClick={() => onPickPricing(p)}>
                  <LadderOption name={p.name} count={tiersOf(p).length} />
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LadderOption({ name, count }: { name: string; count: number }) {
  return (
    <span className="flex w-full items-baseline justify-between gap-2">
      <span className="truncate">{name}</span>
      <small className="shrink-0 text-[12px] text-[var(--jv-tx3)]">
        {count} palier{count > 1 ? "s" : ""}
      </small>
    </span>
  );
}

/**
 * MINIMUM DE VUES PAR VIDÉO — interrupteur + nombre (200 par défaut).
 *
 * La ligne d'aperçu passe par `estimateMissionEarnings`, le moteur du portail :
 * « 199 vues → 0 € · 200 vues → 8 € » est ce que la créatrice lira chez elle.
 */
function MinVuesParVideoField({
  form,
  setForm,
  money,
}: {
  form: typeof EMPTY;
  setForm: React.Dispatch<React.SetStateAction<typeof EMPTY>>;
  money: (n: number) => string;
}) {
  const loc = useIntlLocale();
  const min = Math.round(Number(form.minVuesParVideo));
  const valide = form.minVuesActif && Number.isFinite(min) && min > 0;
  const nbVideos = Math.max(1, Number(form.nbVideosCible) || 0);
  const snapshot = {
    pricingId: "preview",
    montantFixe: Number(form.montantFixe) || 0,
    nbVideosCible: nbVideos,
    tauxCPM: Number(form.tauxCPM) || 0,
    minVuesParVideo: valide ? min : 0,
  };
  const fixe = missionFixedPrice(snapshot);
  const fmt = (n: number) => new Intl.NumberFormat(loc).format(n);
  return (
    <div className="jv-reglages-sub flex flex-col gap-3 py-3">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="minVuesActif" className="text-[15px] font-medium">
          Minimum de vues par vidéo
        </Label>
        <Switch
          id="minVuesActif"
          aria-label="Minimum de vues par vidéo"
          checked={form.minVuesActif}
          onCheckedChange={(c) => setForm((f) => ({ ...f, minVuesActif: c }))}
        />
      </div>
      {form.minVuesActif && (
        <>
          <div className="flex flex-wrap items-center gap-2.5">
            <Input
              id="minVuesParVideo"
              aria-label="Nombre minimum de vues par vidéo"
              type="number"
              min={1}
              step={1}
              className={cn(CHAMP, "w-32 tabular-nums")}
              value={form.minVuesParVideo}
              onChange={(e) =>
                setForm((f) => ({ ...f, minVuesParVideo: e.target.value }))
              }
            />
            <span className="text-[14.5px] text-[var(--jv-tx2)]">
              vues minimum pour qu&apos;une vidéo touche son fixe
            </span>
          </div>
          {valide && (
            <p className="text-[14.5px] font-medium tabular-nums">
              {fmt(min - 1)} vues → {money(estimateMissionEarnings(snapshot, min - 1).fixed)}{" "}
              de fixe · {fmt(min)} vues → {money(estimateMissionEarnings(snapshot, min).fixed)}
            </p>
          )}
          <p className="jv-reglages-hint">
            Sous ce nombre, la vidéo ne touche pas son fixe ({money(fixe)}) et ne
            prend pas de place dans les {nbVideos} vidéos du forfait. Le CPM, lui,
            reste payé. Vues comptées : plateformes additionnées, sur les 30
            premiers jours de la vidéo. Une vidéo pas encore mesurée est payée en
            attendant.
          </p>
        </>
      )}
    </div>
  );
}

/** Paliers de vues de la simulation — de la vidéo modeste au très gros succès. */
const VIEW_STEPS = [
  10_000, 50_000, 100_000, 500_000, 1_000_000, 5_000_000, 10_000_000,
];

/**
 * SIMULATION VIVANTE. Le formulaire faisait saisir 580, 60 et 0 sans jamais
 * montrer ce que ça paie. Le moteur est celui du portail créatrice
 * (`estimateMissionEarnings`) : ce que l'admin lit ici est ce qu'elle lira
 * là-bas. Les paliers y sont ajoutés à part, parce qu'ils se jouent sur le
 * CUMUL À VIE et non par mission.
 */
function PayoutPreview({
  form,
  tiers,
  videoBonus,
  money,
  viewsIdx,
  setViewsIdx,
}: {
  form: typeof EMPTY;
  tiers: TierForm[];
  /** Grille par vidéo en cours de saisie — chaque vidéo de la simulation la juge. */
  videoBonus: VideoBonusGrid | null;
  money: (n: number) => string;
  viewsIdx: number;
  setViewsIdx: (i: number) => void;
}) {
  const loc = useIntlLocale();
  const views = VIEW_STEPS[viewsIdx] ?? VIEW_STEPS[0];
  const nbVideos = Math.max(1, Number(form.nbVideosCible) || 0);
  const snapshot = {
    pricingId: "preview",
    montantFixe: Number(form.montantFixe) || 0,
    nbVideosCible: nbVideos,
    tauxCPM: Number(form.tauxCPM) || 0,
    // Le minimum par vidéo entre dans la simulation comme dans la paie.
    minVuesParVideo: form.minVuesActif ? Number(form.minVuesParVideo) || 0 : 0,
  };
  const perVideo = estimateMissionEarnings(snapshot, views);
  // Bonus PAR VIDÉO : hors plafond, s'ajoute à chaque vidéo de la simulation.
  const vbPerVideo = videoBonusAmount(videoBonus, views);
  const cycle = (perVideo.total + vbPerVideo) * nbVideos;
  const cumul = views * nbVideos;
  const bonus = evaluateBonusTiers(
    cumul,
    formToTiers(tiers).filter((t) => Number.isFinite(t.seuilVues)),
  );

  return (
    <div className="jv-reglages-sim">
      <p className="jv-reglages-cap">Ce que touche un créateur</p>
      <p className="big tabular-nums">{money(cycle + bonus.cashCrossedTotal)}</p>
      <p className="jv-reglages-hint">
        {nbVideos} vidéo{nbVideos > 1 ? "s" : ""} à {formatSeuil(views, loc)} vues ={" "}
        {money(perVideo.fixed * nbVideos)} de fixe + {money(perVideo.cpm * nbVideos)}{" "}
        de CPM
        {vbPerVideo > 0 && (
          <> + {money(vbPerVideo * nbVideos)} de bonus par vidéo</>
        )}
        {bonus.crossed.length > 0 && (
          <>
            {" "}
            + {money(bonus.cashCrossedTotal)} de paliers ({bonus.crossed.length}{" "}
            franchi{bonus.crossed.length > 1 ? "s" : ""} à {formatSeuil(cumul, loc)}{" "}
            vues cumulées
            {bonus.natureCrossed.length > 0 &&
              `, dont ${bonus.natureCrossed.map((t) => t.libelle).join(", ")}`}
            )
          </>
        )}
      </p>
      <input
        type="range"
        min={0}
        max={VIEW_STEPS.length - 1}
        step={1}
        value={viewsIdx}
        onChange={(e) => setViewsIdx(Number(e.target.value))}
        aria-label="Vues par vidéo pour la simulation"
      />
      <div className="jv-reglages-ticks">
        {VIEW_STEPS.map((v) => (
          <span key={v}>{formatSeuil(v, loc)}</span>
        ))}
      </div>
    </div>
  );
}

/** Liste de paliers en COLONNE : les seuils s'alignent, donc ils se comparent. */
function TierEditor({
  tiers,
  setTiers,
  payCurrency,
}: {
  tiers: TierForm[];
  setTiers: React.Dispatch<React.SetStateAction<TierForm[]>>;
  payCurrency: string | null | undefined;
}) {
  const loc = useIntlLocale();
  function updateTier(i: number, patch: Partial<TierForm>) {
    setTiers((ts) => ts.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {tiers.map((t, i) => (
        <div key={i} className="jv-reglages-tier">
          <div className="min-w-[7rem] flex-1">
            <Label className="text-[12px]">Seuil de vues</Label>
            <Input
              type="number"
              min={0}
              value={t.seuilVues}
              onChange={(e) => updateTier(i, { seuilVues: e.target.value })}
              className={cn(CHAMP, "tabular-nums")}
              required
            />
          </div>
          <div>
            <Label className="text-[12px]">Type</Label>
            <Select
              value={t.rewardType}
              onValueChange={(v) =>
                v && updateTier(i, { rewardType: v as "cash" | "nature" })
              }
              items={[
                { value: "cash", label: `Cash ${currencySymbol(payCurrency, loc)}` },
                { value: "nature", label: "Nature" },
              ]}
            >
              <SelectTrigger aria-label="Type de récompense" className={cn(SELECT, "w-32")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="cash">
                  Cash {currencySymbol(payCurrency, loc)}
                </SelectItem>
                <SelectItem value="nature">Nature</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-[8rem] flex-1">
            {t.rewardType === "cash" ? (
              <>
                <Label className="text-[12px]">
                  Montant ({currencySymbol(payCurrency, loc)})
                </Label>
                <Input
                  type="number"
                  step="0.01"
                  min={0}
                  value={t.montant}
                  onChange={(e) => updateTier(i, { montant: e.target.value })}
                  className={cn(CHAMP, "tabular-nums")}
                  required
                />
              </>
            ) : (
              <>
                <Label className="text-[12px]">Libellé</Label>
                <Input
                  placeholder="iPhone 15"
                  value={t.libelle}
                  onChange={(e) => updateTier(i, { libelle: e.target.value })}
                  className={CHAMP}
                  required
                />
              </>
            )}
          </div>
          {/* Coût réel — NATURE seulement. Facultatif : sans lui la récompense
              reste visible mais non chiffrée (tiret), elle n'entre alors dans
              aucun total. Ce n'est PAS le prix public et ce n'est jamais montré
              à la créatrice. */}
          {t.rewardType === "nature" && (
            <div className="min-w-[8rem] flex-1">
              <Label className="text-[12px]">
                Coût réel ({currencySymbol(payCurrency, loc)})
              </Label>
              <Input
                type="number"
                step="0.01"
                min={0}
                placeholder="ce qu'il nous coûte"
                value={t.coutReel}
                onChange={(e) => updateTier(i, { coutReel: e.target.value })}
                className={cn(CHAMP, "tabular-nums")}
              />
            </div>
          )}
          <button
            type="button"
            className="sp jv-reglages-i neg h-10"
            onClick={() => setTiers((ts) => ts.filter((_, j) => j !== i))}
          >
            Retirer
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * Garde d'écran : pricing.manage. Le menu ne propose plus cette page à qui n'a pas le
 * bloc, mais son URL répond toujours — sans cette enveloppe, y arriver par un
 * favori déclenche les queries de la page, qui lèvent, et on lit une erreur
 * technique au lieu d'une phrase.
 *
 * ⚠️ Ce n'est PAS la barrière : le serveur refuse déjà chaque appel.
 */
export default function PricingsPage() {
  return (
    <PermissionGate bloc="pricing.manage">
      <PricingsPageContenu />
    </PermissionGate>
  );
}
