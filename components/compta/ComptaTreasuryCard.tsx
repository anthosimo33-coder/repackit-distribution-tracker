"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  CheckCircle2Icon,
  HourglassIcon,
  InfoIcon,
  LandmarkIcon,
  PiggyBankIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  UsersIcon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { convexErrorMessage } from "@/lib/convex-error";
import { cn } from "@/lib/utils";
import { useComptaFormat, type ComptaFormat } from "./compta-format";
import { DIALOG_JV, LABEL, ROW_ICON, UNIT } from "./compta-ui";

type Treasury = FunctionReturnType<typeof api.compta.getComptaTreasury>;
type Account = Treasury["accounts"][number];

const NEW = "__new__";
const parseAmount = (s: string) => Number(s.replace(/\s/g, "").replace(",", "."));
const pct = (part: number, whole: number) => `${Math.max(0, Math.min(100, (part / whole) * 100))}%`;

/**
 * TRÉSORERIE — ce qui est disponible aujourd'hui : Whop (calculé depuis le grand
 * livre) + les comptes dont on RELÈVE le solde − l'argent mis de côté − ce qui
 * est dû aux créatrices. Jarvia ne lit aucune banque : un relevé vieillit, et le
 * bloc le dit ; les parts ventilées comme dépensées en sont déjà retirées.
 */
export function ComptaTreasuryCard() {
  const t = useTranslations("admin.money.Compta.treasury");
  const f = useComptaFormat();
  const router = useRouter();
  const projectPath = useProjectPath();
  const data = useProjectQuery(api.compta.getComptaTreasury, {});
  const [reading, setReading] = useState<{ accountId: string } | null>(null);
  const [provision, setProvision] = useState(false);
  const [now] = useState(() => Date.now());
  const cur = data?.currency ?? null;

  if (data === undefined) {
    return (
      <article className="card">
        <Skeleton className="h-56 rounded-[20px]" />
      </article>
    );
  }
  const whop = data.whop.total ?? 0;
  const accountsSum = data.accounts.reduce((s, a) => s + (a.counted ? (a.estimated ?? 0) : 0), 0);
  const setAside = data.setAside.remaining ?? 0;
  const due = data.creatorsDue.converted ?? 0;
  // La barre ne mesure que de l'argent PRÉSENT : un solde négatif (Whop débiteur,
  // découvert) n'y a pas de place, et sans rien de positif elle disparaît. Le
  // réservé (mis de côté, puis dû aux créatrices) se prend sur les comptes
  // d'abord, sur Whop ensuite.
  const onWhop = Math.max(whop, 0);
  const onAccounts = Math.max(accountsSum, 0);
  const barTotal = onWhop + onAccounts;
  const asideBar = Math.min(setAside, barTotal);
  const dueBar = Math.min(Math.max(due, 0), barTotal - asideBar);
  const reservedBar = asideBar + dueBar;
  const segments = [
    { k: "w", w: Math.max(onWhop - Math.max(reservedBar - onAccounts, 0), 0) },
    { k: "a", w: Math.max(onAccounts - reservedBar, 0) },
    { k: "s", w: asideBar },
    { k: "d", w: dueBar },
  ].filter((x) => x.w > 0);

  return (
    <article className="card" data-testid="compta-treasury">
      <div className="ch">
        <h2 className="cti">{t("title")}</h2>
        <div className="ca">
          <button
            type="button"
            className="sp go jv-argent-c-b jv-argent-c-spi"
            onClick={() => setReading({ accountId: data.accounts[0]?._id ?? NEW })}
          >
            <RefreshCwIcon className="i s" />
            {t("readBalance")}
          </button>
        </div>
      </div>
      <p className="jv-argent-c-sub">{t("subtitle")}</p>

      <div className="jv-argent-c-two">
        <div className="jv-argent-c-trel">
          <div className="kl">
            <span className="mut jv-argent-c-small">{t("available")}</span>
            <div className="big m" data-testid="compta-treasury-available">
              {data.available === null ? "—" : f.money(data.available, cur)}
            </div>
            <span className="mut jv-argent-c-small">
              {data.inCash === null
                ? t("noRate")
                : t("inCash", { cash: f.money(data.inCash, cur), aside: f.money(setAside, cur), due: f.money(due, cur) })}
            </span>
          </div>
          {barTotal > 0 && (
            <div className="jv-argent-c-stack" aria-hidden>
              {segments.map((x) => (
                <span key={x.k} className={x.k} style={{ width: pct(x.w, barTotal) }} />
              ))}
            </div>
          )}
          <div className="lg jv-argent-c-lgcol">
            <span>
              <i className="jv-argent-c-kw" />
              {t("legendWhop")}
            </span>
            <span>
              <i className="jv-argent-c-ka" />
              {t("legendAccounts")}
            </span>
            <span>
              <i className="jv-argent-c-ks" />
              {t("legendAside")}
            </span>
            <span>
              <i className="jv-argent-c-kd" />
              {t("legendDue")}
            </span>
          </div>
          {data.staleCount > 0 && (
            <p className="st w jv-argent-c-stw" data-testid="compta-treasury-stale">
              <AlertTriangleIcon className="i" />
              <span>{t("staleWarning", { count: data.staleCount, days: data.staleDays })}</span>
            </p>
          )}
          {data.accounts.length === 0 && (
            <p className="jv-argent-c-note">
              <InfoIcon className="i s" />
              <span>{t("noAccount")}</span>
            </p>
          )}
        </div>

        <div className="lst jv-argent-c-rows">
          <Row
            icon={<WalletIcon className="i s" />}
            tone="v"
            title={t("whop")}
            amount={data.whop.total === null ? "—" : f.money(data.whop.total, cur)}
            meta={
              <span className="pos inline-flex items-center gap-1">
                <CheckCircle2Icon className="size-3.5" aria-hidden />
                {data.whop.lastSyncAt === null ? t("whopNever") : t("whopLive", { ago: f.ago(data.whop.lastSyncAt, now) })}
              </span>
            }
          >
            <div className="jv-argent-c-cur">
              {data.whop.byCurrency.map((b) => (
                <span key={b.currency} className="fc">
                  <b>{f.money(b.amount, b.currency)}</b>
                  {b.currency !== cur && b.converted !== null && <span>≈ {f.money(b.converted, cur)}</span>}
                </span>
              ))}
            </div>
            {data.whop.lastTransfer && (
              <p className="jv-argent-c-rowx">
                {t("lastTransfer", {
                  date: f.dayShort(data.whop.lastTransfer.day),
                  amount: f.money(data.whop.lastTransfer.amount, data.whop.lastTransfer.currency),
                })}
              </p>
            )}
          </Row>

          {data.accounts.map((a) => (
            <AccountRow key={a._id} a={a} cur={cur} f={f} onRead={() => setReading({ accountId: a._id })} />
          ))}

          <button type="button" onClick={() => setReading({ accountId: NEW })} className="jv-argent-c-add jv-argent-c-b">
            <span className="jv-argent-c-ic">
              <PlusIcon className="i s" />
            </span>
            {t("addAccount")}
          </button>

          <Row
            icon={<PiggyBankIcon className="i s" />}
            title={t("aside")}
            amount={data.setAside.remaining === null ? "—" : f.signed(-data.setAside.remaining, cur)}
            meta={
              data.setAside.provisioned === null
                ? t("noRate")
                : t("asideMeta", {
                    provisioned: f.money(data.setAside.provisioned, cur),
                    used: f.money(data.setAside.used, cur),
                  })
            }
            action={
              <button type="button" className="sp jv-argent-c-b" onClick={() => setProvision(true)}>
                {t("markPaid")}
              </button>
            }
            testId="compta-treasury-aside"
          />

          <Row
            icon={<UsersIcon className="i s" />}
            title={t("due")}
            amount={data.creatorsDue.converted === null ? "—" : f.signed(-data.creatorsDue.converted, cur)}
            meta={
              data.creatorsDue.converted === null
                ? t("noRate")
                : data.creatorsDue.byCurrency.length === 0
                  ? t("dueNone")
                  : t("dueMeta", {
                      list: data.creatorsDue.byCurrency.map((d) => f.money(d.amount, d.currency)).join(" + "),
                    })
            }
            action={
              <button
                type="button"
                className="sp jv-argent-c-b jv-argent-c-spi"
                onClick={() => router.push(projectPath("/paiements"))}
              >
                {t("dueLink")}
                <ArrowUpRightIcon className="i s" />
              </button>
            }
            testId="compta-treasury-creators-due"
          />
        </div>
      </div>

      <div className="foot jv-argent-c-tfoot">
        <p className="jv-argent-c-fnote">
          <InfoIcon className="i s" />
          <span>{t("footnote")}</span>
        </p>
        {data.toRecover !== null && data.toRecover > 0 && (
          <p className="jv-argent-c-recov">
            <HourglassIcon className="i s" />
            <span>{t("toRecover", { amount: f.money(data.toRecover, cur) })}</span>
          </p>
        )}
      </div>

      <Dialog open={reading !== null} onOpenChange={(o) => !o && setReading(null)}>
        {reading && (
          <ReadingForm key={reading.accountId} data={data} initial={reading.accountId} onClose={() => setReading(null)} />
        )}
      </Dialog>
      <Dialog open={provision} onOpenChange={(o) => !o && setProvision(false)}>
        {provision && <ProvisionForm data={data} onClose={() => setProvision(false)} />}
      </Dialog>
    </article>
  );
}

function Row({
  icon,
  tone,
  title,
  amount,
  meta,
  action,
  muted,
  testId,
  children,
}: {
  icon: React.ReactNode;
  tone?: "v" | "w";
  title: string;
  amount: React.ReactNode;
  meta: React.ReactNode;
  action?: React.ReactNode;
  muted?: boolean;
  testId?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cn("jv-argent-c-row", muted && "is-muted")} data-testid={testId}>
      <span className={cn("jv-argent-c-ic", tone)}>{icon}</span>
      <div className="txm">
        <span className="n">{title}</span>
        <span className="s jv-argent-c-wrap">{meta}</span>
        {children}
      </div>
      <span className="jv-argent-c-amt">{amount}</span>
      {action ? <span className="jv-argent-c-act">{action}</span> : null}
    </div>
  );
}

function AccountRow({ a, cur, f, onRead }: { a: Account; cur: string | null; f: ComptaFormat; onRead: () => void }) {
  const t = useTranslations("admin.money.Compta.treasury");
  const read = (
    <button type="button" className="sp jv-argent-c-b" onClick={onRead} aria-label={t("readAccount", { name: a.name })}>
      {t("read")}
    </button>
  );
  if (a.reading === null) {
    return (
      <Row
        icon={<LandmarkIcon className="i s" />}
        title={a.name}
        amount={<span className="mut3 jv-argent-c-never">{t("neverRead")}</span>}
        meta={t("neverReadMeta")}
        action={read}
        muted
        testId={`compta-account-${a.name}`}
      />
    );
  }
  return (
    <Row
      icon={<LandmarkIcon className="i s" />}
      tone={a.stale ? "w" : undefined}
      title={a.name}
      amount={a.estimated === null ? "—" : f.money(a.estimated, cur)}
      meta={
        <span className={cn("inline-flex items-center gap-1", a.stale && "jv-argent-c-wtx")}>
          {a.stale && <AlertTriangleIcon className="size-3.5" aria-hidden />}
          {t("readOn", { date: f.dayShort(a.reading.day), days: a.ageDays ?? 0 })}
        </span>
      }
      action={read}
      testId={`compta-account-${a.name}`}
    >
      <p className="jv-argent-c-rowx">
        {t("readingPlus", {
          reading: f.money(a.reading.amount, a.currency),
          arrived: a.arrived === null ? "—" : f.money(a.arrived, cur),
          spent: a.spent === null ? "—" : f.money(a.spent, cur),
        })}
        {a.destinations.length > 0 ? (
          <span className="mut3"> · {t("receives", { list: a.destinations.join(", ") })}</span>
        ) : (
          <span className="mut3"> · {t("noDestination")}</span>
        )}
      </p>
    </Row>
  );
}

// ─── Fenêtre « Relever un solde » ───────────────────────────────────────────

function ReadingForm({ data, initial, onClose }: { data: Treasury; initial: string; onClose: () => void }) {
  const t = useTranslations("admin.money.Compta.treasury");
  const f = useComptaFormat();
  const save = useProjectMutation(api.compta.saveAccountReading);
  const removeReading = useProjectMutation(api.compta.deleteAccountReading);
  const removeAccount = useProjectMutation(api.compta.deleteComptaAccount);
  const [accountId, setAccountId] = useState(initial);
  const account = data.accounts.find((a) => a._id === accountId) ?? null;
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState(data.currency ?? data.currencies[0] ?? "eur");
  const [day, setDay] = useState(data.today);
  const [amount, setAmount] = useState("");
  const [destinations, setDestinations] = useState<string[]>(account?.destinations ?? []);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const value = parseAmount(amount);
  const invalid =
    amount.trim() === "" || !Number.isFinite(value) || day === "" || day > data.today || (account === null && name.trim() === "");

  function pick(id: string) {
    setAccountId(id);
    setDestinations(data.accounts.find((a) => a._id === id)?.destinations ?? []);
    setConfirmDelete(false);
  }

  async function run(fn: () => Promise<unknown>, ok: string, close = true) {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      if (close) onClose();
    } catch (e) {
      toast.error(convexErrorMessage(e, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  const accountCurrency = account?.currency ?? currency;
  return (
    <DialogContent className={cn(DIALOG_JV, "sm:max-w-lg")} initialFocus={false}>
      <DialogHeader>
        <DialogTitle>{t("readTitle")}</DialogTitle>
        <DialogDescription>{t("readDescription")}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-3">
        <div className="space-y-1.5">
          <Label className={LABEL}>{t("account")}</Label>
          <Select
            value={accountId}
            onValueChange={(v) => v !== null && pick(v)}
            items={{ ...Object.fromEntries(data.accounts.map((a) => [a._id, a.name])), [NEW]: t("newAccount") }}
          >
            <SelectTrigger className="w-full" aria-label={t("account")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false}>
              {data.accounts.map((a) => (
                <SelectItem key={a._id} value={a._id}>
                  {a.name}
                </SelectItem>
              ))}
              <SelectItem value={NEW}>{t("newAccount")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {account === null && (
          <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
            <div className="space-y-1.5">
              <Label className={LABEL}>{t("accountName")}</Label>
              <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={t("accountNamePlaceholder")} aria-label={t("accountName")} />
            </div>
            <div className="space-y-1.5">
              <Label className={LABEL}>{t("currency")}</Label>
              <Select
                value={currency}
                onValueChange={(v) => v !== null && setCurrency(v)}
                items={Object.fromEntries(data.currencies.map((c) => [c, c.toUpperCase()]))}
              >
                <SelectTrigger className="w-full" aria-label={t("currency")}>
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
        )}
        <div className="grid grid-cols-[10rem_minmax(0,1fr)] gap-2">
          <div className="space-y-1.5">
            <Label className={LABEL}>{t("day")}</Label>
            <Input type="date" value={day} max={data.today} onChange={(e) => setDay(e.target.value)} aria-label={t("day")} />
          </div>
          <div className="space-y-1.5">
            <Label className={LABEL}>{t("balance")}</Label>
            <div className="relative">
              <Input
                value={amount}
                inputMode="decimal"
                onChange={(e) => setAmount(e.target.value)}
                className="pr-11 text-right tabular-nums"
                aria-label={t("balance")}
              />
              <span className={UNIT}>
                {accountCurrency}
              </span>
            </div>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label className={LABEL}>{t("destinations")}</Label>
          {data.destinations.length === 0 ? (
            <p className="mut3 text-[13px]">{t("noWhopDestination")}</p>
          ) : (
            <div className="jv-argent-c-box grid gap-2 p-3 text-[14px] sm:grid-cols-2">
              {data.destinations.map((d) => {
                const taken = d.accountId !== null && d.accountId !== accountId;
                const owner = taken ? data.accounts.find((a) => a._id === d.accountId)?.name : null;
                return (
                  <label key={d.name} className={cn("flex items-center gap-2", taken && "opacity-50")}>
                    <Checkbox
                      checked={destinations.includes(d.name)}
                      disabled={taken}
                      onCheckedChange={(c) =>
                        setDestinations((ds) => (c ? [...ds, d.name] : ds.filter((x) => x !== d.name)))
                      }
                      aria-label={d.name}
                    />
                    <span className="min-w-0 truncate">{d.name}</span>
                    <span className="mut3 shrink-0 text-[12px]">
                      {owner ? t("takenBy", { name: owner }) : t("transfersCount", { count: d.count })}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
          <p className="mut3 text-[12.5px] leading-snug">{t("destinationsHint")}</p>
        </div>
        {account !== null && account.history.length > 0 && (
          <div className="space-y-1">
            <Label className={LABEL}>{t("history")}</Label>
            <ul className="jv-argent-c-box jv-argent-c-dl text-[13.5px]">
              {account.history.map((h) => (
                <li key={h._id} className="flex items-center justify-between gap-2 px-3 py-1.5">
                  <span className="mut">{f.day(h.day)}</span>
                  <span className="ml-auto font-medium">{f.money(h.amount, account.currency)}</span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("deleteReading", { date: f.day(h.day) })}
                    disabled={busy}
                    onClick={() => run(() => removeReading({ readingId: h._id as Id<"comptaAccountReadings"> }), t("readingDeleted"), false)}
                  >
                    <XIcon className={cn("size-3.5", ROW_ICON)} />
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <DialogFooter>
        {account !== null &&
          (confirmDelete ? (
            <Button
              variant="destructive"
              className="mr-auto"
              disabled={busy}
              onClick={() => run(() => removeAccount({ accountId: account._id }), t("accountDeleted"))}
            >
              <Trash2Icon className="size-3.5" />
              {t("deleteAccountConfirm", { name: account.name })}
            </Button>
          ) : (
            <Button variant="outline" className="mr-auto text-[color:var(--jv-tx2)]" disabled={busy} onClick={() => setConfirmDelete(true)}>
              <Trash2Icon className="size-3.5" />
              {t("deleteAccount")}
            </Button>
          ))}
        <Button variant="outline" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button
          disabled={invalid || busy}
          data-testid="compta-reading-save"
          onClick={() =>
            run(
              () =>
                save({
                  ...(account !== null ? { accountId: account._id } : { newAccount: { name: name.trim(), currency } }),
                  destinations,
                  day,
                  amount: value,
                }),
              t("readingSaved"),
            )
          }
        >
          {t("saveReading")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

// ─── Fenêtre « Marquer payé » (mis de côté) ─────────────────────────────────

function ProvisionForm({ data, onClose }: { data: Treasury; onClose: () => void }) {
  const t = useTranslations("admin.money.Compta.treasury");
  const f = useComptaFormat();
  const record = useProjectMutation(api.compta.recordProvisionUse);
  const remove = useProjectMutation(api.compta.deleteProvisionUse);
  const cur = data.currency;
  const [day, setDay] = useState(data.today);
  const [amount, setAmount] = useState(
    data.setAside.remaining !== null && data.setAside.remaining > 0
      ? data.setAside.remaining.toFixed(2).replace(".", ",")
      : "",
  );
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const value = parseAmount(amount);
  const invalid = !(value > 0) || day === "" || day > data.today;

  async function run(fn: () => Promise<unknown>, ok: string, close = true) {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
      if (close) onClose();
    } catch (e) {
      toast.error(convexErrorMessage(e, t("failed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogContent className={cn(DIALOG_JV, "sm:max-w-md")} initialFocus={false}>
      <DialogHeader>
        <DialogTitle>{t("paidTitle")}</DialogTitle>
        <DialogDescription>
          {t("paidDescription", { amount: data.setAside.remaining === null ? "—" : f.money(data.setAside.remaining, cur) })}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3">
        <div className="grid grid-cols-[10rem_minmax(0,1fr)] gap-2">
          <div className="space-y-1.5">
            <Label className={LABEL}>{t("paidDay")}</Label>
            <Input type="date" value={day} max={data.today} onChange={(e) => setDay(e.target.value)} aria-label={t("paidDay")} />
          </div>
          <div className="space-y-1.5">
            <Label className={LABEL}>{t("paidAmount")}</Label>
            <div className="relative">
              <Input
                value={amount}
                inputMode="decimal"
                onChange={(e) => setAmount(e.target.value)}
                className="pr-11 text-right tabular-nums"
                aria-label={t("paidAmount")}
              />
              <span className={UNIT}>
                {cur}
              </span>
            </div>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label className={LABEL}>{t("paidNote")}</Label>
          <Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder={t("paidNotePlaceholder")} aria-label={t("paidNote")} />
        </div>
        {data.setAside.uses.length > 0 && (
          <div className="space-y-1">
            <Label className={LABEL}>{t("paidHistory")}</Label>
            <ul className="jv-argent-c-box jv-argent-c-dl text-[13.5px]">
              {data.setAside.uses.map((u) => (
                <li key={u._id} className="flex items-center gap-2 px-3 py-1.5">
                  <span className="mut">{f.day(u.day)}</span>
                  <span className="mut min-w-0 truncate">{u.note ?? ""}</span>
                  <span className="ml-auto font-medium">{f.money(u.amount, u.currency)}</span>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("deletePaid", { date: f.day(u.day) })}
                    disabled={busy}
                    onClick={() => run(() => remove({ useId: u._id }), t("paidDeleted"), false)}
                  >
                    <XIcon className={cn("size-3.5", ROW_ICON)} />
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button
          disabled={invalid || busy}
          data-testid="compta-provision-save"
          onClick={() =>
            run(() => record({ day, amount: value, ...(note.trim() ? { note: note.trim() } : {}) }), t("paidSaved"))
          }
        >
          {t("markPaid")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
