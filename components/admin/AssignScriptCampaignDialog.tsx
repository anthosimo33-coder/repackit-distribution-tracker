"use client";

import { Fragment, useMemo, useState } from "react";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { formatDate } from "@/lib/format";
import { shiftPostDatesByDays } from "@/lib/scriptCombos";
import {
  POST_WINDOW_PRESETS,
  formatPostWindow,
  type PostWindow,
} from "@/convex/postWindow";
import {
  PER_CREATOR,
  displayedPricingChoice,
  pricingForCreator,
} from "@/lib/assign-pricing";
import { Loader2Icon, VideoIcon } from "lucide-react";
import { AssignmentPlanningCalendar } from "@/components/admin/AssignmentPlanningCalendar";
import { useLabel } from "@/lib/use-label";
import {
  ChosenComboPicker,
  EMPTY_CHOSEN,
  type ChosenBricks,
  type ReplaySource,
} from "@/components/admin/ChosenComboPicker";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";
import { PLATEFORMES_PAR_DEFAUT, type Plateforme } from "@/convex/platforms";
import { PlatformLabel, PlatformLogo } from "@/components/PlatformLogo";

/**
 * Chantier C — assigne une campagne de scripts à UN créateur, sur 1 à 3 CIBLES
 * (1 compte par plateforme, parmi ses comptes DISPONIBLES). Anti-coordination
 * native serveur (combos distincts jamais déjà reçus). Le barème de paie vient
 * EXCLUSIVEMENT du pricing OBLIGATOIRE (fixe/CPM/paliers), figé en
 * pricingSnapshot ; les anciens champs tarif de base / bonus aux vues sont retirés.
 */

const NONE = "__none__";

/** Le dernier thème de conversation choisi pour une campagne, dans CE navigateur. */
function themeMemorise(cle: string): string {
  try {
    return window.localStorage.getItem(cle) ?? NONE;
  } catch {
    return NONE;
  }
}

function memoriserTheme(cle: string, theme: string) {
  try {
    if (theme === NONE) window.localStorage.removeItem(cle);
    else window.localStorage.setItem(cle, theme);
  } catch {
    // Stockage indisponible (navigation privée) : le choix vaut pour cette fois.
  }
}
// Ordre d'affichage propre à cette modale (YouTube avant Instagram, historique).
// i18n-exempt: valeurs d'enum plateforme envoyées au serveur, pas du texte
const PLATFORMS = ["TikTok", "YouTube", "Instagram", "Facebook", "Snapchat"] as const satisfies readonly Plateforme[];
type Platform = (typeof PLATFORMS)[number];

/** Aucune cible choisie, sur chaque plateforme. */
function emptyPicks(): Record<Platform, string> {
  return Object.fromEntries(PLATFORMS.map((p) => [p, NONE])) as Record<
    Platform,
    string
  >;
}

function defaultDue(): string {
  const d = new Date(Date.now() + 7 * 86_400_000);
  return d.toLocaleDateString("en-CA"); // YYYY-MM-DD, heure locale
}

const DEFAULT_VIDEOS = 5;

/** Redimensionne le tableau de dates de post quand le nombre de vidéos change :
 *  conserve les placements existants (slots < n), ajoute des null pour les
 *  nouveaux, tronque au-delà. */
function resizeSlots(prev: (number | null)[], n: number): (number | null)[] {
  const next = prev.slice(0, n);
  while (next.length < n) next.push(null);
  return next;
}

/**
 * Avertissement de phase d'un compte de clippeur, ou `null`.
 *
 * INFORMATIF : le compte reste sélectionnable. Un compte en chauffe est
 * `available` (statut actif) mais son quota du jour est 0 — sans cette mention,
 * l'assignation passe et c'est la publication qui refusera, sans que rien ne
 * l'ait annoncé. `null` pour un partenaire : le modèle de phase ne le concerne pas.
 */
function phaseHint(
  c:
    | {
        phase: string | null;
        postsPerDay: number | null;
        sortieDeChauffeAt: number | null;
      }
    | undefined,
): { until: number | null } | null {
  if (!c || c.phase === null || c.postsPerDay === null || c.postsPerDay > 0) {
    return null;
  }
  // La phrase est rendue par l'écran, dans la langue du lecteur.
  return { until: c.sortieDeChauffeAt };
}

export function AssignScriptCampaignDialog({
  campaignId,
  campaignName,
  open,
  onOpenChange,
  replaySource,
  strike,
}: {
  campaignId: Id<"scriptCampaigns">;
  campaignName: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /**
   * Pré-remplissage « Rejouer ce script » : ouvre en mode « Combinaison choisie »
   * avec les 3 briques de la source + le panneau de perf source. Absent = modale
   * normale (auto par défaut, « choisie » from scratch possible).
   */
  replaySource?: ReplaySource;
  /**
   * Pré-remplissage « Programmer la frappe » (dashboard, porte ouverte) :
   * créatrice sélectionnée, créneau et date de post posés d'avance. Le reste de
   * la modale (choix du compte, combo auto) garde son comportement normal —
   * on pré-remplit une intention, on ne la verrouille pas.
   */
  strike?: {
    creatorId: Id<"creators">;
    plage: PostWindow;
    postDate: number;
  };
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.common.AssignScriptCampaignDialog");
  const tLabel = useLabel();
  const creators = useProjectQuery(
    api.assignments.listAssignableCreators,
    open ? {} : "skip",
  );
  const [creatorId, setCreatorId] = useState<string>(NONE);
  const available = useProjectQuery(
    api.comptes.listCreatorAvailableComptes,
    open && creatorId !== NONE
      ? { creatorId: creatorId as Id<"creators"> }
      : "skip",
  );
  const assign = useProjectMutation(api.scripts.assignScriptCampaign);
  // Lecture ÉTROITE (id + nom), gardée par `assignments.manage` : assigner exige
  // un barème, donc le droit d'assigner doit suffire à en choisir un. Les TERMES
  // du barème restent sous `pricing.manage`.
  const pricings = useProjectQuery(
    api.pricing.listPricingsForAssignment,
    open ? {} : "skip",
  );
  // Pièces jointes optionnelles — MÊMES bibliothèques que l'attachement manuel :
  // dossiers d'assets (page Assets) + inspirations vidéo (« vidéos à reproduire »).
  // Chargées dans les DEUX modes (elles s'attachent à toutes les assignations).
  const assetFolders = useProjectQuery(
    api.assets.listAssetFolders,
    open ? {} : "skip",
  );
  const videoInspirations = useProjectQuery(
    api.inspirations.listInspirations,
    open ? { types: ["video"] } : "skip",
  );
  // CONVERSATION WhatsApp : le THÈME choisi ici fait recevoir à chaque vidéo une
  // conv différente de ce thème (cf convex/scriptConversation). Rien à régler
  // sur la campagne ; le dernier choix pour CETTE campagne est retenu par
  // navigateur (simple confort).
  const themesConv = useProjectQuery(
    api.scenarios.themesPourAssignation,
    open ? {} : "skip",
  );
  const [themeConv, setThemeConv] = useState<string>(NONE);
  const cleThemeMemo = `jarvia:assign-conv-theme:${campaignId}`;
  // Un thème qui n'existe plus (scénarios archivés) retombe sur « Aucune ».
  const themeChoisi =
    themeConv !== NONE && (themesConv ?? []).some((t) => t.theme === themeConv)
      ? themeConv
      : NONE;

  // ── Mode COMBO : "auto" (tirage serveur anti-coordination) ou "chosen"
  // (combinaison IMPOSÉE — rejeu ou choix manuel). getCampaign (contenu des
  // briques, pour l'aperçu + la validation des slots) n'est chargé qu'en "chosen".
  const [comboMode, setComboMode] = useState<"auto" | "chosen">("auto");
  const [chosenBricks, setChosenBricks] = useState<ChosenBricks>(EMPTY_CHOSEN);
  // Rejeu À L'IDENTIQUE : envoie le texte figé de la source au lieu de la
  // reconstruction. Le picker ne l'expose que si une brique a été éditée depuis.
  const [replayVerbatim, setReplayVerbatim] = useState(false);
  const campaign = useProjectQuery(
    api.scripts.getCampaign,
    // Chargée dans les DEUX modes : « chosen » a besoin des briques, « auto » des
    // défauts de qualification (defaultContentType / defaultRemunerated).
    open ? { id: campaignId } : "skip",
  );

  const [picks, setPicks] = useState<Record<Platform, string>>(emptyPicks);
  const [videos, setVideos] = useState(String(DEFAULT_VIDEOS));
  // Dates de post planifiées, une par vidéo (null = pas encore placée sur un
  // jour). Longueur maintenue égale au nombre de vidéos via changeVideos.
  const [slotDates, setSlotDates] = useState<(number | null)[]>(() =>
    Array(DEFAULT_VIDEOS).fill(null),
  );
  // Plage horaire commune à toutes les vidéos du lot d'assignation. Une plage par
  // vidéo serait plus fin, mais le process raisonne par créneau (« ce batch part
  // le soir ») : un seul choix couvre le besoin réel sans multiplier les champs.
  const [plage, setPlage] = useState<PostWindow | null>(null);
  // QUALIFICATION — pré-remplie par les défauts de campagne, surchargeable ici.
  // `null` = non renseigné : on n'envoie alors RIEN et l'assignation reste
  // exactement comme avant ce champ.
  const [contentType, setContentType] = useState<"warmup" | "promo" | null>(null);
  const [remunerated, setRemunerated] = useState<boolean | null>(null);
  const [qualifTouched, setQualifTouched] = useState(false);
  const [due, setDue] = useState(defaultDue());
  // Choix EXPLICITE du barème. Tant qu'il n'a pas été touché, c'est le barème de
  // la créatrice qui s'applique (cf pricingChoice) — le manager n'a plus à se
  // rappeler quelle grille va avec qui, et ce qu'il voit reste modifiable.
  const [pricingId, setPricingId] = useState<string>(NONE);
  // Le projet paie-t-il dans plusieurs devises ? Alors chaque barème dit la
  // sienne : une créatrice n'est payée que dans une devise, et le serveur
  // refuse un barème d'une autre (cf convex/creatorPayCurrency).
  const plusieursDevises =
    new Set((pricings ?? []).map((p) => p.currency)).size > 1;
  const pricingLabel = (
    p: { name: string; currency: string | null } | undefined,
  ): string | undefined =>
    p === undefined
      ? undefined
      : plusieursDevises && p.currency
        ? `${p.name} · ${p.currency.toUpperCase()}`
        : p.name;
  const [pricingTouched, setPricingTouched] = useState(false);
  const [overlayText, setOverlayText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Sélections de pièces jointes (dossiers d'assets + inspirations vidéo).
  const [selectedFolderIds, setSelectedFolderIds] = useState<Set<string>>(
    new Set(),
  );
  const [selectedVideoIds, setSelectedVideoIds] = useState<Set<string>>(
    new Set(),
  );

  // ── Mode MASSE ────────────────────────────────────────────────────────────
  // "single" par DÉFAUT : le flux existant (choix explicite d'un compte par
  // plateforme) reste intact. En masse, les comptes étant propres à chaque
  // créateur, l'admin choisit des PLATEFORMES et chaque créateur est assigné
  // sur SON compte disponible — sinon il faudrait 3 sélecteurs × 30 créateurs.
  const [mode, setMode] = useState<"single" | "bulk">("single");
  const [bulkPlatforms, setBulkPlatforms] = useState<Set<Platform>>(
    new Set<Platform>(PLATEFORMES_PAR_DEFAUT),
  );
  const [selectedCreators, setSelectedCreators] = useState<Set<string>>(
    new Set(),
  );
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [bulkDone, setBulkDone] = useState(0);
  const [bulkTotal, setBulkTotal] = useState(0);

  const bulkCreators = useProjectQuery(
    api.assignments.listAssignableCreatorsWithAccounts,
    open && mode === "bulk" ? {} : "skip",
  );

  // Reset à l'ouverture.
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setCreatorId(NONE);
      setPicks(emptyPicks());
      setVideos(String(DEFAULT_VIDEOS));
      setSlotDates(Array(DEFAULT_VIDEOS).fill(null));
      setDue(defaultDue());
      setPricingId(NONE);
      setPricingTouched(false);
      setOverlayText("");
      setThemeConv(themeMemorise(cleThemeMemo));
      setSelectedFolderIds(new Set());
      setSelectedVideoIds(new Set());
      setMode("single");
      setBulkPlatforms(new Set<Platform>(PLATEFORMES_PAR_DEFAUT));
      setSelectedCreators(new Set());
      setConfirmOpen(false);
      // Combo : pré-rempli en « Combinaison choisie » si on rejoue une source,
      // sinon « auto » (comportement historique). Le pré-remplissage porte les
      // brickIds figés de la source (le picker signale supprimée/désactivée).
      if (strike) {
        setCreatorId(strike.creatorId as string);
        setPlage(strike.plage);
        setVideos("1");
        setSlotDates([strike.postDate]);
      }
      setComboMode(replaySource ? "chosen" : "auto");
      setChosenBricks(
        replaySource
          ? {
              hook: replaySource.bricks.hookBrickId,
              flux: replaySource.bricks.fluxBrickId,
              cta: replaySource.bricks.ctaBrickId,
            }
          : EMPTY_CHOSEN,
      );
      setReplayVerbatim(false);
    }
  }

  function changeCreator(v: string) {
    setCreatorId(v);
    setPicks(emptyPicks());
  }

  // Le nombre de vidéos pilote la taille du pool de planification : on
  // redimensionne slotDates en conservant les placements déjà faits.
  function changeVideos(v: string) {
    setVideos(v);
    const n = Number(v);
    if (Number.isInteger(n) && n >= 1 && n <= 50) {
      setSlotDates((prev) => resizeSlots(prev, n));
    }
  }

  const optionsByPlatform = (p: Platform) =>
    (available ?? []).filter((c) => c.plateforme === p && c.available);

  const targets = PLATFORMS.filter((p) => picks[p] !== NONE).map((p) => ({
    platform: p,
    accountId: picks[p] as Id<"comptes">,
  }));

  // Mode « Combinaison choisie » : validité = 3 briques choisies ET ACTIVES (bon
  // kind), d'après les briques VIVANTES (getCampaign). Le serveur revalide
  // (défensif : brique supprimée/désactivée entre l'affichage et l'envoi).
  const activeBrickKind = useMemo(() => {
    const m = new Map<string, "hook" | "flux" | "cta">();
    for (const b of campaign?.bricks ?? []) {
      if (
        b.active &&
        (b.kind === "hook" || b.kind === "flux" || b.kind === "cta")
      ) {
        m.set(b._id, b.kind);
      }
    }
    return m;
  }, [campaign]);
  const chosenComboValid =
    activeBrickKind.get(chosenBricks.hook) === "hook" &&
    activeBrickKind.get(chosenBricks.flux) === "flux" &&
    activeBrickKind.get(chosenBricks.cta) === "cta";
  // Payload envoyé à la mutation quand une combinaison est imposée (rejeu / choix).
  const imposedCombo =
    comboMode === "chosen" && chosenComboValid
      ? {
          hookBrickId: chosenBricks.hook as Id<"scriptBricks">,
          fluxBrickId: chosenBricks.flux as Id<"scriptBricks">,
          ctaBrickId: chosenBricks.cta as Id<"scriptBricks">,
        }
      : undefined;

  // Scripts que cette créatrice n'a JAMAIS faits sur les plateformes choisies.
  // Plus une limite (scripts réutilisables, 11/11/2026) : au-delà, le tirage
  // reprend ceux qu'elle a faits il y a le plus longtemps. On le dit AVANT.
  const combosInfo = useProjectQuery(
    api.scripts.availableCombosForAssignment,
    open && comboMode === "auto" && creatorId !== NONE && targets.length > 0
      ? {
          campaignId,
          creatorId: creatorId as Id<"creators">,
          platforms: targets.map((t) => t.platform),
        }
      : "skip",
  );

  async function handleSubmit() {
    if (creatorId === NONE) {
      toast.error(tr("choisisUnCreateur"));
      return;
    }
    if (targets.length === 0) {
      toast.error(tr("choisisAuMoinsUnCompte"));
      return;
    }
    const videosPerCreator = Number(videos);
    if (!Number.isInteger(videosPerCreator) || videosPerCreator < 1) {
      toast.error(tr("nombreDeVideosInvalide"));
      return;
    }
    const dueMs = new Date(`${due}T23:59:59`).getTime();
    if (!Number.isFinite(dueMs)) {
      toast.error(tr("echeanceInvalide"));
      return;
    }
    if (pricingForSingle === NONE) {
      toast.error(tr("leBaremeDePaieEst"));
      return;
    }
    if (comboMode === "chosen" && !imposedCombo) {
      toast.error(tr("choisisLes3BriquesDu"));
      return;
    }
    if (!slotsComplete) {
      toast.error(tr("placeChaqueVideoSurUn2"));
      return;
    }
    setSubmitting(true);
    try {
      const res = await assign({
        campaignId,
        creatorId: creatorId as Id<"creators">,
        targets,
        videosPerCreator,
        dueDate: dueMs,
        pricingId: pricingForSingle as Id<"pricings">,
        overlayText: overlayText.trim() || undefined,
        ...(themeChoisi !== NONE ? { conversationTheme: themeChoisi } : {}),
        assetFolderIds:
          // i18n-exempt: code TypeScript (`> 0 ? (… as Id<…>)`), pas du texte
          selectedFolderIds.size > 0
            ? ([...selectedFolderIds] as Id<"assetFolders">[])
            : undefined,
        modelVideos:
          selectedModelVideos.length > 0 ? selectedModelVideos : undefined,
        postDates: postDatesPayload,
        // Rejets éditoriaux de l'aperçu : mêmes exclusions que celles affichées,
        // pour que la création produise EXACTEMENT la liste relue.
        ...(rejetes.length > 0 ? { excludedComboKeys: rejetes } : {}),
        ...(postWindowsPayload ? { postWindows: postWindowsPayload } : {}),
        ...(effContentType ? { contentType: effContentType } : {}),
        ...(effRemunerated !== undefined ? { remunerated: effRemunerated } : {}),
        // Combinaison imposée (rejeu / choix manuel) + lignage vers la source.
        ...(imposedCombo
          ? {
              imposedCombo,
              replayedFrom: replaySource?.sourceAssignmentId ?? undefined,
              // Rejeu à l'identique : envoie le texte figé source (serveur ignore
              // imposedCombo et reproduit le combo de replayedFrom).
              ...(replayVerbatim ? { replayVerbatim: true } : {}),
            }
          : {}),
      });
      toast.success(
        tr("videoPostAssignee", { created: res.created, count: targets.length }),
      );
      if (res.shortages.length > 0) {
        toast.warning(
          `À court de combos : ${res.shortages
            .map((s) => `${s.name} (${s.assigned}/${s.requested})`)
            .join(", ")}.`,
        );
      }
      onOpenChange(false);
    } catch (err) {
      toast.error(showError(err, tr("uneErreurEstSurvenue")));
    } finally {
      setSubmitting(false);
    }
  }

  // ── Assignation EN MASSE ──────────────────────────────────────────────────
  // Une ligne par créateur assignable, avec ses cibles RÉSOLUES sur les
  // plateformes choisies. eligible=false → aucun compte disponible sur ces
  // plateformes : on le grise au lieu de le laisser échouer à l'assignation.
  const bulkRows = useMemo(() => {
    return (bulkCreators ?? []).map((c) => {
      const resolved: { platform: Platform; accountId: Id<"comptes"> }[] = [];
      for (const pf of PLATFORMS) {
        if (!bulkPlatforms.has(pf)) continue;
        // Plusieurs comptes sur une plateforme → le 1er (tri serveur par handle).
        // Le mode « 1 créateur » reste là quand il faut choisir précisément.
        const acc = c.accounts.find((a) => a.plateforme === pf);
        if (acc) resolved.push({ platform: pf, accountId: acc._id });
      }
      return { creator: c, targets: resolved, eligible: resolved.length > 0 };
    });
  }, [bulkCreators, bulkPlatforms]);

  const eligibleRows = bulkRows.filter((r) => r.eligible);
  const selectedRows = eligibleRows.filter((r) =>
    selectedCreators.has(r.creator._id),
  );
  const allEligibleSelected =
    eligibleRows.length > 0 && selectedRows.length === eligibleRows.length;
  const videosNum = Number(videos) || 0;
  const plannedAssignments = selectedRows.length * videosNum;
  const plannedPosts = selectedRows.reduce(
    (s, r) => s + videosNum * r.targets.length,
    0,
  );

  // ── LE BARÈME SUIT LA CRÉATRICE ───────────────────────────────────────────
  // `pricingId` n'est plus lu directement : tant que le sélecteur n'a pas été
  // touché, le barème affiché est celui de la fiche (résolu serveur : sa grille
  // perso, sinon le défaut du projet). C'est une VALEUR PAR DÉFAUT, pas un
  // verrou — le manager peut toujours en choisir un autre pour ce lot.
  const creatorPricingId =
    (creators ?? []).find((c) => c._id === creatorId)?.pricingId ?? null;
  // Les deux règles vivent dans lib/assign-pricing (testées) : `NONE` est la
  // sentinelle du sélecteur, `null` l'absence côté logique — on traduit ici, et
  // nulle part ailleurs.
  const pricingChoice =
    displayedPricingChoice({
      touched: pricingTouched,
      chosen: pricingId === NONE ? null : pricingId,
      mode,
      creatorPricingId,
    }) ?? NONE;
  /** Résout le choix pour UNE créatrice (son barème, ou celui imposé au lot). */
  const resolvePricing = (own: string | null) =>
    pricingForCreator(pricingChoice === NONE ? null : pricingChoice, own) ??
    NONE;
  const pricingForSingle = resolvePricing(creatorPricingId);
  // Sélectionnées SANS barème : en masse, elles échoueraient une par une à
  // l'envoi. On les nomme AVANT, dans le préflight.
  const sansBareme = selectedRows.filter(
    (r) => resolvePricing(r.creator.pricingId) === NONE,
  );

  function toggleCreator(id: string) {
    setSelectedCreators((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllCreators() {
    setSelectedCreators(
      allEligibleSelected
        ? new Set()
        : new Set(eligibleRows.map((r) => r.creator._id)),
    );
  }

  function togglePlatform(pf: Platform) {
    setBulkPlatforms((prev) => {
      const next = new Set(prev);
      if (next.has(pf)) next.delete(pf);
      else next.add(pf);
      return next;
    });
  }

  function toggleFolder(id: string) {
    setSelectedFolderIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleVideo(id: string) {
    setSelectedVideoIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  // Inspirations vidéo sélectionnées → payload modelVideos (url + titre), MÊME
  // forme que l'attachement manuel. Titre omis si vide (pas de champ undefined).
  // Const dérivée simple (React Compiler mémoïse) — pas de useMemo manuel.
  const selectedModelVideos = (videoInspirations ?? [])
    .filter((i) => selectedVideoIds.has(i._id))
    .map((i) => (i.titre ? { url: i.url, title: i.titre } : { url: i.url }));
  // Vidéos exemples de la CAMPAGNE : le serveur les joint d'office à chaque
  // vidéo (cf assignScriptCampaignCore). Montrées ici pour qu'on ne les
  // re-coche pas — une inspiration déjà posée sur la campagne apparaît cochée.
  const campaignVideos = campaign?.modelVideos ?? [];
  const campaignVideoUrls = new Set(campaignVideos.map((mv) => mv.url));

  /** Validations partagées avec le mode single, avant d'ouvrir le récap. */
  function bulkPreflightError(): string | null {
    if (selectedRows.length === 0) return tr("selectionneAuMoinsUnCreateur");
    if (!Number.isInteger(videosNum) || videosNum < 1) {
      return tr("nombreDeVideosInvalide");
    }
    if (!Number.isFinite(new Date(`${due}T23:59:59`).getTime())) {
      return tr("echeanceInvalide");
    }
    if (pricingChoice === NONE) return tr("leBaremeDePaieEst");
    if (sansBareme.length > 0) {
      return tr("sansBaremeSurLeurFiche", { value: sansBareme
        .map((r) => r.creator.name)
        .slice(0, 3)
        .join(", "), value2: sansBareme.length > 3 ? "…" : "" });
    }
    if (comboMode === "chosen" && !imposedCombo) {
      return tr("choisisLes3BriquesDu");
    }
    if (!slotsComplete)
      return tr("placeChaqueVideoSurUn2");
    return null;
  }

  /**
   * Boucle sur la mutation UNITAIRE existante (assignScriptCampaign) : une
   * assignation par créateur en base, aucun modèle parallèle. Un créateur qui
   * échoue n'interrompt pas les autres et reste sélectionné pour être re-tenté.
   */
  async function runBulkAssign() {
    const dueMs = new Date(`${due}T23:59:59`).getTime();
    const batch = selectedRows.map((r) => ({
      id: r.creator._id,
      name: r.creator.name,
      targets: r.targets,
      // Résolu ICI, une fois par créatrice : « barème de chacune » n'est pas
      // envoyable au serveur, et le résoudre dans la boucle laisserait la
      // question ouverte jusqu'au dernier moment.
      pricingId: resolvePricing(r.creator.pricingId),
    }));
    if (batch.length === 0) return;
    setSubmitting(true);
    setBulkTotal(batch.length);
    setBulkDone(0);
    let created = 0;
    const failed: { id: string; name: string }[] = [];
    const shortNames: string[] = [];
    for (const [idx, b] of batch.entries()) {
      try {
        const res = await assign({
          campaignId,
          creatorId: b.id as Id<"creators">,
          targets: b.targets,
          videosPerCreator: videosNum,
          dueDate: dueMs,
          pricingId: b.pricingId as Id<"pricings">,
          overlayText: overlayText.trim() || undefined,
          ...(themeChoisi !== NONE ? { conversationTheme: themeChoisi } : {}),
          assetFolderIds:
            // i18n-exempt: code TypeScript (`> 0 ? (… as Id<…>)`), pas du texte
            selectedFolderIds.size > 0
              ? ([...selectedFolderIds] as Id<"assetFolders">[])
              : undefined,
          modelVideos:
            selectedModelVideos.length > 0 ? selectedModelVideos : undefined,
          // Planning DÉCALÉ d'un jour par créateur (1er = dates saisies, 2e +1j…).
          // Envoyer le même tableau à tous les faisait viser la même date, donc se
          // disputer la même fenêtre de cooldown : le pool se vidait alors que les
          // scripts pouvaient simplement s'étaler.
          postDates:
            postDatesPayload && shiftPostDatesByDays(postDatesPayload, idx),
          // Le décalage porte sur le JOUR ; la plage horaire, elle, est la même
          // pour tous (un créneau « soir » reste le soir quel que soit le jour).
          ...(postWindowsPayload ? { postWindows: postWindowsPayload } : {}),
          ...(effContentType ? { contentType: effContentType } : {}),
          ...(effRemunerated !== undefined ? { remunerated: effRemunerated } : {}),
          // Même combinaison imposée pour chaque créateur (cas « rejouer chez 3 »).
          ...(imposedCombo
            ? {
                imposedCombo,
                replayedFrom: replaySource?.sourceAssignmentId ?? undefined,
                ...(replayVerbatim ? { replayVerbatim: true } : {}),
              }
            : {}),
        });
        created += res.created;
        if (res.shortages.length > 0) shortNames.push(b.name);
      } catch {
        failed.push({ id: b.id, name: b.name });
      }
      setBulkDone((d) => d + 1);
    }
    // Ne restent sélectionnés que les échecs → re-tentables en un clic.
    setSelectedCreators(new Set(failed.map((f) => f.id)));
    setSubmitting(false);
    setConfirmOpen(false);
    const okCount = batch.length - failed.length;
    if (created > 0) {
      toast.success(
        tr("assignmentCreePourCreateur", { created: created, okCount: okCount }),
      );
    }
    if (shortNames.length > 0) {
      toast.warning(
        tr("combosUniquesInsuffisantsPour", { value: shortNames.slice(0, 3).join(", "), value2: shortNames.length > 3 ? "…" : "" }),
      );
    }
    if (failed.length > 0) {
      toast.error(
        tr("echecIlsRestentSelectionnes", { count: failed.length, value2: failed
          .slice(0, 3)
          .map((f) => f.name)
          .join(", "), value3: failed.length > 3 ? "…" : "" }),
      );
    } else {
      onOpenChange(false);
    }
  }

  const total = (Number(videos) || 0) * targets.length;
  const need = Number(videos) || 0;
  const platformsLabel = targets.map((t) => t.platform).join(", ");
  const reprises = combosInfo !== undefined && need > combosInfo.available;

  // Planning complet = chaque vidéo a une date de post. Requis pour activer
  // « Assigner » (c'est le but du chantier). postDates n'est envoyé que dans ce
  // cas ; sinon undefined → l'assignation reste possible sans dates programmées.
  const videoCount = Number(videos);
  const slotsComplete =
    Number.isInteger(videoCount) &&
    videoCount >= 1 &&
    slotDates.length === videoCount &&
    slotDates.every((d) => d != null);
  // Valeurs EFFECTIVES de qualification : les défauts de campagne tant que
  // l'admin n'a rien touché, son choix ensuite. Sans défaut ET sans choix →
  // `undefined`, donc rien n'est envoyé et l'assignation reste non qualifiée.
  const effContentType =
    (qualifTouched ? contentType : (campaign?.defaultContentType ?? null)) ??
    undefined;
  const effRemunerated =
    (qualifTouched ? remunerated : (campaign?.defaultRemunerated ?? null)) ??
    undefined;

  // Une plage par vidéo, toutes identiques : la mutation les lit positionnellement
  // (postWindows[i] accompagne postDates[i]).
  const postWindowsPayload =
    plage !== null && slotsComplete
      ? Array(Number(videos) || 0).fill(plage)
      : undefined;
  const postDatesPayload = slotsComplete
    ? (slotDates as number[])
    : undefined;

  // APERÇU : les combos que le tirage va RÉELLEMENT produire, avant création.
  // Même code serveur que la mutation (pickForDates) → ce qui s'affiche est ce
  // qui sera créé. Les rejets manuels sont renvoyés à chaque requête : l'algo
  // repropose le suivant selon la même logique least-used.
  const [rejetes, setRejetes] = useState<string[]>([]);
  const apercu = useProjectQuery(
    api.scripts.previewCombosForAssignment,
    open && comboMode === "auto" && mode === "single" && creatorId !== NONE &&
      targets.length > 0 && videosNum >= 1
      ? {
          campaignId,
          creatorId: creatorId as Id<"creators">,
          targets,
          videosPerCreator: videosNum,
          postDates: postDatesPayload,
          excludedComboKeys: rejetes.length > 0 ? rejetes : undefined,
          // Même ordre que la création : la conv d'abord, puis le script rempli.
          ...(themeChoisi !== NONE ? { conversationTheme: themeChoisi } : {}),
        }
      : "skip",
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* Modale ÉLARGIE : beaucoup de champs (créateur, dates, planification,
          barème, overlay, assets, vidéos exemples). max-w-3xl évite la
          troncation horizontale ; le contenu scrolle verticalement (max-h). */}
      <DialogContent className="jv jv-scripts-dlg max-h-[88vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {replaySource
              ? tr("rejouerUnScript", { campaignName: campaignName })
              : tr("assigner3", { campaignName: campaignName })}
          </DialogTitle>
          <DialogDescription>
            {total > 0
              ? comboMode === "chosen"
                ? tr("videoSPostSMeme", { value: Number(videos) || 0, total: total })
                : tr("videoSPostSCombos", { value: Number(videos) || 0, total: total })
              : tr("n1VideoNPostsChoisis")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-1">
          {/* Mode d'assignation — « 1 créateur » par DÉFAUT : le flux existant
              (choix explicite d'un compte par plateforme) reste inchangé. */}
          <div
            role="radiogroup"
            aria-label={tr("modeDAssignation")}
            className="seg jv-scripts-seg sm"
          >
            {(
              [
                { value: "single", label: tr("n1Createur") },
                { value: "bulk", label: tr("plusieursCreateurs") },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={mode === opt.value}
                onClick={() => setMode(opt.value)}
                disabled={submitting}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Combinaison : AUTO (tirage serveur anti-coordination — défaut) ou
              CHOISIE (imposée : « Rejouer ce script » pré-remplit ici, ou choix
              from scratch). En choisie, la même combinaison va sur toutes les
              vidéos/créateurs — réutilisation volontaire. */}
          <div className="space-y-2">
            <div
              role="radiogroup"
              aria-label={tr("combinaison")}
              className="seg jv-scripts-seg sm"
            >
              {(
                [
                  { value: "auto", label: tr("combinaisonAuto") },
                  { value: "chosen", label: tr("combinaisonChoisie") },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={comboMode === opt.value}
                  onClick={() => setComboMode(opt.value)}
                  disabled={submitting}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {comboMode === "chosen" && (
              <ChosenComboPicker
                campaignId={campaignId}
                bricks={campaign?.bricks}
                value={chosenBricks}
                onChange={setChosenBricks}
                replaySource={replaySource}
                replayVerbatim={replayVerbatim}
                onReplayVerbatimChange={setReplayVerbatim}
                disabled={submitting}
              />
            )}
          </div>

          {/* Créateur (un seul) */}
          {mode === "single" && (
          <div className="space-y-1.5">
            <Label>{tr("createur")}</Label>
            {creators === undefined ? (
              <Skeleton className="h-9 w-full" />
            ) : creators.length === 0 ? (
              <p className="text-sm text-[var(--jv-tx2)]">
                {tr("aucunCreateurAssignableOnboardeActif")}
              </p>
            ) : (
              <Select
                value={creatorId}
                onValueChange={(v) => v && changeCreator(v)}
              >
                <SelectTrigger aria-label={tr("createur")}>
                  <SelectValue>
                    {creatorId === NONE
                      ? tr("choisirUnCreateur")
                      : (creators.find((c) => c._id === creatorId)?.name ??
                        tr("createur"))}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {creators.map((c) => (
                    <SelectItem key={c._id} value={c._id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          )}

          {/* Cibles : 1 compte par plateforme (disponibles uniquement) */}
          {mode === "single" && creatorId !== NONE && (
            <div className="space-y-2">
              <Label>{tr("cibles1CompteParPlateforme")}</Label>
              {available === undefined ? (
                <Skeleton className="h-24 w-full" />
              ) : (
                PLATFORMS.map((p) => {
                  const opts = optionsByPlatform(p);
                  const hint = phaseHint(opts.find((o) => o._id === picks[p]));
                  return (
                    <div key={p} className="space-y-1">
                      <div className="flex items-center gap-2">
                      <span className="w-24 shrink-0 text-sm font-medium text-[var(--jv-tx2)]">
                        <PlatformLabel plateforme={p} />
                      </span>
                      {opts.length === 0 ? (
                        <span className="text-xs text-[var(--jv-tx3)]">
                          {tr("aucunCompteDisponibleEnWarmup")}
                        </span>
                      ) : (
                        <Select
                          value={picks[p]}
                          onValueChange={(v) =>
                            v && setPicks((prev) => ({ ...prev, [p]: v }))
                          }
                        >
                          <SelectTrigger
                            className="flex-1"
                            aria-label={tr("compte", { p: p })}
                          >
                            <SelectValue>
                              {picks[p] === NONE
                                ? tr("nePasPublier")
                                : (opts.find((o) => o._id === picks[p])
                                    ?.handle ?? tr("compte2"))}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE}>
                              {tr("nePasPublier")}
                            </SelectItem>
                            {opts.map((o) => (
                              <SelectItem key={o._id} value={o._id}>
                                {o.handle}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      </div>
                      {hint !== null && (
                        <p className="pl-26 text-xs text-[var(--jv-warn)]">
                          {hint.until !== null
                            ? tr("phaseUntil", { date: formatDate(hint.until, loc) })
                            : tr("phaseNone")}
                        </p>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* Sélection EN MASSE : plateformes + créateurs éligibles */}
          {mode === "bulk" && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label>{tr("plateformesDePublication")}</Label>
                <div className="flex flex-wrap items-center gap-4">
                  {PLATFORMS.map((pf) => (
                    <label
                      key={pf}
                      className="flex cursor-pointer items-center gap-2 text-sm text-[var(--jv-tx)]"
                    >
                      <Checkbox
                        checked={bulkPlatforms.has(pf)}
                        onCheckedChange={() => togglePlatform(pf)}
                        disabled={submitting}
                        aria-label={pf}
                      />
                      <PlatformLabel plateforme={pf} />
                    </label>
                  ))}
                </div>
                <p className="text-xs text-[var(--jv-tx2)]">
                  {tr("chaqueCreateurEstAssigneSur")}
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label>{tr("createurs")}</Label>
                  {eligibleRows.length > 0 && (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={toggleAllCreators}
                      disabled={submitting}
                      data-testid="bulk-select-all-creators"
                    >
                      {allEligibleSelected
                        ? tr("toutDeselectionner")
                        : tr("toutSelectionner", { count: eligibleRows.length })}
                    </Button>
                  )}
                </div>
                {bulkCreators === undefined ? (
                  <Skeleton className="h-40 w-full" />
                ) : bulkPlatforms.size === 0 ? (
                  <p className="text-sm text-[var(--jv-warn)]">
                    {tr("choisisAuMoinsUnePlateforme")}
                  </p>
                ) : bulkRows.length === 0 ? (
                  <p className="text-sm text-[var(--jv-tx2)]">
                    {tr("aucunCreateurAssignableOnboardeActif")}
                  </p>
                ) : (
                  <ul className="max-h-56 space-y-0.5 overflow-y-auto rounded-[14px] border border-[var(--jv-line)] p-1">
                    {bulkRows.map((r) => (
                      <li key={r.creator._id}>
                        <label
                          className={`flex items-center gap-2 rounded px-2 py-1.5 text-sm ${
                            r.eligible
                              ? "cursor-pointer hover:bg-[var(--jv-row-hov)]"
                              : "cursor-not-allowed opacity-50"
                          }`}
                        >
                          <Checkbox
                            checked={selectedCreators.has(r.creator._id)}
                            onCheckedChange={() => toggleCreator(r.creator._id)}
                            disabled={!r.eligible || submitting}
                            aria-label={tr("selectionner", { name: r.creator.name })}
                          />
                          <span className="flex-1 truncate text-[var(--jv-tx)]">
                            {r.creator.name}
                          </span>
                          <span className="shrink-0 text-xs text-[var(--jv-tx2)]">
                            {r.eligible
                              ? r.targets.map((t, i) => (
                                  <Fragment key={t.platform}>
                                    {i > 0 && " · "}
                                    <PlatformLogo plateforme={t.platform} className="mr-[0.4em]" />
                                    {t.platform}
                                  </Fragment>
                                ))
                              : tr("noAccountAvailable")}
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
                {selectedRows.length > 0 && (
                  <p className="text-xs text-[var(--jv-tx2)]">
                    {tr("createurAssignmentPost", { count: selectedRows.length, plannedAssignments: plannedAssignments, plannedPosts: plannedPosts })}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Vidéos par créateur + deadline */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="videos">{tr("videosAProduire")}</Label>
              <Input
                id="videos"
                type="number"
                min={1}
                max={50}
                value={videos}
                onChange={(e) => changeVideos(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="due">{tr("echeance")}</Label>
              <Input
                id="due"
                type="date"
                value={due}
                onChange={(e) => setDue(e.target.value)}
              />
            </div>
          </div>

          {/* Planification des dates de PUBLICATION (drag & drop / clic). Le pool
              suit le nombre de vidéos à produire ; une date par vidéo est requise
              pour activer « Assigner ». En masse, la MÊME répartition s'applique à
              chaque créateur (ajustable ensuite par ligne dans Assignments). */}
          <div className="space-y-1.5">
            <Label>{tr("datesDePublication")}</Label>
            <AssignmentPlanningCalendar
              count={
                Number.isInteger(videoCount) &&
                videoCount >= 1 &&
                videoCount <= 50
                  ? videoCount
                  : 0
              }
              dates={slotDates}
              onChange={setSlotDates}
              disabled={submitting}
            />
            {!slotsComplete && (
              <p className="text-xs text-[var(--jv-warn)]">
                {tr("placeChaqueVideoSurUn")}
              </p>
            )}
          </div>

          {/* Scripts jamais faits par elle (comboKey × créatrice × plateforme) */}
          {creatorId !== NONE &&
            targets.length > 0 &&
            combosInfo !== undefined && (
              <p
                className="text-xs text-[var(--jv-tx2)]"
                data-testid="combo-availability"
              >
                {reprises
                  ? tr("scriptsJamaisFaitsReprises", { platformsLabel: platformsLabel, available: combosInfo.available, need: need })
                  : tr("scriptsJamaisFaits", { available: combosInfo.available, platformsLabel: platformsLabel })}
              </p>
            )}

          {/* QUALIFICATION — ADMIN UNIQUEMENT. Ni la créatrice ni le clippeur ne
              voient ces deux champs (allowlists + tests d'exclusion). */}
          <div className="space-y-1.5" data-testid="qualification">
            <Label>{tr("qualificationInterneJamaisVisibleCote")}</Label>
            <div className="flex flex-wrap items-center gap-2">
              {(["warmup", "promo"] as const).map((v) => (
                <Button
                  key={v}
                  type="button"
                  variant={effContentType === v ? "default" : "outline"}
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => {
                    setQualifTouched(true);
                    setContentType(effContentType === v ? null : v);
                  }}
                >
                  {v === "warmup" ? tr("warmup") : tr("promo")}
                </Button>
              ))}
              <label className="ml-2 flex items-center gap-1.5 text-xs text-[var(--jv-tx2)]">
                <Checkbox
                  checked={effRemunerated === true}
                  onCheckedChange={(c) => {
                    setQualifTouched(true);
                    setRemunerated(c === true);
                  }}
                />
                {tr("remuneree")}
              </label>
            </div>
            <p className="text-xs text-[var(--jv-tx2)]">
              {effContentType === undefined
                ? tr("nonQualifieeLAssignationReste")
                : tr("qualifiedSummary", {
                    type: effContentType,
                    paid: effRemunerated === true ? "yes" : "no",
                  })}
            </p>
          </div>

          {/* PLAGE HORAIRE — créneau de publication, commun au lot assigné.
              Presets du process + saisie libre. Optionnelle : sans plage, la
              créatrice lit « À publier le JJ/MM », sans mention d'heure. */}
          <div className="space-y-1.5" data-testid="plage-horaire">
            <Label>{tr("creneauDePublicationOptionnel")}</Label>
            <div className="flex flex-wrap items-center gap-2">
              {POST_WINDOW_PRESETS.map((p) => {
                const actif =
                  plage !== null &&
                  plage.startMin === p.window.startMin &&
                  plage.endMin === p.window.endMin;
                return (
                  <Button
                    key={p.id}
                    type="button"
                    variant={actif ? "default" : "outline"}
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => setPlage(actif ? null : p.window)}
                  >
                    {tLabel(p.labelKey)}
                  </Button>
                );
              })}
              <Input
                type="time"
                className="h-7 w-28 text-xs"
                aria-label={tr("heureDeDebut")}
                value={
                  plage === null
                    ? ""
                    : `${String(Math.floor(plage.startMin / 60)).padStart(2, "0")}:${String(plage.startMin % 60).padStart(2, "0")}`
                }
                onChange={(e) => {
                  const [h, m] = e.target.value.split(":").map(Number);
                  if (Number.isNaN(h)) return;
                  const startMin = h * 60 + (m || 0);
                  setPlage((prev) => ({
                    startMin,
                    endMin: prev && prev.endMin > startMin ? prev.endMin : Math.min(startMin + 120, 1440),
                  }));
                }}
              />
              <span className="text-xs text-[var(--jv-tx3)]">→</span>
              <Input
                type="time"
                className="h-7 w-28 text-xs"
                aria-label={tr("heureDeFin")}
                value={
                  plage === null
                    ? ""
                    : `${String(Math.floor(plage.endMin / 60)).padStart(2, "0")}:${String(plage.endMin % 60).padStart(2, "0")}`
                }
                onChange={(e) => {
                  const [h, m] = e.target.value.split(":").map(Number);
                  if (Number.isNaN(h) || plage === null) return;
                  setPlage({ ...plage, endMin: h * 60 + (m || 0) });
                }}
              />
              {plage !== null && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => setPlage(null)}
                >
                  {tr("retirer")}
                </Button>
              )}
            </div>
            <p className="text-xs text-[var(--jv-tx2)]">
              {formatPostWindow(plage) === null
                ? tr("aucunCreneauLaCreatriceVerra")
                : tr("laCreatriceLiraAPublier", { value: formatPostWindow(plage)!.replace("-", " et ") })}
            </p>
          </div>

          {/* APERÇU DES COMBOS — contrôle qualité éditorial avant création.
              Mode 1 créateur uniquement : en lot, les tirages sont séquentiels et
              interdépendants (le créateur 1 occupe la fenêtre du créateur 2, et les
              dates sont décalées d'un jour par rang). Un aperçu qui simulerait mal
              cette chaîne mentirait — on préfère l'annoncer indisponible. */}
          {comboMode === "auto" && mode === "bulk" && (
            <p className="rounded-[14px] border border-[var(--jv-line)] bg-[var(--jv-sub)] p-2 text-xs text-[var(--jv-tx2)]">
              {tr("apercuDesCombosIndisponibleEn")}
            </p>
          )}
          {comboMode === "auto" && mode === "single" && apercu !== undefined && (
            <div className="space-y-2" data-testid="apercu-combos">
              <div className="flex items-center justify-between">
                <Label>
                  {tr("apercuScriptQui", { count: apercu.combos.length })}{" "}{apercu.combos.length > 1 ? tr("serontTires") : tr("seraTire")}
                </Label>
                {rejetes.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 text-xs"
                    onClick={() => setRejetes([])}
                  >
                    {tr("reinitialiserLesRejet", { count: rejetes.length })}
                  </Button>
                )}
              </div>
              {/* Fenêtre EFFECTIVE du projet, telle que le serveur vient de
                  l'appliquer au tirage ci-dessous (elle est rendue par la même
                  query). Sans elle, « cooldown » ne dit pas de combien, et le
                  réglage se règle à l'aveugle. */}
              <p className="text-xs text-[var(--jv-tx2)]" data-testid="apercu-cooldown">
                {apercu.cooldownDays === 0
                  ? tr("cooldownDesactiveSurCeProjet")
                  : tr("cooldownDuProjetJour", { cooldownDays: apercu.cooldownDays })}
              </p>
              {apercu.shortage && (
                <p className="rounded-[14px] border border-transparent bg-[var(--jv-warn-bg)] p-2 text-xs font-medium text-[var(--jv-warn)]">
                  {tr("leStockNeCouvrePas", { videosNum: videosNum })}
                </p>
              )}
              <ul className="max-h-64 space-y-2 overflow-y-auto">
                {apercu.combos.map((c) => (
                  <li
                    key={c.comboKey}
                    className="rounded-[14px] border border-[var(--jv-line)] p-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        {c.postDate !== null && (
                          <p className="font-medium text-[var(--jv-tx)]">
                            {formatDate(c.postDate, loc)}
                          </p>
                        )}
                        <p className="whitespace-pre-wrap text-[var(--jv-tx2)]">
                          {c.assembledScript}
                        </p>
                        <p
                          className={
                            c.dernierUsage === null
                              ? "text-[var(--jv-pos)]"
                              : "text-[var(--jv-tx2)]"
                          }
                        >
                          {c.dernierUsage === null
                            ? tr("libreJamaisProgrammeSurCe")
                            : tr("utiliseSurLeDisponibleLe", { compte: c.dernierUsage.compte, date: formatDate(c.dernierUsage.le, loc), date2: formatDate(c.dernierUsage.disponibleLe, loc) })}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 shrink-0 text-xs"
                        onClick={() =>
                          setRejetes((prev) => [...prev, c.comboKey])
                        }
                      >
                        {tr("retirer")}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Barème de paie (pricing OBLIGATOIRE). */}
          <div>
            <div className="space-y-1.5">
              <Label htmlFor="pricing">{tr("pricingBaremeDePaie")}</Label>
              <Select
                value={pricingChoice}
                onValueChange={(v) => {
                  if (!v) return;
                  // Toucher le sélecteur COUPE la reprise automatique : à partir
                  // d'ici, c'est le choix du manager qui tient, même s'il change
                  // de créatrice ensuite.
                  setPricingTouched(true);
                  setPricingId(v);
                }}
              >
                <SelectTrigger id="pricing" aria-label={tr("pricing")}>
                  <SelectValue>
                    {pricingChoice === PER_CREATOR
                      ? tr("baremeDeChaqueCreatrice")
                      : pricingChoice === NONE
                        ? tr("choisisUnBareme")
                        : (pricingLabel(
                            (pricings ?? []).find((p) => p._id === pricingChoice),
                          ) ?? tr("pricing"))}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {mode === "bulk" && (
                    <SelectItem value={PER_CREATOR}>
                      {tr("baremeDeChaqueCreatrice")}
                    </SelectItem>
                  )}
                  {(pricings ?? []).map((p) => (
                    <SelectItem key={p._id} value={p._id}>
                      {pricingLabel(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {pricings !== undefined && pricings.length === 0 ? (
                <p className="text-xs text-[var(--jv-warn)]">
                  {tr("aucunBaremeDePaieCrees")}
                </p>
              ) : mode === "single" && pricingForSingle === NONE ? (
                <p className="text-xs text-[var(--jv-warn)]">
                  {creatorId === NONE
                    ? tr("leBaremeDePaieEst")
                    : tr("cetteCreatriceNAAucune")}
                </p>
              ) : mode === "bulk" && sansBareme.length > 0 ? (
                <p className="text-xs text-[var(--jv-warn)]">
                  {tr("sansGrilleSurLeurFiche", { value: sansBareme.map((r) => r.creator.name).join(", ") })}
                </p>
              ) : (
                /* D'où vient la valeur affichée — sinon un barème apparaît tout
                   seul dans le champ et rien ne dit qui l'a mis. */
                !pricingTouched && (
                  <p className="text-xs text-[var(--jv-tx2)]">
                    {mode === "bulk"
                      ? tr("chaqueCreatriceEstPayeeSur")
                      : tr("grilleDeLaCreatricePre")}
                  </p>
                )
              )}
            </div>
          </div>

          {themesConv !== undefined && themesConv.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="conversation-theme">{tr("conversationWhatsApp")}</Label>
              <Select
                value={themeChoisi}
                items={{
                  [NONE]: tr("conversationAucune"),
                  ...Object.fromEntries(themesConv.map((t) => [t.theme, t.theme])),
                }}
                onValueChange={(v) => {
                  if (!v) return;
                  setThemeConv(v);
                  memoriserTheme(cleThemeMemo, v);
                }}
              >
                <SelectTrigger
                  id="conversation-theme"
                  className="w-full min-w-0"
                  data-testid="assign-conversation-theme"
                >
                  <SelectValue>
                    {themeChoisi === NONE ? tr("conversationAucune") : themeChoisi}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent align="start">
                  <SelectItem value={NONE}>{tr("conversationAucune")}</SelectItem>
                  {themesConv.map((t) => (
                    <SelectItem key={t.theme} value={t.theme}>
                      <span className="min-w-0 break-words">{t.theme}</span>
                      <span className="text-xs text-[var(--jv-tx3)]">
                        {tr("conversationScenarios", { count: t.scenarios })}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-[var(--jv-tx2)]">
                {themeChoisi === NONE ? tr("conversationAideAucune") : tr("conversationAide")}
              </p>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="overlay">
              {tr("texteAIncrusterEnHaut")}
            </Label>
            <Textarea
              id="overlay"
              rows={2}
              maxLength={200}
              placeholder={tr("exReserveAux100Premiers")}
              value={overlayText}
              onChange={(e) => setOverlayText(e.target.value)}
            />
            <p className="text-xs text-[var(--jv-tx2)]">
              {tr("apparaitraEnOverlayPermanentEn")}
            </p>
          </div>

          {/* Pièces jointes optionnelles — MÊME mécanisme que l'attachement
              manuel post-assignation (dossiers d'assets + vidéos à reproduire) et
              MÊMES bibliothèques (Assets + inspirations vidéo). S'appliquent aux
              DEUX modes ; en masse, chaque créateur reçoit les mêmes. Le créateur
              les retrouve dans son brief (« Assets à utiliser » / « Vidéos à
              reproduire »), au même endroit qu'un attachement fait après coup. */}
          <div className="min-w-0 space-y-3 border-t border-[var(--jv-line)] pt-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label>{tr("dossiersDAssetsOptionnel")}</Label>
                {selectedFolderIds.size > 0 && (
                  <span className="text-xs text-[var(--jv-tx2)]">
                    {tr("selectionne", { size: selectedFolderIds.size })}
                  </span>
                )}
              </div>
              {assetFolders === undefined ? (
                <Skeleton className="h-16 w-full" />
              ) : assetFolders.length === 0 ? (
                <p className="text-xs text-[var(--jv-tx3)]">
                  {tr("aucunDossierDAssetsCrees")}
                </p>
              ) : (
                <ul className="max-h-40 space-y-0.5 overflow-y-auto rounded-[14px] border border-[var(--jv-line)] p-1">
                  {assetFolders.map((f) => (
                    <li key={f._id}>
                      <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-[var(--jv-row-hov)]">
                        <Checkbox
                          checked={selectedFolderIds.has(f._id)}
                          onCheckedChange={() => toggleFolder(f._id)}
                          disabled={submitting}
                          aria-label={tr("dossier", { name: f.name })}
                        />
                        <span className="min-w-0 flex-1 truncate text-[var(--jv-tx)]">
                          {f.name}
                        </span>
                        <span className="shrink-0 text-xs text-[var(--jv-tx3)]">
                          {tr("fichier", { assetCount: f.assetCount })}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label>{tr("videosExemplesOptionnel")}</Label>
                {selectedVideoIds.size > 0 && (
                  <span className="text-xs text-[var(--jv-tx2)]">
                    {tr("selectionnee", { size: selectedVideoIds.size })}
                  </span>
                )}
              </div>
              {campaignVideos.length > 0 && (
                <div
                  className="space-y-1 rounded-[14px] border border-[var(--jv-line)] bg-[var(--jv-sub)] px-2.5 py-2"
                  data-testid="assign-campaign-model-videos"
                >
                  <p className="text-xs text-[var(--jv-tx2)]">
                    {tr("videosDeLaCampagne", { count: campaignVideos.length })}
                  </p>
                  <ul className="space-y-0.5">
                    {campaignVideos.map((mv) => (
                      <li key={mv.id} className="truncate text-xs text-[var(--jv-tx2)]">
                        {mv.title ?? mv.url}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {videoInspirations === undefined ? (
                <Skeleton className="h-16 w-full" />
              ) : videoInspirations.length === 0 ? (
                <p className="text-xs text-[var(--jv-tx3)]">
                  {tr("aucuneInspirationVideoAjoutesEn")}
                </p>
              ) : (
                <ul className="max-h-44 space-y-0.5 overflow-y-auto rounded-[14px] border border-[var(--jv-line)] p-1">
                  {videoInspirations.map((insp) => {
                    const inCampaign = campaignVideoUrls.has(insp.url);
                    return (
                      <li key={insp._id}>
                        <label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-[var(--jv-row-hov)]">
                          <Checkbox
                            checked={inCampaign || selectedVideoIds.has(insp._id)}
                            onCheckedChange={() => toggleVideo(insp._id)}
                            disabled={submitting || inCampaign}
                            aria-label={tr("video", { value: insp.titre ?? insp.url })}
                          />
                          {insp.thumbnailUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={insp.thumbnailUrl}
                              alt=""
                              className="size-9 shrink-0 rounded object-cover"
                            />
                          ) : (
                            <div className="grid size-9 shrink-0 place-items-center rounded bg-[var(--jv-ctl)]">
                              <VideoIcon className="size-4 text-[var(--jv-tx3)]" />
                            </div>
                          )}
                          <span className="min-w-0 flex-1 truncate text-[var(--jv-tx)]">
                            {insp.titre ?? insp.url}
                          </span>
                          <span className="shrink-0 text-xs text-[var(--jv-tx3)]">
                            {inCampaign ? (
                              tr("deLaCampagne")
                            ) : (
                              <PlatformLabel plateforme={insp.plateforme} />
                            )}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="text-xs text-[var(--jv-tx2)]">
                {tr("depuisTesInspirationsVideoLe")}
              </p>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            {tr("annuler")}
          </Button>
          {mode === "single" ? (
            <Button
              onClick={handleSubmit}
              disabled={
                submitting ||
                pricingForSingle === NONE ||
                !slotsComplete ||
                (comboMode === "chosen" && !chosenComboValid)
              }
            >
              {submitting && (
                <Loader2Icon className="mr-2 size-4 animate-spin" />
              )}
              {tr("assigner")}
            </Button>
          ) : (
            <Button
              onClick={() => {
                const err = bulkPreflightError();
                if (err) {
                  toast.error(err);
                  return;
                }
                setConfirmOpen(true);
              }}
              disabled={
                submitting ||
                selectedRows.length === 0 ||
                !slotsComplete ||
                (comboMode === "chosen" && !chosenComboValid)
              }
              data-testid="bulk-assign"
            >
              {submitting && (
                <Loader2Icon className="mr-2 size-4 animate-spin" />
              )}
              {tr("assigner2", { count: selectedRows.length })}
            </Button>
          )}
        </DialogFooter>

        {/* Récapitulatif chiffré avant exécution (même pattern que le paiement
            en masse) : on crée des engagements de production, pas d'action en
            masse sans récap. */}
        <Dialog
          open={confirmOpen}
          onOpenChange={(o) => !submitting && setConfirmOpen(o)}
        >
          <DialogContent className="jv jv-scripts-dlg">
            <DialogHeader>
              <DialogTitle>
                {tr("assignerACreateur", { count: selectedRows.length })}
              </DialogTitle>
              <DialogDescription>
                {tr("assignmentCreeVideoParCreateur", { plannedAssignments: plannedAssignments, videosNum: videosNum, plannedPosts: plannedPosts })}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2 text-sm text-[var(--jv-tx2)]">
              <p className="max-h-24 overflow-y-auto">
                {selectedRows.map((r) => r.creator.name).join(", ")}
              </p>
              {postDatesPayload && selectedRows.length > 1 && (
                <div
                  className="rounded-[14px] border border-[var(--jv-line)] bg-[var(--jv-sub)] p-2 text-xs"
                  data-testid="bulk-date-shift"
                >
                  <p className="font-medium text-[var(--jv-tx)]">
                    {tr("planningDecaleDUnJour")}
                  </p>
                  <ul className="mt-1 space-y-0.5 text-[var(--jv-tx2)]">
                    {selectedRows.slice(0, 4).map((r, i) => (
                      <li key={r.creator._id}>
                        {r.creator.name} —{" "}
                        {shiftPostDatesByDays(postDatesPayload, i)
                          .map((d) =>
                            new Date(d).toLocaleDateString(loc, {
                              day: "2-digit",
                              month: "2-digit",
                            }),
                          )
                          .join(", ")}
                        {i > 0 ? ` (+${i} j)` : ""}
                      </li>
                    ))}
                    {selectedRows.length > 4 && (
                      <li className="text-[var(--jv-tx3)]">
                        {tr("etAutre1JourChacun", { value: selectedRows.length - 4 })}
                      </li>
                    )}
                  </ul>
                </div>
              )}
              <p className="text-xs text-[var(--jv-tx2)]">
                {tr("uneAssignationParCreateurEcheance", { due: due })}
              </p>
            </div>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setConfirmOpen(false)}
                disabled={submitting}
              >
                {tr("annuler")}
              </Button>
              <Button
                onClick={runBulkAssign}
                disabled={submitting || selectedRows.length === 0}
                data-testid="bulk-assign-confirm"
              >
                {submitting && (
                  <Loader2Icon className="mr-2 size-4 animate-spin" />
                )}
                {submitting
                  ? tr("traitement", { bulkDone: bulkDone, bulkTotal: bulkTotal })
                  : tr("confirmerLAssignation")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}
