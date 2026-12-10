"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ArrowRightIcon, ChevronRightIcon, TagIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useProjectMutation } from "@/components/project/use-project-convex";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { builtinLineTypes, isComptaBucket, parisDayKey, type ComptaBucket } from "@/convex/comptaMath";
import { convexErrorMessage } from "@/lib/convex-error";
import { cn } from "@/lib/utils";
import { useComptaFormat } from "./compta-format";
import type { ComptaOverview } from "./ComptaPage";
import type { ClassifyTarget } from "./ComptaClassifyDialog";

const ORDER: ComptaBucket[] = ["gross", "refunds", "disputes", "fees", "transfers", "internal"];

/**
 * « Comment chaque colonne est calculée » : la table intégrée (types Whop dont
 * le sens est certain), les règles choisies depuis la page, et la formule.
 */
export function ComptaMethod({
  data,
  onClassify,
}: {
  data: ComptaOverview;
  onClassify: (t: ClassifyTarget) => void;
}) {
  const t = useTranslations("admin.money.Compta.method");
  const tb = useTranslations("admin.money.Compta.buckets");
  const f = useComptaFormat();
  const [open, setOpen] = useState(false);
  const [toRemove, setToRemove] = useState<string | null>(null);

  return (
    <div className="jv-argent-c-method">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="jv-argent-c-mtoggle"
        data-testid="compta-method-toggle"
      >
        <ChevronRightIcon className={cn("i s jv-argent-c-chev", open && "rotate-90")} />
        {t("toggle")}
      </button>
      {open && (
        <article className="card jv-argent-c-mcard">
          <p className="mut">{t("source")}</p>
          <div className="jv-argent-c-mgrid">
            {ORDER.map((b) => (
              <div key={b} className="tile">
                <span className="font-medium">{tb(b)}</span>
                <span className="mut">{t(b)}</span>
                <span className="flex flex-wrap gap-1.5">
                  {(b === "fees" ? [t("anyFee")] : builtinLineTypes(b)).map((c) => (
                    <code key={c} className="jv-argent-c-code">
                      {c}
                    </code>
                  ))}
                </span>
              </div>
            ))}
          </div>

          <div className="jv-argent-c-subcard" data-testid="compta-rules">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 font-medium">
                <TagIcon className="mut3 size-4" aria-hidden />
                {t("userRules")}
                <span className="mut3 font-normal">— {t("userRulesHint")}</span>
              </div>
              {data.unclassified.length > 0 && (
                <button type="button" className="sp go jv-argent-c-b" onClick={() => onClassify({ kind: "pending" })}>
                  {t("pendingAction", { count: data.unclassified.length })}
                </button>
              )}
            </div>
            {data.rules.length === 0 ? (
              <p className="mut3">{t("noRules")}</p>
            ) : (
              <ul className="jv-argent-c-dl">
                {data.rules.map((r) => (
                  <li key={r.lineType} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="flex flex-wrap items-center gap-2">
                      <code className="jv-argent-c-code">{r.lineType}</code>
                      <ArrowRightIcon className="mut3 size-3.5" aria-hidden />
                      <span className="font-medium">{isComptaBucket(r.bucket) ? tb(r.bucket) : r.bucket}</span>
                      <span className="mut3">· {t("chosenOn", { date: f.day(parisDayKey(r.at)) })}</span>
                    </span>
                    <span className="flex gap-1.5">
                      <button
                        type="button"
                        className="sp jv-argent-c-b"
                        onClick={() => onClassify({ kind: "rule", lineType: r.lineType })}
                      >
                        {t("change")}
                      </button>
                      <button type="button" className="sp jv-argent-c-b" onClick={() => setToRemove(r.lineType)}>
                        {t("remove")}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <p className="mut3 text-[12.5px]">{t("rulesFoot")}</p>
          </div>

          <p className="mut jv-argent-c-mf">{t("formula")}</p>
          {data.conversions.length > 0 && data.currency && (
            <p className="mut">
              {t("rates", {
                list: data.conversions
                  .map((c) => `1 ${c.from.toUpperCase()} = ${f.rate(c.rate)} ${data.currency!.toUpperCase()}`)
                  .join(" · "),
              })}
            </p>
          )}
          <p className="mut3">{t("differs")}</p>
        </article>
      )}
      <RemoveRuleDialog data={data} lineType={toRemove} onClose={() => setToRemove(null)} />
    </div>
  );
}

function RemoveRuleDialog({
  data,
  lineType,
  onClose,
}: {
  data: ComptaOverview;
  lineType: string | null;
  onClose: () => void;
}) {
  const t = useTranslations("admin.money.Compta.method");
  const f = useComptaFormat();
  const remove = useProjectMutation(api.compta.removeLineRule);
  const [busy, setBusy] = useState(false);
  const affected = lineType ? exportedMonthsFor(data, lineType) : [];
  async function confirm() {
    if (!lineType) return;
    setBusy(true);
    try {
      await remove({ lineType });
      toast.success(t("removed"));
      onClose();
    } catch (e) {
      toast.error(convexErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AlertDialog open={lineType !== null} onOpenChange={(o) => !o && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("removeTitle", { lineType: lineType ?? "" })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("removeBody")}
            {affected.length > 0
              ? ` ${t("removeExported", { months: affected.map((m) => f.month(m)).join(", ") })}`
              : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("removeCancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            onClick={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            {t("removeConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Mois DÉJÀ EXPORTÉS où un type de ligne a des lignes : une règle posée ou
 * retirée changerait ce qui a été envoyé au comptable.
 */
export function exportedMonthsFor(data: ComptaOverview, lineType: string): string[] {
  const exported = new Set(data.exports.map((e) => e.month));
  const months =
    data.unclassified.find((u) => u.lineType === lineType)?.months ??
    data.rules.find((r) => r.lineType === lineType)?.months ??
    [];
  return months.filter((m) => exported.has(m));
}
