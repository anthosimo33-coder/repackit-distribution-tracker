"use client";

import { Fragment, useState } from "react";
import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClockIcon,
  CornerDownRightIcon,
  InfoIcon,
  LandmarkIcon,
  Link2Icon,
  MessageSquareTextIcon,
  PlusIcon,
  SplitIcon,
  Trash2Icon,
  Undo2Icon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  CHARGE_CATEGORIES,
  TRANSFER_USAGES,
  isScanPaidLow,
  parisDayKey,
  scansSwap,
  type ScanSide,
  type ChargeCategory,
  type TransferUsage,
} from "@/convex/comptaMath";
import { convexErrorMessage } from "@/lib/convex-error";
import { cn } from "@/lib/utils";
import { useComptaFormat, type ComptaFormat } from "./compta-format";
import { partnerColor } from "./ComptaPartnersCard";
import { COMPTA_SP, DIALOG_JV, ROW_ICON, UNIT } from "./compta-ui";

type TransfersData = FunctionReturnType<typeof api.compta.listComptaTransfers>;
type Transfer = TransfersData["transfers"][number];

/** Étiquette d'usage : violet pour l'argent qui sort de l'activité, ambre pour l'argent bloqué, gris sinon. */
const USAGE_BADGE: Record<TransferUsage, string> = {
  pay: "tg v",
  creators: "tg jv-argent-c-tgn",
  provision: "tg jv-argent-c-tgn",
  business: "tg v",
  recover: "tg a",
  other: "tg jv-argent-c-tgn",
};
/** Segment de la barre de ventilation : un violet par usage (ordre catégoriel), l'ambre pour « à récupérer ». */
const USAGE_BAR: Record<TransferUsage, string> = {
  pay: "jv-argent-c-u1",
  creators: "jv-argent-c-u2",
  provision: "jv-argent-c-u3",
  business: "jv-argent-c-u0",
  recover: "jv-argent-c-uw",
  other: "jv-argent-c-u4",
};

/** Statut Whop d'un retrait réussi ou en cours (un échec est signalé par `failed`). */
function pendingStatus(s: string | null): boolean {
  return s !== null && !/(complete|paid|succeed|settled|deposited)/i.test(s);
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * VIREMENTS WHOP → BANQUE d'un mois. Ils viennent du grand livre : on ne les
 * saisit pas, on dit à quoi ils ont servi — en une fois, ou VENTILÉS en
 * plusieurs parts. Seule une part « comptée en charge » entre au résultat. Un
 * retrait échoué (revenu sur Whop) est montré, jamais compté.
 */
export function ComptaTransfersCard({
  months,
  defaultMonth,
}: {
  months: string[];
  defaultMonth: string;
}) {
  const t = useTranslations("admin.money.Compta.transfers");
  const tu = useTranslations("admin.money.Compta.usages");
  const tc = useTranslations("admin.money.Compta.categories");
  const f = useComptaFormat();
  const [month, setMonth] = useState(defaultMonth);
  const [edit, setEdit] = useState<Transfer | null>(null);
  const data = useProjectQuery(api.compta.listComptaTransfers, { month });
  const options = months.includes(month) ? months : [...months, month].sort();
  const list = data?.transfers ?? [];
  const cur = data?.currency ?? null;

  const ok = list.filter((x) => !x.failed);
  const failed = list.filter((x) => x.failed);
  const sansMotif = ok.filter((x) => x.parts.length === 0);
  const total = ok.every((x) => x.converted !== null)
    ? round2(ok.reduce((s, x) => s + (x.converted ?? 0), 0))
    : null;
  const byUsage = new Map<TransferUsage, number>();
  let counted = 0;
  let unexplained = 0;
  for (const x of ok) {
    let explained = 0;
    for (const p of x.parts) {
      byUsage.set(p.usage, (byUsage.get(p.usage) ?? 0) + (p.converted ?? 0));
      if (p.countedAs) counted += p.converted ?? 0;
      explained += p.converted ?? 0;
    }
    unexplained += Math.max(0, (x.converted ?? 0) - explained);
  }
  const foreign = ok.filter((x) => x.currency !== cur);

  return (
    <article className="card" data-testid="compta-transfers">
      <div className="ch">
        <h2 className="cti jv-argent-c-ctiw">
          {t("title")}
          {sansMotif.length > 0 && <span className="tg a">{t("noMotifBadge", { count: sansMotif.length })}</span>}
        </h2>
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
        </div>
      </div>
      <p className="jv-argent-c-sub">{t("subtitle")}</p>
      {data === undefined ? (
        <Skeleton className="h-24 rounded-[20px]" />
      ) : list.length === 0 ? (
        <p className="jv-argent-c-none">{t("none")}</p>
      ) : (
        <div className="tw">
          <table className="tb jv-argent-c-tt">
            <thead>
              <tr>
                <th>{t("date")}</th>
                <th className="nu">{t("amount")}</th>
                <th>{t("to")}</th>
                <th>{t("status")}</th>
                <th>{t("usage")}</th>
                <th>{t("note")}</th>
                <th className="w-12" />
              </tr>
            </thead>
            <tbody>
              {list.map((x) => (
                <TransferRows key={x._id} x={x} cur={cur} f={f} onEdit={() => setEdit(x)} />
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td className="mut font-normal">{t("received", { count: ok.length })}</td>
                <td className="nu" data-testid="compta-transfers-total">
                  {total === null ? "—" : f.money(total, cur)}
                </td>
                <td colSpan={5} className="jv-argent-c-tsum">
                  {[...byUsage.entries()]
                    .map(([u, v]) =>
                      u === "business" && counted > 0
                        ? `${tu(u)} ${f.money(round2(v), cur)} (${t("countedOf", { amount: f.money(round2(counted), cur) })})`
                        : `${tu(u)} ${f.money(round2(v), cur)}`,
                    )
                    .join(" · ")}
                  {unexplained > 0.005 && (
                    <span className="jv-argent-c-wtx">
                      {byUsage.size > 0 ? " · " : ""}
                      {t("withoutMotif", { amount: f.money(round2(unexplained), cur) })}
                    </span>
                  )}
                  {(failed.length > 0 || foreign.length > 0) && (
                    <span className="mut3 block">
                      {[
                        failed.length > 0
                          ? t("failedNote", {
                              count: failed.length,
                              list: failed.map((x) => f.money(x.amount, x.currency)).join(" · "),
                            })
                          : null,
                        foreign.length > 0
                          ? t("convertedNote", {
                              list: foreign.map((x) => f.money(x.amount, x.currency)).join(" · "),
                            })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <Dialog open={edit !== null} onOpenChange={(o) => !o && setEdit(null)}>
        {edit && (
          <VentilationForm
            key={edit._id}
            transfer={edit}
            month={month}
            categoryLabel={(c) => tc(c)}
            onClose={() => setEdit(null)}
          />
        )}
      </Dialog>
    </article>
  );
}

function TransferRows({
  x,
  cur,
  f,
  onEdit,
}: {
  x: Transfer;
  cur: string | null;
  f: ComptaFormat;
  onEdit: () => void;
}) {
  const t = useTranslations("admin.money.Compta.transfers");
  const tu = useTranslations("admin.money.Compta.usages");
  const tc = useTranslations("admin.money.Compta.categories");
  const whole = x.parts.length === 1 && Math.abs(x.parts[0].amount - x.amount) < 0.005;
  const split = x.parts.length > 0 && !whole;
  const remaining = round2(x.amount - x.parts.reduce((s, p) => s + p.amount, 0));
  const single = whole ? x.parts[0] : null;
  return (
    <Fragment>
      <tr
        className={cn("jv-argent-c-trow", x.failed && "is-failed", split && "is-split")}
        data-testid={`compta-transfer-${x.sourceId ?? x._id}`}
      >
        <td className={x.failed ? "mut3" : "mut"}>{f.day(x.day)}</td>
        <td className="nu">
          <span className={cn("font-semibold", x.failed && "jv-argent-c-strike")}>{f.money(x.amount, x.currency)}</span>
          {!x.failed && x.currency !== cur && x.converted !== null && (
            <span className="mut3 block text-[12.5px] font-normal">≈ {f.money(x.converted, cur)}</span>
          )}
        </td>
        <td className={x.failed ? "mut3" : "mut"}>
          <span className="inline-flex items-center gap-1.5">
            <LandmarkIcon className="mut3 size-3.5" aria-hidden />
            {x.destination ?? t("bank")}
          </span>
          {x.sourceId && <code className="jv-argent-c-code jv-argent-c-src">{x.sourceId}</code>}
        </td>
        <td>
          {x.failed ? (
            <span className="st r jv-argent-c-stsm">
              <XCircleIcon className="i" />
              {t("statusFailed")}
            </span>
          ) : pendingStatus(x.status) ? (
            <span className="st w jv-argent-c-stsm">
              <ClockIcon className="i" />
              {t("statusPending")}
            </span>
          ) : (
            <span className="st ok jv-argent-c-stsm">
              <i />
              {t("statusDone")}
            </span>
          )}
        </td>
        <td>
          {x.failed || x.parts.length === 0 ? (
            <span className="mut3">—</span>
          ) : split ? (
            <span className="tg v jv-argent-c-tgi">
              <SplitIcon className="size-3" aria-hidden />
              {t("ventilated", { count: x.parts.length })}
            </span>
          ) : (
            <span className={USAGE_BADGE[single!.usage]}>{tu(single!.usage)}</span>
          )}
        </td>
        <td className="jv-argent-c-tnote">
          {x.failed ? (
            <span className="mut3 inline-flex items-center gap-1.5">
              <Undo2Icon className="size-3.5" aria-hidden />
              {x.returnedDay ? t("returned", { date: f.dayShort(x.returnedDay) }) : t("returnedNoDate")}
            </span>
          ) : split ? (
            <span className="mut3">{t("detailBelow")}</span>
          ) : single ? (
            <span className="block">
              {single.note ?? <span className="mut3">—</span>}
              {single.countedAs && (
                <CountedBadge label={t("countedBadge", { category: tc(single.countedAs as ChargeCategory) })} />
              )}
              {x.annotatedAt !== null && (
                <span className="mut3 block text-[12.5px]">
                  {t("annotatedOn", { date: f.dayShort(parisDayKey(x.annotatedAt)) })}
                </span>
              )}
            </span>
          ) : (
            <button type="button" onClick={onEdit} className="jv-argent-c-link jv-argent-c-linki">
              <MessageSquareTextIcon className="size-3.5" aria-hidden />
              {t("annotate")}
            </button>
          )}
        </td>
        <td className="nu">
          {!x.failed && (
            <button type="button" className="ib jv-argent-c-ibx jv-argent-c-b" aria-label={t("ventilate")} onClick={onEdit}>
              <SplitIcon className="i s" />
            </button>
          )}
        </td>
      </tr>
      {split &&
        [...x.parts.map((p) => ({ kind: "part" as const, p })), ...(remaining > 0.005 ? [{ kind: "rest" as const }] : [])].map(
          (row) => (
            <tr
              key={row.kind === "part" ? row.p.id : "rest"}
              className="jv-argent-c-prt"
              data-testid={row.kind === "part" ? `compta-transfer-part-${row.p.id}` : undefined}
            >
              <td className="nu">
                <CornerDownRightIcon className="mut3 ml-auto size-3.5" aria-hidden />
              </td>
              <td className={cn("nu", row.kind === "rest" && "jv-argent-c-wtx")}>
                {f.money(row.kind === "part" ? row.p.amount : remaining, x.currency)}
              </td>
              <td colSpan={2} />
              <td>
                {row.kind === "part" ? (
                  <span className={USAGE_BADGE[row.p.usage]}>{tu(row.p.usage)}</span>
                ) : (
                  <span className="mut3">—</span>
                )}
              </td>
              <td className="jv-argent-c-tnote">
                {row.kind === "part" ? (
                  <>
                    <span>{row.p.note ?? <span className="mut3">—</span>}</span>
                    {row.p.countedAs && (
                      <CountedBadge label={t("countedBadge", { category: tc(row.p.countedAs as ChargeCategory) })} />
                    )}
                  </>
                ) : (
                  <span className="jv-argent-c-wtx">{t("remaining", { amount: f.money(remaining, x.currency) })}</span>
                )}
              </td>
              <td />
            </tr>
          ),
        )}
    </Fragment>
  );
}

function CountedBadge({ label }: { label: string }) {
  return (
    <span className="tg v jv-argent-c-tgi jv-argent-c-counted">
      <Link2Icon className="size-3" aria-hidden />
      {label}
    </span>
  );
}

// ─── Fenêtre « Ventiler le virement » ───────────────────────────────────────

type Draft = {
  id: string;
  amount: string;
  usage: TransferUsage | "";
  note: string;
  counted: boolean;
  category: ChargeCategory;
  /** Rémunération : l'associé qui l'a reçue. */
  partnerId: string | null;
};

const newId = () => `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const parseAmount = (s: string) => Number(s.replace(/\s/g, "").replace(",", "."));

function VentilationForm({
  transfer,
  month,
  categoryLabel,
  onClose,
}: {
  transfer: Transfer;
  month: string;
  categoryLabel: (c: ChargeCategory) => string;
  onClose: () => void;
}) {
  const t = useTranslations("admin.money.Compta.transfers");
  const tu = useTranslations("admin.money.Compta.usages");
  const f = useComptaFormat();
  const ventilate = useProjectMutation(api.compta.ventilateTransfer);
  const chargesData = useProjectQuery(api.compta.listComptaCharges, { month });
  const partners = useProjectQuery(api.compta.getComptaPartners, {})?.partners ?? [];
  const [busy, setBusy] = useState(false);
  const [parts, setParts] = useState<Draft[]>(() =>
    transfer.parts.length > 0
      ? transfer.parts.map((p) => ({
          id: p.id === "legacy" ? newId() : p.id,
          amount: p.amount.toFixed(2).replace(".", ","),
          usage: p.usage,
          note: p.note ?? "",
          counted: p.countedAs !== null,
          category: (p.countedAs as ChargeCategory | null) ?? "ads",
          partnerId: p.partnerId,
        }))
      : [
          {
            id: newId(),
            amount: transfer.amount.toFixed(2).replace(".", ","),
            usage: "",
            note: "",
            counted: false,
            category: "ads",
            partnerId: null,
          },
        ],
  );
  const cur = chargesData?.currency ?? null;
  const rate = chargesData?.rates[transfer.currency] ?? null;
  const total = transfer.amount;
  const amounts = parts.map((p) => parseAmount(p.amount));
  const done = round2(amounts.reduce((s, a) => s + (Number.isFinite(a) ? a : 0), 0));
  const left = round2(total - done);
  const monthLabel = f.month(month);
  const countedParts = parts
    .map((p, i) => ({ p, amount: amounts[i] }))
    .filter(({ p }) => p.usage === "business" && p.counted);
  const conv = (a: number) => (rate === null ? null : round2(a * rate));
  const invalid =
    parts.some((p, i) => !(amounts[i] > 0) || p.usage === "") ||
    countedParts.some(({ p }) => p.note.trim() === "") ||
    left < -0.005;

  const others = (chargesData?.charges ?? []).filter((c) => c.transferLineId !== transfer._id);
  // Scans du mois sans ce virement, puis avec ses parts comptées en Scans : un
  // paiement compté REMPLACE l'estimation — l'écran montre de combien.
  const scanEstimate = chargesData?.scanEstimate ?? null;
  const addedScans = countedParts.filter(({ p }) => p.category === "scans").map(({ amount }) => conv(amount));
  const swap =
    addedScans.length === 0
      ? null
      : scansSwap({
          estimate: scanEstimate,
          paid: others.filter((c) => c.category === "scans").map((c) => c.converted),
          added: addedScans,
        });
  const scanLow = swap !== null && swap.after.kind === "paid" && isScanPaidLow(swap.after.value, scanEstimate);
  const otherCounted = round2(
    countedParts.filter(({ p }) => p.category !== "scans").reduce((s, { amount }) => s + (conv(amount) ?? 0), 0),
  );
  const sideLabel = (side: ScanSide) =>
    side.kind === "none"
      ? t("scanSideNone")
      : side.value === null
        ? "—"
        : side.kind === "estimate"
          ? t("scanSideEstimate", { amount: f.money(side.value, cur) })
          : t("scanSidePaid", { amount: f.money(side.value, cur) });
  const similar = (p: Draft, amount: number) =>
    others.find(
      (c) =>
        (c.category === p.category && c.currency === transfer.currency && Math.abs(c.amount - amount) < 0.01) ||
        (p.note.trim() !== "" && c.label.trim().toLowerCase() === p.note.trim().toLowerCase()),
    );

  const update = (i: number, patch: Partial<Draft>) =>
    setParts((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  async function save(clear = false) {
    setBusy(true);
    try {
      await ventilate({
        lineId: transfer._id,
        parts: clear
          ? []
          : parts.map((p, i) => ({
              id: p.id,
              amount: amounts[i],
              usage: p.usage,
              ...(p.note.trim() ? { note: p.note.trim() } : {}),
              ...(p.usage === "business" && p.counted ? { countedAs: p.category } : {}),
              ...(p.usage === "pay" && p.partnerId !== null ? { partnerId: p.partnerId } : {}),
            })),
      });
      toast.success(t("saved"));
      onClose();
    } catch (e) {
      toast.error(convexErrorMessage(e, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogContent className={cn(DIALOG_JV, "sm:max-w-3xl")} initialFocus={false}>
      <DialogHeader>
        <DialogTitle>{t("dialogTitle")}</DialogTitle>
        <DialogDescription>
          {t("dialogDescription", {
            amount: f.money(total, transfer.currency),
            destination: transfer.destination ?? t("bank"),
            date: f.day(transfer.day),
          })}
        </DialogDescription>
      </DialogHeader>
      <div className="jv-argent-c-note">
        <InfoIcon className="i s" />
        <span>{t("dialogIntro")}</span>
      </div>

      <div className="flex flex-col gap-2.5">
        <div className="mut3 grid grid-cols-[8rem_17rem_minmax(0,1fr)_2rem] gap-2 px-1 text-[12px] font-medium tracking-[.07em] uppercase max-sm:hidden">
          <span>{t("amount")}</span>
          <span>{t("usage")}</span>
          <span>{t("note")}</span>
          <span />
        </div>
        {parts.map((p, i) => {
          const isBusiness = p.usage === "business";
          const sim = isBusiness && p.counted && amounts[i] > 0 ? similar(p, amounts[i]) : undefined;
          return (
            <div
              key={p.id}
              className={cn("jv-argent-c-part", isBusiness && p.counted && "is-counted")}
              data-testid={`compta-part-${i}`}
            >
              <div className="jv-argent-c-partg">
                <div className="relative">
                  <Input
                    value={p.amount}
                    inputMode="decimal"
                    aria-label={t("amount")}
                    onChange={(e) => update(i, { amount: e.target.value })}
                    className="pr-11 text-right tabular-nums"
                  />
                  <span className={UNIT}>
                    {transfer.currency}
                  </span>
                </div>
                <Select
                  value={p.usage === "" ? null : p.usage}
                  onValueChange={(v) => v !== null && update(i, { usage: v as TransferUsage })}
                  items={Object.fromEntries(TRANSFER_USAGES.map((u) => [u, tu(u)]))}
                >
                  <SelectTrigger className="w-full" aria-label={t("usage")}>
                    <SelectValue placeholder={t("usage")} />
                  </SelectTrigger>
                  <SelectContent align="start" alignItemWithTrigger={false}>
                    {TRANSFER_USAGES.map((u) => (
                      <SelectItem key={u} value={u}>
                        {tu(u)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  value={p.note}
                  maxLength={500}
                  aria-label={t("note")}
                  onChange={(e) => update(i, { note: e.target.value })}
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("removePart")}
                  disabled={parts.length === 1}
                  onClick={() => setParts((ps) => ps.filter((_, j) => j !== i))}
                >
                  <XIcon className={cn("size-3.5", ROW_ICON)} />
                </Button>
              </div>
              {p.usage === "pay" && (
                <div className="jv-argent-c-partx">
                  <span className="font-medium">{t("partner")}</span>
                  {partners.length > 0 ? (
                    <>
                      <Select
                        value={p.partnerId}
                        onValueChange={(v) => v !== null && update(i, { partnerId: v })}
                        items={Object.fromEntries(partners.map((x) => [x.id, x.name]))}
                      >
                        <SelectTrigger className="w-40" size="sm" aria-label={t("partner")}>
                          <SelectValue placeholder={t("partnerPlaceholder")} />
                        </SelectTrigger>
                        <SelectContent align="start" alignItemWithTrigger={false}>
                          {partners.map((x, k) => (
                            <SelectItem key={x.id} value={x.id}>
                              <span className="size-2 rounded-full" style={{ background: partnerColor(k) }} />
                              {x.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {p.partnerId === null && <span className="mut">{t("partnerHint")}</span>}
                    </>
                  ) : (
                    <span className="mut">{t("partnerNone")}</span>
                  )}
                </div>
              )}
              {p.usage === "recover" && (
                <p className="jv-argent-c-partx jv-argent-c-wtx">
                  {t("recoverHint")}
                </p>
              )}
              {isBusiness && (
                <div className="jv-argent-c-partx">
                  <label className="inline-flex items-center gap-2 font-medium">
                    <Switch
                      checked={p.counted}
                      onCheckedChange={(v) => update(i, { counted: v })}
                      aria-label={t("countIt")}
                    />
                    {t("countIt")}
                  </label>
                  {p.counted && (
                    <>
                      <Select
                        value={p.category}
                        onValueChange={(v) => v !== null && update(i, { category: v as ChargeCategory })}
                        items={Object.fromEntries(CHARGE_CATEGORIES.map((c) => [c, categoryLabel(c)]))}
                      >
                        <SelectTrigger className="w-40" size="sm" aria-label={t("countIt")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent align="start" alignItemWithTrigger={false}>
                          {CHARGE_CATEGORIES.map((c) => (
                            <SelectItem key={c} value={c}>
                              {categoryLabel(c)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {amounts[i] > 0 && (
                        <span className="mut">
                          {p.category === "scans"
                            ? t("effectScansHint", { month: monthLabel })
                            : t("effectLine", {
                                amount: f.money(conv(amounts[i]) ?? amounts[i], conv(amounts[i]) === null ? transfer.currency : cur),
                                month: monthLabel,
                              })}
                        </span>
                      )}
                      {p.note.trim() === "" ? (
                        <span className="jv-argent-c-wtx w-full">{t("noteRequired")}</span>
                      ) : sim ? (
                        <span className="jv-argent-c-wtx inline-flex w-full items-start gap-1.5">
                          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                          {t("similarFound", { label: sim.label, amount: f.money(sim.amount, sim.currency), month: monthLabel })}
                        </span>
                      ) : (
                        <span className="pos inline-flex w-full items-center gap-1.5">
                          <CheckCircle2Icon className="size-3.5" />
                          {t("similarNone", { month: monthLabel })}
                        </span>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <button
          type="button"
          className="sp jv-argent-c-b jv-argent-c-spi self-start"
          disabled={parts.length >= 20}
          onClick={() =>
            setParts((ps) => [
              ...ps,
              {
                id: newId(),
                amount: left > 0 ? left.toFixed(2).replace(".", ",") : "",
                usage: "",
                note: "",
                counted: false,
                category: "ads",
                partnerId: null,
              },
            ])
          }
        >
          <PlusIcon className="i s" />
          {t("addPart")}
        </button>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13.5px]">
          <span className="font-medium">
            {t("progress", { done: f.money(done, transfer.currency), total: f.money(total, transfer.currency) })}
          </span>
          {left < -0.005 ? (
            <span className="neg">{t("over", { amount: f.money(-left, transfer.currency) })}</span>
          ) : left > 0.005 ? (
            <span className="jv-argent-c-wtx">{t("remaining", { amount: f.money(left, transfer.currency) })}</span>
          ) : (
            <span className="pos inline-flex items-center gap-1.5">
              <CheckCircle2Icon className="size-3.5" />
              {t("allDone")}
            </span>
          )}
        </div>
        <div className="jv-argent-c-vbar">
          {parts.map((p, i) =>
            amounts[i] > 0 ? (
              <div
                key={p.id}
                className={p.usage === "" ? "jv-argent-c-u4" : USAGE_BAR[p.usage]}
                style={{ width: `${Math.min(100, (amounts[i] / total) * 100)}%` }}
              />
            ) : null,
          )}
        </div>
        <p className="mut3 text-[12.5px] leading-snug">{t("neverCounted")}</p>
      </div>

      <div className="jv-argent-c-box px-4 py-3 text-[13.5px]" data-testid="compta-ventilation-effect">
        <div className="font-semibold">{t("effectTitle", { month: monthLabel })}</div>
        <ul className="mut mt-1.5 flex flex-col gap-1">
          {countedParts.length === 0 ? (
            <li>{t("effectNone")}</li>
          ) : (
            <>
              {countedParts.map(({ p, amount }) => (
                <li key={p.id}>
                  {p.category === "scans"
                    ? t("effectScans", { amount: f.money(conv(amount) ?? amount, conv(amount) === null ? transfer.currency : cur), label: p.note.trim() })
                    : t("effectOther", {
                        amount: f.money(conv(amount) ?? amount, conv(amount) === null ? transfer.currency : cur),
                        label: p.note.trim(),
                        category: categoryLabel(p.category),
                      })}
                </li>
              ))}
              {swap && (
                <li className="font-medium text-[color:var(--jv-tx)]" data-testid="compta-ventilation-scans">
                  {t("effectScansSwap", { before: sideLabel(swap.before), after: sideLabel(swap.after) })}
                </li>
              )}
              {scanLow && swap?.after.value !== null && scanEstimate !== null && (
                <li
                  className="jv-argent-c-wbox"
                  data-testid="compta-ventilation-scans-low"
                >
                  <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                  {t("effectScansLow", {
                    month: monthLabel,
                    amount: f.money(round2(scanEstimate - (swap?.after.value ?? 0)), cur),
                  })}
                </li>
              )}
              <li>
                {t("effectResult", {
                  amount: f.delta(-round2(otherCounted + (swap?.delta ?? 0)), cur),
                })}
              </li>
            </>
          )}
          <li className="mut3">{t("effectUnchanged")}</li>
        </ul>
      </div>

      <DialogFooter>
        {transfer.parts.length > 0 && (
          <Button variant="outline" className="mr-auto text-[color:var(--jv-tx2)]" disabled={busy} onClick={() => save(true)}>
            <Trash2Icon className="size-3.5" />
            {t("clear")}
          </Button>
        )}
        <Button variant="outline" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button onClick={() => save()} disabled={invalid || busy} data-testid="compta-ventilation-save">
          {t("save")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
