"use client";

import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  EllipsisIcon,
  FileTextIcon,
  Loader2Icon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  TypeIcon,
  XIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { formatDateFr } from "@/convex/dateFr";
import {
  ChallengeScriptDialog,
  type ScriptDialogTarget,
} from "@/components/challenges/ChallengeScriptDialog";

type Detail = NonNullable<FunctionReturnType<typeof api.challenges.getChallenge>>;
export type AdminChallengeScript = Detail["challenge"]["scripts"][number];

/** Les choix de la limite par jour proposés à l'écran. */
const LIMITS = [null, 1, 2, 3] as const;

/**
 * LES SCRIPTS D'UN DÉFI — l'admin en propose plusieurs, le créateur choisit le
 * sien en lançant sa vidéo.
 *
 * Remplace la carte « Script du défi » (un seul texte). Un défi d'avant s'y lit
 * comme un défi à un script, et se convertit à la première modification.
 *
 * Une fois le défi ouvert, chaque ligne dit ce que son script a donné
 * (créateurs, vidéos, vues, meilleure vidéo) : c'est ce qui décide d'en retirer
 * un ou d'en ajouter un autre en cours de route.
 */
export function ChallengeScriptsCard({
  challengeId,
  scripts,
  dailyLimit,
  instructions,
  legacy,
  showStats,
}: {
  challengeId: Id<"challenges">;
  scripts: AdminChallengeScript[];
  dailyLimit: number | null;
  instructions: string | null;
  legacy: { hookCount: number; brouillon: string } | null;
  showStats: boolean;
}) {
  const tr = useTranslations("admin.challenges.ChallengeScriptsCard");
  const showError = useConvexError();
  const loc = useIntlLocale();
  const update = useProjectMutation(api.challenges.updateChallenge);
  const remove = useProjectMutation(api.challengeScripts.removeChallengeScript);
  const restore = useProjectMutation(api.challengeScripts.restoreChallengeScript);
  const move = useProjectMutation(api.challengeScripts.moveChallengeScript);
  const [dialog, setDialog] = useState<ScriptDialogTarget | null>(null);
  const [instr, setInstr] = useState(instructions ?? "");
  const [busy, setBusy] = useState(false);

  const compact = new Intl.NumberFormat(loc, {
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const nf = new Intl.NumberFormat(loc);
  const offeredCount = scripts.filter((s) => s.withdrawnAt === null).length;

  async function act(fn: () => Promise<unknown>, ok?: string) {
    setBusy(true);
    try {
      await fn();
      if (ok) toast.success(ok);
    } catch (e) {
      toast.error(showError(e, tr("erreur")));
    } finally {
      setBusy(false);
    }
  }

  const nameOf = (s: AdminChallengeScript, i: number) =>
    s.name.trim() !== "" ? s.name : tr("scriptN", { n: i + 1 });

  return (
    <section className="card" data-testid="challenge-scripts">
      <div className="ch">
        <h2 className="cti">
          {tr("titre")}
          <span className="gp">{offeredCount}</span>
        </h2>
        <div className="ca">
          <button
            type="button"
            className="sp go inline-flex items-center gap-2"
            onClick={() =>
              setDialog({ mode: "add", draft: legacy?.brouillon ?? null })
            }
            data-testid="challenge-script-add"
          >
            <PlusIcon className="size-4" />
            {tr("ajouter")}
          </button>
        </div>
      </div>

      {legacy !== null && scripts.length === 0 && (
        <div className="jv-bibliotheque-warn">
          <AlertTriangleIcon />
          <div>{tr("ancienFormat", { hookCount: legacy.hookCount })}</div>
        </div>
      )}

      {scripts.length === 0 ? (
        <div className="jv-defi-empty">
          <span className="jv-bibliotheque-eic">
            <FileTextIcon />
          </span>
          <b>{tr("aucunScript")}</b>
          <p>{tr("aucunScriptAide")}</p>
        </div>
      ) : (
        <div className={cn("jv-defi-list", showStats && "st")}>
          <div className="jv-defi-hd">
            <span />
            <span>{tr("colScript")}</span>
            {showStats ? (
              <>
                <span className="r">{tr("colCreateurs")}</span>
                <span className="r">{tr("colVideos")}</span>
                <span className="r">{tr("colVues")}</span>
                <span className="r">{tr("colMeilleure")}</span>
              </>
            ) : (
              <span>{tr("colVideoACopier")}</span>
            )}
            <span />
          </div>
          {scripts.map((s, i) => {
            const off = s.withdrawnAt !== null;
            return (
              <div
                key={s.id}
                className={cn("jv-defi-r", off && "off")}
                data-testid="challenge-script-row"
              >
                <span className="jv-defi-n">{i + 1}</span>
                <div className="jv-defi-m">
                  <span className="jv-defi-t">
                    {nameOf(s, i)}
                    {off ? (
                      <span className="tg">
                        {tr("retireLe", {
                          date: formatDateFr(s.withdrawnAt ?? 0, loc),
                        })}
                      </span>
                    ) : (
                      <span className="tg v">
                        {tr("caracteres", { count: nf.format(s.text.length) })}
                      </span>
                    )}
                  </span>
                  <span className="jv-defi-l">{s.text.split("\n")[0]}</span>
                  {s.overlayText !== null && (
                    <span className="jv-defi-inc">
                      <TypeIcon />
                      <b>{s.overlayText}</b>
                    </span>
                  )}
                </div>
                {showStats ? (
                  <>
                    <span className="jv-defi-v">{nf.format(s.creatorCount)}</span>
                    <span className="jv-defi-v">{nf.format(s.videoCount)}</span>
                    <span className="jv-defi-v">
                      {s.views > 0 ? compact.format(s.views) : "—"}
                    </span>
                    <span className="jv-defi-v b">
                      {s.bestViews > 0 ? compact.format(s.bestViews) : "—"}
                    </span>
                  </>
                ) : s.modelVideo !== null ? (
                  <a
                    className="jv-defi-vid"
                    href={s.modelVideo.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span className="jv-defi-th">
                      <PlayIcon />
                    </span>
                    <span className="jv-defi-vm">
                      <b>
                        {s.modelVideo.views !== undefined
                          ? tr("vues", { count: compact.format(s.modelVideo.views) })
                          : tr("videoACopier")}
                      </b>
                      {s.modelVideo.handle ?? ""}
                    </span>
                  </a>
                ) : (
                  <span className="jv-defi-vm mut3">{tr("aucuneVideo")}</span>
                )}
                <div className="jv-defi-act">
                  <button
                    type="button"
                    className="sp"
                    disabled={busy}
                    onClick={() => setDialog({ mode: "edit", script: s, index: i })}
                  >
                    {tr("modifier")}
                  </button>
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <button
                          type="button"
                          className="ib sm"
                          aria-label={tr("plusDActions")}
                          disabled={busy}
                        >
                          <EllipsisIcon className="size-4" />
                        </button>
                      }
                    />
                    <DropdownMenuContent
                      align="end"
                      className="jv w-56 rounded-[18px] p-1.5"
                    >
                      <DropdownMenuItem
                        disabled={i === 0}
                        onClick={() =>
                          act(() => move({ id: challengeId, scriptId: s.id, direction: "up" }))
                        }
                      >
                        <ArrowUpIcon className="size-4" />
                        {tr("monter")}
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={i === scripts.length - 1}
                        onClick={() =>
                          act(() => move({ id: challengeId, scriptId: s.id, direction: "down" }))
                        }
                      >
                        <ArrowDownIcon className="size-4" />
                        {tr("descendre")}
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      {off ? (
                        <DropdownMenuItem
                          onClick={() =>
                            act(
                              () => restore({ id: challengeId, scriptId: s.id }),
                              tr("remisToast"),
                            )
                          }
                        >
                          <RotateCcwIcon className="size-4" />
                          {tr("remettre")}
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem
                          variant="destructive"
                          data-testid="challenge-script-remove"
                          onClick={() =>
                            act(async () => {
                              const r = await remove({ id: challengeId, scriptId: s.id });
                              toast.success(r.withdrawn ? tr("retireToast") : tr("supprimeToast"));
                            })
                          }
                        >
                          <XIcon className="size-4" />
                          {tr("retirer")}
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="jv-defi-set">
        <b>{tr("limiteParJour")}</b>
        <div className="seg" role="tablist" aria-label={tr("limiteParJour")}>
          {LIMITS.map((l) => (
            <button
              key={l ?? "none"}
              type="button"
              role="tab"
              aria-selected={dailyLimit === l}
              disabled={busy}
              onClick={() =>
                dailyLimit !== l &&
                act(() => update({ id: challengeId, scriptDailyLimit: l }))
              }
            >
              {l === null ? tr("sansLimite") : nf.format(l)}
            </button>
          ))}
        </div>
      </div>

      <div className="jv-defi-f">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="challenge-instructions" className="jv-defi-lab">
            {tr("instructions")}
          </label>
          {instr !== (instructions ?? "") && (
            <button
              type="button"
              className="sp go inline-flex items-center gap-2"
              disabled={busy}
              onClick={() =>
                act(
                  () => update({ id: challengeId, instructions: instr }),
                  tr("instructionsEnregistrees"),
                )
              }
            >
              {busy && <Loader2Icon className="size-3.5 animate-spin" />}
              {tr("enregistrer")}
            </button>
          )}
        </div>
        <Textarea
          id="challenge-instructions"
          value={instr}
          onChange={(e) => setInstr(e.target.value)}
          rows={3}
          placeholder={tr("instructionsPlaceholder")}
        />
      </div>

      {dialog !== null && (
        <ChallengeScriptDialog
          challengeId={challengeId}
          target={dialog}
          nextIndex={scripts.length}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}
