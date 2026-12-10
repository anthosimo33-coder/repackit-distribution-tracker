"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { CheckIcon, Link2Icon, PencilIcon, PlusIcon, RepeatIcon, Trash2Icon, XIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CHARGE_CATEGORIES, parisDayKey, type ChargeCategory } from "@/convex/comptaMath";
import { convexErrorMessage } from "@/lib/convex-error";
import { cn } from "@/lib/utils";
import { useComptaFormat } from "./compta-format";
import { COMPTA_SP, DIALOG_JV, LABEL } from "./compta-ui";

type ChargesData = FunctionReturnType<typeof api.compta.listComptaCharges>;
type Charge = ChargesData["charges"][number];

/** Étiquette de catégorie : neutre (le libellé suffit), violette pour les scans qui changent de colonne. */
const CATEGORY_BADGE: Record<ChargeCategory, string> = {
  hosting: "tg jv-argent-c-tgn",
  tools: "tg jv-argent-c-tgn",
  subscriptions: "tg jv-argent-c-tgn",
  ads: "tg jv-argent-c-tgn",
  scans: "tg v",
  other: "tg jv-argent-c-tgn",
};

type DialogState = { mode: "add" } | { mode: "edit"; charge: Charge };

/**
 * AUTRES CHARGES saisies à la main. Une charge « chaque mois » est PRÉVUE les
 * mois suivants (calculée, jamais écrite seule) : on la confirme, on la corrige,
 * ou on arrête la série.
 */
export function ComptaChargesCard({
  months,
  defaultMonth,
  currentMonth,
  neverSynced,
}: {
  months: string[];
  defaultMonth: string;
  currentMonth: string;
  /** Grand livre jamais lu : la devise de référence attend le premier import. */
  neverSynced: boolean;
}) {
  const t = useTranslations("admin.money.Compta.charges");
  const tc = useTranslations("admin.money.Compta.categories");
  const f = useComptaFormat();
  const [month, setMonth] = useState(defaultMonth);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const [toDelete, setToDelete] = useState<Charge | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [today] = useState(() => parisDayKey(Date.now()));
  const data = useProjectQuery(api.compta.listComptaCharges, { month });
  const confirmPlanned = useProjectMutation(api.compta.confirmPlannedCharge);
  const stopSeries = useProjectMutation(api.compta.stopChargeSeries);
  const options = [...new Set([...months, month, currentMonth])].sort();
  const cur = data?.currency ?? null;

  async function run(id: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(id);
    try {
      await fn();
      toast.success(ok);
    } catch (e) {
      toast.error(convexErrorMessage(e, t("failed")));
    } finally {
      setBusy(null);
    }
  }

  // Le total est celui des AUTRES CHARGES : un paiement au fournisseur des
  // scans est listé ici (c'est une charge), mais il compte dans la colonne Scans.
  const byCat = new Map<string, number>();
  let total = 0;
  let missing = false;
  for (const c of data?.charges ?? []) {
    if (c.converted === null) {
      if (c.category !== "scans") missing = true;
    } else {
      if (c.category !== "scans") total += c.converted;
      byCat.set(c.category, (byCat.get(c.category) ?? 0) + c.converted);
    }
  }

  return (
    <article className="card" data-testid="compta-charges">
      <div className="ch">
        <h2 className="cti">{t("title")}</h2>
        <div className="ca jv-argent-c-cawrap">
          <Select
            value={month}
            onValueChange={(v) => v !== null && setMonth(v)}
            items={Object.fromEntries(options.map((m) => [m, f.month(m)]))}
          >
            <SelectTrigger className={COMPTA_SP}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false}>
              {options.map((m) => (
                <SelectItem key={m} value={m}>
                  {f.month(m)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <button
            type="button"
            className="sp go jv-argent-c-b jv-argent-c-spi"
            onClick={() => setDialog({ mode: "add" })}
            disabled={cur === null}
          >
            <PlusIcon className="i s" />
            {t("add")}
          </button>
        </div>
      </div>
      <p className="jv-argent-c-sub">{t("subtitle")}</p>
      {data === undefined ? (
        <Skeleton className="h-24 rounded-[20px]" />
      ) : cur === null ? (
        <p className="jv-argent-c-none jv-argent-c-wtx" data-testid="compta-charges-no-currency">
          {neverSynced ? t("waitingImport") : t("noCurrency")}
        </p>
      ) : data.charges.length === 0 ? (
        <p className="jv-argent-c-none">{t("none")}</p>
      ) : (
        <div className="tw">
          <table className="tb jv-argent-c-tt">
            <thead>
              <tr>
                <th>{t("date")}</th>
                <th>{t("label")}</th>
                <th>{t("category")}</th>
                <th className="nu">{t("billed")}</th>
                <th className="nu">{t("converted", { currency: cur.toUpperCase() })}</th>
                <th>{t("recurrence")}</th>
                <th className="w-36" />
              </tr>
            </thead>
            <tbody>
              {data.charges.map((c) => (
                <tr
                  key={c.id}
                  className={cn("jv-argent-c-trow", c.planned && "is-failed")}
                  data-testid={`compta-charge-${c.label}`}
                >
                  <td className="mut">{f.day(c.day)}</td>
                  <td className="jv-argent-c-tnote font-medium">
                    {c.label}
                    {c.transferLineId !== null && (
                      <span className="tg jv-argent-c-tgn jv-argent-c-tgi jv-argent-c-counted">
                        <Link2Icon className="size-3" aria-hidden />
                        {t("linked", { date: f.dayShort(c.day) })}
                      </span>
                    )}
                    {c.planned && <span className="tg a jv-argent-c-counted">{t("planned")}</span>}
                  </td>
                  <td>
                    <span className={CATEGORY_BADGE[c.category as ChargeCategory] ?? CATEGORY_BADGE.other}>
                      {tc(c.category as ChargeCategory)}
                    </span>
                    {c.category === "scans" && <span className="mut3 ml-1.5 text-[12.5px]">{t("scanHint")}</span>}
                  </td>
                  <td className="nu mut">{f.money(c.amount, c.currency)}</td>
                  <td className="nu font-medium">
                    {c.converted === null ? <span className="jv-argent-c-wtx">{t("noRate")}</span> : f.money(c.converted, cur)}
                  </td>
                  <td>
                    {c.recurring ? (
                      <span className="mut inline-flex items-center gap-1.5 text-[13.5px]">
                        <RepeatIcon className="mut3 size-3.5" aria-hidden />
                        {t("monthly")}
                      </span>
                    ) : (
                      <span className="mut3 text-[13.5px]">{t("oneOff")}</span>
                    )}
                  </td>
                  <td className="nu">
                    {c.transferLineId !== null ? (
                      <span className="mut3 text-[13px]">{t("linkedEdit")}</span>
                    ) : c.planned ? (
                      <span className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          className="sp jv-argent-c-b jv-argent-c-spi"
                          disabled={busy === c.id}
                          onClick={() =>
                            run(c.id, () => confirmPlanned({ sourceId: c.sourceId, day: c.day }), t("confirmed"))
                          }
                        >
                          <CheckIcon className="size-3.5" aria-hidden />
                          {t("confirm")}
                        </button>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                className="ib jv-argent-c-ibx jv-argent-c-b"
                                aria-label={t("stop")}
                                disabled={busy === c.id}
                                onClick={() => run(c.id, () => stopSeries({ chargeId: c.sourceId }), t("stopped"))}
                              >
                                <XIcon className="i s" />
                              </button>
                            }
                          />
                          <TooltipContent>{t("stop")}</TooltipContent>
                        </Tooltip>
                      </span>
                    ) : (
                      <span className="inline-flex gap-1.5">
                        <button
                          type="button"
                          className="ib jv-argent-c-ibx jv-argent-c-b"
                          aria-label={t("edit")}
                          onClick={() => setDialog({ mode: "edit", charge: c })}
                        >
                          <PencilIcon className="i s" />
                        </button>
                        <button
                          type="button"
                          className="ib jv-argent-c-ibx jv-argent-c-b"
                          aria-label={t("delete")}
                          onClick={() => setToDelete(c)}
                        >
                          <Trash2Icon className="i s" />
                        </button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={4} className="jv-argent-c-tsum">
                  {[...byCat.entries()]
                    .map(([cat, v]) =>
                      cat === "scans"
                        ? `${tc("scans")} ${f.money(Math.round(v * 100) / 100, cur)} (${t("scanHint")})`
                        : `${tc(cat as ChargeCategory)} ${f.money(Math.round(v * 100) / 100, cur)}`,
                    )
                    .join(" · ")}
                </td>
                <td className="nu" data-testid="compta-charges-total">
                  {missing ? "—" : f.money(Math.round(total * 100) / 100, cur)}
                </td>
                <td colSpan={2} className="jv-argent-c-tsum">
                  {t("total", { month: f.month(month) })}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="foot">{t("footer")}</p>

      <Dialog open={dialog !== null} onOpenChange={(o) => !o && setDialog(null)}>
        {dialog && data && (
          <ChargeForm
            key={dialog.mode === "edit" ? dialog.charge.id : "add"}
            state={dialog}
            data={data}
            defaultDay={month === today.slice(0, 7) ? today : `${month}-01`}
            onClose={() => setDialog(null)}
          />
        )}
      </Dialog>

      <DeleteDialog charge={toDelete} onClose={() => setToDelete(null)} />
    </article>
  );
}

function ChargeForm({
  state,
  data,
  defaultDay,
  onClose,
}: {
  state: DialogState;
  data: ChargesData;
  defaultDay: string;
  onClose: () => void;
}) {
  const t = useTranslations("admin.money.Compta.charges");
  const tc = useTranslations("admin.money.Compta.categories");
  const f = useComptaFormat();
  const add = useProjectMutation(api.compta.addComptaCharge);
  const update = useProjectMutation(api.compta.updateComptaCharge);
  const edit = state.mode === "edit" ? state.charge : null;
  const [day, setDay] = useState(edit?.day ?? defaultDay);
  const [category, setCategory] = useState<string>(edit?.category ?? "hosting");
  const [label, setLabel] = useState(edit?.label ?? "");
  const [amount, setAmount] = useState(edit ? String(edit.amount).replace(".", ",") : "");
  const [currency, setCurrency] = useState(edit?.currency ?? data.currency ?? "");
  const [recurring, setRecurring] = useState(edit?.recurring ?? false);
  const [busy, setBusy] = useState(false);
  const value = Number(amount.replace(/\s/g, "").replace(",", "."));
  const rate = data.rates[currency] ?? null;
  const valid = /^\d\d\d\d-\d\d-\d\d$/.test(day) && label.trim() !== "" && value > 0 && rate !== null;

  async function save() {
    if (!valid) return;
    setBusy(true);
    try {
      const args = { day, label, category, amount: value, currency, recurring };
      if (edit?.chargeId) await update({ chargeId: edit.chargeId, ...args });
      else await add(args);
      toast.success(t("saved"));
      onClose();
    } catch (e) {
      toast.error(convexErrorMessage(e, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogContent className={cn(DIALOG_JV, "sm:max-w-md")} initialFocus={false}>
      <DialogHeader>
        <DialogTitle>{edit ? t("dialogEdit") : t("dialogAdd")}</DialogTitle>
        <DialogDescription>{t("dialogDescription")}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-3">
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label className={LABEL} htmlFor="compta-charge-day">
              {t("dateLabel")}
            </Label>
            <Input id="compta-charge-day" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className={LABEL}>{t("categoryLabel")}</Label>
            <Select
              value={category}
              onValueChange={(v) => v !== null && setCategory(v)}
              items={Object.fromEntries(CHARGE_CATEGORIES.map((c) => [c, tc(c)]))}
            >
              <SelectTrigger className="w-full" data-testid="compta-charge-category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start" alignItemWithTrigger={false}>
                {CHARGE_CATEGORIES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {tc(c)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label className={LABEL} htmlFor="compta-charge-label">
            {t("labelLabel")}
          </Label>
          <Input
            id="compta-charge-label"
            value={label}
            maxLength={120}
            placeholder={t("labelPlaceholder")}
            onChange={(e) => setLabel(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
          <div className="space-y-1.5">
            <Label className={LABEL} htmlFor="compta-charge-amount">
              {t("amountLabel")}
            </Label>
            <Input
              id="compta-charge-amount"
              inputMode="decimal"
              className="tabular-nums"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label className={LABEL}>{t("currencyLabel")}</Label>
            <Select
              value={currency}
              onValueChange={(v) => v !== null && setCurrency(v)}
              items={Object.fromEntries(data.currencies.map((c) => [c, c.toUpperCase()]))}
            >
              <SelectTrigger className="w-full" data-testid="compta-charge-currency">
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start" alignItemWithTrigger={false}>
                {data.currencies.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c.toUpperCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {rate !== null && rate !== 1 && value > 0 && (
          <p className="mut -mt-1 text-[13px]">
            {t("conversion", { amount: f.money(Math.round(value * rate * 100) / 100, data.currency), rate: f.rate(rate) })}
          </p>
        )}
        <label className="jv-argent-c-box flex items-start justify-between gap-3 px-4 py-3">
          <span>
            <span className="block text-[14.5px] font-medium">{t("monthlyLabel")}</span>
            <span className="mut block text-[13px]">{t("monthlyHint")}</span>
          </span>
          <Switch checked={recurring} onCheckedChange={setRecurring} />
        </label>
        <p className="mut3 text-[12.5px] leading-snug">{t("scanWarning")}</p>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button onClick={save} disabled={!valid || busy} data-testid="compta-charge-save">
          {edit ? t("save") : t("addAction")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function DeleteDialog({ charge, onClose }: { charge: Charge | null; onClose: () => void }) {
  const t = useTranslations("admin.money.Compta.charges");
  const remove = useProjectMutation(api.compta.deleteComptaCharge);
  const [busy, setBusy] = useState(false);
  async function confirm() {
    if (!charge?.chargeId) return;
    setBusy(true);
    try {
      await remove({ chargeId: charge.chargeId });
      toast.success(t("deleted"));
      onClose();
    } catch (e) {
      toast.error(convexErrorMessage(e, t("failed")));
    } finally {
      setBusy(false);
    }
  }
  return (
    <AlertDialog open={charge !== null} onOpenChange={(o) => !o && !busy && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("deleteTitle", { label: charge?.label ?? "" })}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("deleteBody")}
            {charge?.seriesTail ? ` ${t("deleteSeries")}` : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            {t("deleteConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
