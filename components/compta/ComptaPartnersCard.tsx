"use client";

import { Fragment, useState } from "react";
import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { CheckCircle2Icon, ChevronRightIcon, PencilIcon, PlusIcon, UsersIcon, XIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { convexErrorMessage } from "@/lib/convex-error";
import { cn } from "@/lib/utils";
import { partnersError, splitPayout } from "@/convex/comptaMath";
import { useComptaFormat } from "./compta-format";
import { DIALOG_JV, ROW_ICON, UNIT } from "./compta-ui";

type PartnersData = FunctionReturnType<typeof api.compta.getComptaPartners>;
type Payment = PartnersData["payments"][number];

/**
 * Couleur d'un associé, dans l'ordre catégoriel de la maquette (violets du
 * plus soutenu au plus clair, jamais recyclé) ; au-delà de quatre, un gris —
 * le nom est toujours écrit à côté.
 */
const PARTNER_COLORS = ["#6E4FC2", "#9D7FE8", "#C9B8F2", "#8A8A96"];
export const partnerColor = (index: number) => PARTNER_COLORS[index] ?? "#A6A6B0";
/** Couleurs claires : l'initiale posée dessus s'écrit en encre, pas en blanc. */
const isLight = (color: string) => color === "#C9B8F2" || color === "#A6A6B0";

const parseAmount = (s: string) => Number(s.replace(/\s/g, "").replace(",", "."));

/**
 * ASSOCIÉS — ce que chacun s'est versé (parts « Rémunération » des virements),
 * face à sa part : ce qu'il lui manque pour que tout le monde revienne aux
 * parts, les versements mois par mois, et la répartition d'un prochain
 * versement. Les calculs sont dans convex/comptaMath (partnersView,
 * splitPayout) : l'écran affiche.
 */
export function ComptaPartnersCard() {
  const t = useTranslations("admin.money.Compta.partners");
  const f = useComptaFormat();
  const data = useProjectQuery(api.compta.getComptaPartners, {});
  const treasury = useProjectQuery(api.compta.getComptaTreasury, {});
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  if (data === undefined) {
    return (
      <article className="card">
        <Skeleton className="h-40 rounded-[20px]" />
      </article>
    );
  }
  const cur = data.currency;
  const { view, partners } = data;
  const color = (id: string) => partnerColor(partners.findIndex((p) => p.id === id));
  const nameOf = (id: string | null) => partners.find((p) => p.id === id)?.name ?? null;
  const unassigned = data.payments.filter((x) => x.partnerId === null);
  const shares = partners.map((p) => f.int(p.share)).join(" / ");
  const leader = view.rows.find((r) => r.leader) ?? null;

  return (
    <article className="card" data-testid="compta-partners">
      <div className="ch">
        <h2 className="cti">{t("title")}</h2>
        <div className="ca">
          <button type="button" className="sp jv-argent-c-b jv-argent-c-spi" onClick={() => setEditing(true)}>
            {partners.length === 0 ? <PlusIcon className="i s" /> : <PencilIcon className="i s" />}
            {partners.length === 0 ? t("setup") : t("edit")}
          </button>
        </div>
      </div>
      <p className="jv-argent-c-sub">{t("subtitle")}</p>

      {partners.length === 0 ? (
        <p className="jv-argent-c-note">
          <UsersIcon className="i s" />
          <span>{t("empty")}</span>
        </p>
      ) : (
        <>
          <div className="tiles">
            <Stat
              label={t("paidTotal")}
              value={f.money(view.total, cur)}
              hint={
                view.total > 0
                  ? view.rows.map((r) => t("shareItem", { name: r.name, pct: f.pct((r.actualShare ?? 0) / 100) })).join(" · ")
                  : t("nothingYet")
              }
              testId="compta-partners-total"
            />
            <Stat
              label={t("catchUpTitle", { shares })}
              value={f.money(view.catchUp, cur)}
              hint={
                view.catchUp > 0
                  ? view.rows
                      .filter((r) => r.missing > 0)
                      .map((r) => t("amountItem", { name: r.name, amount: f.money(r.missing, cur) }))
                      .join(" · ")
                  : t("catchUpNone")
              }
              tone={view.catchUp > 0 ? "amber" : undefined}
              testId="compta-partners-catchup"
            />
            <Stat
              label={t("available")}
              value={treasury?.available == null ? "—" : f.signed(treasury.available, cur)}
              hint={t("availableHint")}
            />
          </div>

          <ul className="lst jv-argent-c-partners">
            {view.rows.map((r) => {
              const mine = data.payments.filter((x) => x.partnerId === r.id);
              const isOpen = open === r.id;
              const fill = r.due > 0 ? Math.min(100, (r.paid / r.due) * 100) : 0;
              const c = color(r.id);
              return (
                <li key={r.id} data-testid={`compta-partner-${r.name}`}>
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpen(isOpen ? null : r.id)}
                    className="jv-argent-c-prow"
                  >
                    <span className="jv-argent-c-pwho">
                      <ChevronRightIcon className={cn("i s jv-argent-c-chev", isOpen && "rotate-90")} />
                      <span className={cn("av jv-argent-c-pav", isLight(c) && "lt")} style={{ background: c }} aria-hidden>
                        {r.name.charAt(0).toUpperCase()}
                      </span>
                      <span className="txm">
                        <span className="n">{r.name}</span>
                        <span className="s">{t("part", { pct: f.pct(r.share / 100) })}</span>
                      </span>
                    </span>
                    <span className="jv-argent-c-pbarw">
                      <span className="jv-argent-c-pbar">
                        {fill > 0 && <span className="jv-argent-c-pfill" style={{ width: `${fill}%`, background: c }} />}
                        {r.missing > 0 && (
                          <span
                            className="jv-argent-c-pmiss"
                            style={{
                              left: fill > 0 ? `calc(${fill}% + 3px)` : 0,
                              backgroundImage: `repeating-linear-gradient(135deg, color-mix(in oklab, ${c} 55%, transparent) 0 1.5px, transparent 1.5px 6px)`,
                            }}
                          />
                        )}
                      </span>
                      <span className="pgl jv-argent-c-pgl">
                        <span>{t("paidLabel", { amount: f.money(r.paid, cur) })}</span>
                        <span>{r.leader ? t("leaderLabel") : t("dueLabel", { amount: f.money(r.due, cur) })}</span>
                      </span>
                    </span>
                    <span className="jv-argent-c-ppaid">
                      <b>{f.money(r.paid, cur)}</b>
                      <span>{r.actualShare === null ? "—" : t("ofPaid", { pct: f.pct(r.actualShare / 100) })}</span>
                    </span>
                    <span className="jv-argent-c-pst">
                      {r.missing > 0 ? (
                        <span className="tg a">{t("missing", { amount: f.money(r.missing, cur) })}</span>
                      ) : (
                        <span className="tg g jv-argent-c-tgi">
                          <CheckCircle2Icon className="size-3.5" aria-hidden />
                          {t("upToDate")}
                        </span>
                      )}
                    </span>
                  </button>
                  {isOpen && (
                    <div className="jv-argent-c-box jv-argent-c-dl jv-argent-c-pays">
                      {mine.length === 0 ? (
                        <p className="mut px-4 py-3 text-[13.5px]">{t("noPayments")}</p>
                      ) : (
                        mine.map((x) => <PaymentLine key={`${x.lineId}:${x.partId}`} x={x} cur={cur} />)
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {leader && (
            <p className="foot">
              {t("levelNote", {
                name: leader.name,
                paid: f.money(leader.paid, cur),
                pct: f.pct(leader.share / 100),
                level: f.money(view.level, cur),
              })}
            </p>
          )}
          {view.unconverted > 0 && <p className="jv-argent-c-warn">{t("unconverted", { count: view.unconverted })}</p>}
        </>
      )}

      {unassigned.length > 0 && <ToAssign payments={unassigned} data={data} nameOf={nameOf} />}

      {partners.length > 0 && (
        <div className="jv-argent-c-pair">
          <ByMonth data={data} cur={cur} color={color} />
          <Split data={data} cur={cur} color={color} available={treasury?.available ?? null} />
        </div>
      )}

      <Dialog open={editing} onOpenChange={(o) => !o && setEditing(false)}>
        {editing && <PartnersForm data={data} onClose={() => setEditing(false)} />}
      </Dialog>
    </article>
  );
}

function Stat({
  label,
  value,
  hint,
  tone,
  testId,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "amber";
  testId?: string;
}) {
  return (
    <div className="tile" data-testid={testId}>
      <span className="tl jv-argent-c-wrap">{label}</span>
      <span className={cn("tv", tone === "amber" && "jv-argent-c-wtx")}>{value}</span>
      <span className="jv-argent-c-hint">{hint}</span>
    </div>
  );
}

function PaymentLine({ x, cur }: { x: Payment; cur: string | null }) {
  const t = useTranslations("admin.money.Compta.partners");
  const f = useComptaFormat();
  return (
    <div className="jv-argent-c-payl">
      <span className="mut">{f.dayShort(x.day)}</span>
      <span className="font-semibold">
        {f.money(x.amount, x.currency)}
        {x.currency !== cur && x.converted !== null && (
          <span className="mut font-normal"> (≈ {f.money(x.converted, cur)})</span>
        )}
      </span>
      <span className="min-w-0">{x.note ?? "—"}</span>
      <span className="mut3">
        {t("transfer", {
          amount: f.money(x.transfer.amount, x.transfer.currency),
          destination: x.transfer.destination ?? "—",
        })}
      </span>
    </div>
  );
}

/** Rémunérations sans associé : à attribuer, l'associé que nomme le motif proposé. */
function ToAssign({
  payments,
  data,
  nameOf,
}: {
  payments: Payment[];
  data: PartnersData;
  nameOf: (id: string | null) => string | null;
}) {
  const t = useTranslations("admin.money.Compta.partners");
  const f = useComptaFormat();
  const assign = useProjectMutation(api.compta.assignPayPart);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const key = (x: Payment) => `${x.lineId}:${x.partId}`;
  const picked = (x: Payment) => choice[key(x)] ?? x.suggested ?? null;
  const allSuggested = payments.every((x) => x.suggested !== null);

  async function run(list: Payment[]) {
    setBusy(true);
    try {
      for (const x of list) {
        const partnerId = picked(x);
        if (partnerId !== null) await assign({ lineId: x.lineId, partId: x.partId, partnerId });
      }
      toast.success(t("assigned"));
    } catch (e) {
      toast.error(convexErrorMessage(e, t("assignFailed")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="jv-argent-c-assign" data-testid="compta-partners-to-assign">
      <div className="jv-argent-c-assignh">
        <div className="min-w-0">
          <p className="jv-argent-c-assignt">{t("toAssignTitle", { count: payments.length })}</p>
          <p className="mut text-[13.5px] leading-snug">{t("toAssignSub")}</p>
        </div>
        {data.partners.length > 0 && allSuggested && (
          <button type="button" className="sp go jv-argent-c-b" disabled={busy} onClick={() => run(payments)}>
            {t("assignAll")}
          </button>
        )}
      </div>
      <ul className="jv-argent-c-dl">
        {payments.map((x) => {
          const value = picked(x);
          return (
            <li key={key(x)} className="jv-argent-c-assignl">
              <span className="mut">{f.dayShort(x.day)}</span>
              <span className="font-semibold">{f.money(x.amount, x.currency)}</span>
              <span className="min-w-0">{x.note ?? "—"}</span>
              {data.partners.length > 0 ? (
                <>
                  <Select
                    value={value}
                    onValueChange={(v) => v !== null && setChoice((c) => ({ ...c, [key(x)]: v }))}
                    items={Object.fromEntries(data.partners.map((p) => [p.id, p.name]))}
                  >
                    <SelectTrigger size="sm" className="w-full rounded-full" aria-label={t("assignPlaceholder")}>
                      <SelectValue placeholder={t("assignPlaceholder")} />
                    </SelectTrigger>
                    <SelectContent align="start" alignItemWithTrigger={false}>
                      {data.partners.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <button
                    type="button"
                    className="sp jv-argent-c-b"
                    disabled={busy || value === null}
                    aria-label={t("assignTo", { name: nameOf(value) ?? "—" })}
                    onClick={() => run([x])}
                  >
                    {t("assign")}
                  </button>
                </>
              ) : (
                <span className="mut sm:col-span-2">{t("assignNeedsPartners")}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Versements par mois (mois du virement), un associé par colonne. */
function ByMonth({ data, cur, color }: { data: PartnersData; cur: string | null; color: (id: string) => string }) {
  const t = useTranslations("admin.money.Compta.partners");
  const f = useComptaFormat();
  const attributed = data.payments.filter((x) => x.partnerId !== null && x.converted !== null);
  const months = [...new Set(attributed.map((x) => x.day.slice(0, 7)))].sort();
  const cell = (month: string | null, partnerId: string | null) =>
    attributed
      .filter((x) => (month === null || x.day.startsWith(month)) && (partnerId === null || x.partnerId === partnerId))
      .reduce((s, x) => s + (x.converted ?? 0), 0);
  const show = (n: number) => (n === 0 ? <span className="mut3">—</span> : f.money(n, cur));
  return (
    <section className="jv-argent-c-subcard">
      <div>
        <h3 className="jv-argent-c-h3">{t("byMonth")}</h3>
        <p className="mut text-[13.5px]">{t("byMonthSub")}</p>
      </div>
      {months.length === 0 ? (
        <p className="mut text-[13.5px]">{t("nothingYet")}</p>
      ) : (
        <div className="tw">
          <table className="tb jv-argent-c-tbs" data-testid="compta-partners-by-month">
            <thead>
              <tr>
                <th>{t("month")}</th>
                {data.partners.map((p) => (
                  <th key={p.id} className="nu">
                    <span className="jv-argent-c-dot" style={{ background: color(p.id) }} />
                    {p.name}
                  </th>
                ))}
                <th className="nu">{t("total")}</th>
              </tr>
            </thead>
            <tbody>
              {months.map((m) => (
                <tr key={m}>
                  <td>{f.monthName(m)}</td>
                  {data.partners.map((p) => (
                    <td key={p.id} className="nu">
                      {show(cell(m, p.id))}
                    </td>
                  ))}
                  <td className="nu">{show(cell(m, null))}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td>{t("total")}</td>
                {data.partners.map((p) => (
                  <td key={p.id} className="nu">
                    {f.money(cell(null, p.id), cur)}
                  </td>
                ))}
                <td className="nu">{f.money(cell(null, null), cur)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

/** Répartir un prochain versement : le rattrapage d'abord, puis le reste selon les parts. */
function Split({
  data,
  cur,
  color,
  available,
}: {
  data: PartnersData;
  cur: string | null;
  color: (id: string) => string;
  available: number | null;
}) {
  const t = useTranslations("admin.money.Compta.partners");
  const f = useComptaFormat();
  const [amount, setAmount] = useState("");
  const value = parseAmount(amount);
  const valid = Number.isFinite(value) && value > 0;
  const rows = data.view.rows;
  const split = valid ? splitPayout(rows, value) : [];
  return (
    <section className="jv-argent-c-subcard" data-testid="compta-partners-split">
      <div>
        <h3 className="jv-argent-c-h3">{t("splitTitle")}</h3>
        <p className="mut text-[13.5px]">{t("splitSub")}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Input
          value={amount}
          inputMode="decimal"
          placeholder={f.money(2000, cur)}
          aria-label={t("splitAmount")}
          onChange={(e) => setAmount(e.target.value)}
          className="h-11 w-44 rounded-full px-4 text-right text-[15px] font-semibold tabular-nums"
        />
        {available !== null && available > 0 && (
          <span className="mut text-[13.5px]">{t("splitOf", { amount: f.money(available, cur) })}</span>
        )}
      </div>
      {valid && (
        <div className="jv-argent-c-split">
          {rows.map((r) => {
            const got = split.find((s) => s.id === r.id)?.amount ?? 0;
            const catchUp = Math.min(got, r.missing);
            return (
              <div key={r.id} className="jv-argent-c-splitl">
                <span className="jv-argent-c-dot" style={{ background: color(r.id) }} />
                <span className="min-w-0">
                  {r.name}
                  {catchUp > 0 && <span className="mut"> · {t("splitCatchUp", { amount: f.money(catchUp, cur) })}</span>}
                </span>
                <span className="font-semibold" data-testid={`compta-split-${r.name}`}>
                  {f.money(got, cur)}
                </span>
              </div>
            );
          })}
          <p className="mut jv-argent-c-splitf">
            {t("splitAfter", {
              list: rows
                .map((r) => t("amountItem", { name: r.name, amount: f.money(r.paid + (split.find((s) => s.id === r.id)?.amount ?? 0), cur) }))
                .join(" · "),
            })}
          </p>
        </div>
      )}
    </section>
  );
}

type DraftPartner = { id?: string; name: string; share: string };

/** Les associés et leurs parts : des noms distincts, 100 % au total. */
function PartnersForm({ data, onClose }: { data: PartnersData; onClose: () => void }) {
  const t = useTranslations("admin.money.Compta.partners.dialog");
  const f = useComptaFormat();
  const save = useProjectMutation(api.compta.saveComptaPartners);
  const [rows, setRows] = useState<DraftPartner[]>(() =>
    data.partners.length > 0
      ? data.partners.map((p) => ({ id: p.id, name: p.name, share: String(p.share).replace(".", ",") }))
      : [{ name: "", share: "" }],
  );
  const [busy, setBusy] = useState(false);
  const parsed = rows.map((r, i) => ({ id: r.id ?? `new${i}`, name: r.name, share: parseAmount(r.share) }));
  const total = Math.round(parsed.reduce((s, r) => s + (Number.isFinite(r.share) ? r.share : 0), 0) * 100) / 100;
  const error = partnersError(parsed);
  const update = (i: number, patch: Partial<DraftPartner>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function submit() {
    setBusy(true);
    try {
      await save({
        partners: rows.map((r, i) => ({ ...(r.id ? { id: r.id } : {}), name: r.name.trim(), share: parsed[i].share })),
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
    <DialogContent className={cn(DIALOG_JV, "sm:max-w-lg")}>
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <div className="mut3 grid grid-cols-[0.75rem_minmax(0,1fr)_7rem_2rem] gap-2 px-1 text-[12px] font-medium tracking-[.07em] uppercase">
          <span />
          <span>{t("name")}</span>
          <span className="text-right">{t("share")}</span>
          <span />
        </div>
        {rows.map((r, i) => (
          <Fragment key={r.id ?? `new${i}`}>
            <div className="grid grid-cols-[0.75rem_minmax(0,1fr)_7rem_2rem] items-center gap-2">
              <span className="size-2.5 rounded-full" style={{ background: partnerColor(i) }} />
              <Input value={r.name} maxLength={60} aria-label={t("name")} onChange={(e) => update(i, { name: e.target.value })} />
              <div className="relative">
                <Input
                  value={r.share}
                  inputMode="decimal"
                  aria-label={t("shareOf", { name: r.name || "—" })}
                  onChange={(e) => update(i, { share: e.target.value })}
                  className="pr-6 text-right tabular-nums"
                />
                <span className={UNIT}>%</span>
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t("remove")}
                onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
              >
                <XIcon className={cn("size-3.5", ROW_ICON)} />
              </Button>
            </div>
          </Fragment>
        ))}
        <Button
          variant="outline"
          size="sm"
          disabled={rows.length >= 10}
          onClick={() => setRows((rs) => [...rs, { name: "", share: "" }])}
        >
          <PlusIcon className="size-3.5" />
          {t("add")}
        </Button>
        <div className="flex items-center justify-between border-t border-[color:var(--jv-line)] pt-3 text-[14.5px]">
          <span className="mut">{t("total")}</span>
          <span
            className={cn("font-semibold tabular-nums", error === "total" ? "jv-argent-c-wtx" : "pos")}
            data-testid="compta-partners-form-total"
          >
            {error === "total"
              ? t("totalOff", { pct: f.pct(total / 100) })
              : t("totalOk", { pct: f.pct(total / 100) })}
          </span>
        </div>
        <p className="mut text-[13px]">{t("removeHint")}</p>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={busy}>
          {t("cancel")}
        </Button>
        <Button onClick={submit} disabled={busy || error !== null}>
          {t("save")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
