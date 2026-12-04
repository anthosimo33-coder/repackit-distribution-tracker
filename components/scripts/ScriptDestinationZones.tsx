import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SimpleMarkdown } from "@/components/ui/SimpleMarkdown";
import { CopyButton } from "@/components/ui/CopyButton";
import {
  CopyAndOpenButton,
  type OpenPlatform,
} from "@/components/portal/CopyAndOpenButton";
import { brickModeDisplay, type BrickMode } from "@/lib/script-mode";
import { useTranslations } from "next-intl";
import { useLabel } from "@/lib/use-label";
import { HookLibreBlock } from "@/components/scripts/HookLibreBlock";
import { ScriptSection, ScriptSheet } from "@/components/scripts/ScriptSheet";
import type { HookLibre } from "@/convex/hookLibre";

/** Slot d'origine des blocs de la zone vidéo, DANS L'ORDRE de montage — la zone
 *  🎬 est construite [hook, flux] par splitScriptZones comme par l'aperçu admin.
 *  Sert à rattacher chaque consigne à son bloc sans exposer d'id de brique. */
const VIDEO_SLOTS = ["hook", "flux"] as const;

/**
 * SNYTCH — rend un script monté en DEUX zones de DESTINATION explicites, pour
 * lever la confusion « qu'est-ce qui va où » :
 *   - 🎬 Dans la vidéo   = hook + flux, PAR BRIQUE avec un MODE (à dire à l'oral /
 *     à afficher à l'écran / les deux) → plus d'ambiguïté générique
 *   - 📝 En description  = cta (à COPIER-COLLER en légende du post, hashtags inclus)
 *
 * Chaque bloc peut porter une CONSIGNE (`instructions`, par slot) : un encart
 * accentué sous le texte, jamais dans le texte — ce n'est ni à dire, ni à
 * afficher, ni à copier en description.
 *
 * Réutilisé à l'identique par la fiche créatrice (rendu réel) ET l'aperçu admin
 * (« ce que verra la créatrice »), tous deux en `variant="sheet"` → mêmes
 * étiquettes des deux côtés. La fiche clippeur garde les deux cartes. Les
 * étiquettes sont celles de la maquette A1 (« Hook · les 2 premières secondes »,
 * « Corps ») : le moment de la vidéo, jamais le nom interne des briques.
 * Mobile-first : cartes pleine largeur empilées, bouton copier pleine largeur.
 */
export function ScriptDestinationZones({
  videoBlocks,
  descriptionScript,
  instructions = [],
  openOn = [],
  hookLibre = null,
  variant = "cards",
}: {
  /**
   * `sheet` : la fiche « Ton script » (axe 4, maquette A1) — hook à étiquette orange,
   * corps, puis la description à copier. `cards` : les deux cartes « Dans la
   * vidéo » / « En description » (fiche clippeur).
   */
  variant?: "cards" | "sheet";
  videoBlocks: { text: string; mode: BrickMode }[];
  descriptionScript: string;
  /** Consignes par slot (absentes = aucun encart). */
  instructions?: readonly { slot: "hook" | "flux" | "cta"; text: string }[];
  /** Hook LIBRE : le premier bloc devient une direction à reformuler, son
   *  mode (dire / afficher) reste affiché. Null = hook dit tel quel. */
  hookLibre?: HookLibre | null;
  /**
   * Plateformes où PUBLIER maintenant : un bouton « Copier et ouvrir » par
   * plateforme. Vide (défaut) hors de l'étape de publication, et TOUJOURS vide
   * dans l'aperçu admin — on n'ouvre pas TikTok depuis l'équipe.
   */
  openOn?: readonly OpenPlatform[];
}) {
  const t = useTranslations("portal.script");
  const tLabel = useLabel();
  const instructionFor = (slot: "hook" | "flux" | "cta") =>
    instructions.find((i) => i.slot === slot)?.text ?? null;
  const descriptionButtons = (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
      {/* Au moment de publier : copier ET ouvrir l'app, en un geste. Le
          simple « copier » reste, pour qui publie depuis un autre appareil. */}
      {openOn.map((platform) => (
        <CopyAndOpenButton
          key={platform}
          text={descriptionScript}
          platform={platform}
          className="h-11 w-full text-base sm:h-9 sm:w-auto sm:text-sm"
        />
      ))}
      <CopyButton
        text={descriptionScript}
        label={t("copyDescription")}
        className="h-11 w-full text-base sm:h-9 sm:w-auto sm:text-sm"
      />
    </div>
  );

  if (variant === "sheet") {
    return (
      <ScriptSheet copyText={videoBlocks.map((b) => b.text).join("\n\n")}>
        {videoBlocks.map((b, i) => {
          const isHook = i === 0;
          return (
            <ScriptSection
              key={i}
              label={isHook ? t("hookLabel") : t("bodyLabel")}
              hook={isHook}
              mode={b.mode}
              text={isHook && hookLibre ? undefined : b.text}
              after={
                <BlockInstruction
                  text={instructionFor(VIDEO_SLOTS[i] ?? "hook")}
                  label={t("instruction")}
                />
              }
            >
              {isHook && hookLibre ? <HookLibreBlock hook={hookLibre} /> : undefined}
            </ScriptSection>
          );
        })}
        <ScriptSection
          label={t("inDescription")}
          text={descriptionScript}
          after={
            <>
              <p className="text-[15px] leading-[1.45] text-slate-600">{t("inDescriptionHint")}</p>
              <BlockInstruction text={instructionFor("cta")} label={t("instruction")} />
              {descriptionButtons}
            </>
          }
        />
      </ScriptSheet>
    );
  }

  return (
    <div className="space-y-4">
      {/* ZONE 1 — dans la vidéo (hook + flux), un bloc PAR BRIQUE avec son mode. */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <span aria-hidden>🎬</span>{t("inVideo")}</CardTitle>
          <CardDescription>{t("inVideoHint")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {videoBlocks.map((b, i) => {
            const d = brickModeDisplay(b.mode);
            const instruction = instructionFor(VIDEO_SLOTS[i] ?? "hook");
            return (
              <div key={i} className="space-y-1.5" data-testid="video-block">
                <p
                  className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500"
                  data-mode={b.mode}
                >
                  <span aria-hidden>{d.icon}</span>
                  {tLabel(d.labelKey)}
                </p>
                {i === 0 && hookLibre ? (
                  <HookLibreBlock hook={hookLibre} />
                ) : (
                  <SimpleMarkdown content={b.text} />
                )}
                <BlockInstruction text={instruction} label={t("instruction")} />
              </div>
            );
          })}
        </CardContent>
      </Card>

      {/* ZONE 2 — en description (cta), accent visuel distinct + copie 1 clic. */}
      <Card className="bg-emerald-50/50 ring-emerald-500/30">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <span aria-hidden>📝</span>{t("inDescription")}</CardTitle>
          <CardDescription>{t("inDescriptionHint")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <SimpleMarkdown content={descriptionScript} />
          <BlockInstruction
            text={instructionFor("cta")}
            label={t("instruction")}
          />
          {descriptionButtons}
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Encart de CONSIGNE sous un bloc. Volontairement distinct du texte du script
 * (fond ambre, étiquette explicite) : la créatrice doit voir d'un coup d'œil que
 * ce n'est pas à dire — ni à copier. Rien à rendre quand il n'y a pas de
 * consigne (le cas courant).
 */
export function BlockInstruction({
  text,
  label,
}: {
  text: string | null;
  label: string;
}) {
  if (!text) return null;
  return (
    <div
      className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2"
      data-testid="block-instruction"
    >
      <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">
        <span aria-hidden>💡</span> {label}
      </p>
      <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-amber-950">
        {text}
      </p>
    </div>
  );
}

/**
 * Les consignes en LISTE, pour les fiches qui n'ont PAS les deux zones de
 * destination (hors Snytch, ou combo dont le texte figé a divergé du découpage).
 * Le slot n'est pas nommé — « hook »/« flux »/« cta » est du vocabulaire de
 * production : les consignes se lisent dans l'ordre du script, comme il se dit.
 */
export function ScriptInstructionList({
  items,
}: {
  items: readonly { slot: "hook" | "flux" | "cta"; text: string }[];
}) {
  const t = useTranslations("portal.script");
  if (items.length === 0) return null;
  return (
    <div className="space-y-2">
      {items.map((i) => (
        <BlockInstruction key={i.slot} text={i.text} label={t("instruction")} />
      ))}
    </div>
  );
}
