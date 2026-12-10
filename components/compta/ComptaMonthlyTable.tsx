"use client";

import { Fragment, useState } from "react";
import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { useRouter } from "next/navigation";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  FileSpreadsheetIcon,
  InfoIcon,
  Link2Icon,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { isScanPaidLow, previousMonthKey } from "@/convex/comptaMath";
import { useComptaFormat, type ComptaFormat } from "./compta-format";
import type { ComptaOverview } from "./ComptaPage";

const NUM = "nu";
/** Début d'un groupe de colonnes : un filet à gauche. */
const GROUP = "jv-argent-c-g";

type Row = ComptaOverview["rows"][number];

/** Un montant de sortie (« −19,96 € »), un zéro mesuré en retrait, un inconnu en tiret. */
function Amount({
  v,
  currency,
  f,
  strong,
  title,
  warn,
  testId,
}: {
  v: number | null;
  currency: string | null;
  f: ComptaFormat;
  strong?: boolean;
  title?: string;
  /** Chiffre juste mais à vérifier : souligné en ambre, l'explication au survol. */
  warn?: boolean;
  testId?: string;
}) {
  if (warn && v !== null) {
    return (
      <span className="jv-argent-c-amw" title={title} data-testid={testId}>
        <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
        {/* −0 (une charge nulle, négativée) s'afficherait « −0,00 € ». */}
        {f.signed(v === 0 ? 0 : v, currency)}
      </span>
    );
  }
  if (v === null) {
    return (
      <span className="mut3" title={title}>
        —
      </span>
    );
  }
  if (v === 0) return <span className="jv-argent-c-zero" title={title}>{f.money(0, currency)}</span>;
  return (
    <span className={cn(v < 0 && "mut", strong && "font-semibold")} title={title}>
      {f.signed(v, currency)}
    </span>
  );
}

export function ComptaMonthlyTable({
  data,
  focusMonth = null,
  onExport,
}: {
  data: ComptaOverview;
  /** Le mois regardé en haut de l'écran : sa ligne s'ouvre sur son détail. */
  focusMonth?: string | null;
  onExport: (month: string) => void;
}) {
  const t = useTranslations("admin.money.Compta.table");
  const f = useComptaFormat();
  const [open, setOpen] = useState<string | null>(focusMonth);
  const cur = data.currency;
  const first = data.rows[0]?.month ?? null;
  const yearStart = `${data.year}-01`;
  // Mois de l'exercice AVANT le premier mouvement : une seule ligne, pas six vides.
  const emptyBefore = first !== null && first > yearStart;

  return (
    <article className="card" data-testid="compta-monthly-table">
      <div className="ch">
        <h2 className="cti">{t("title")}</h2>
      </div>
      <p className="jv-argent-c-sub">{t("subtitle")}</p>
      <div className="tw">
        <table className="tb jv-argent-c-mt">
          <thead>
            <tr className="jv-argent-c-grow">
              <th />
              <th colSpan={5} className={GROUP}>
                {t("groupRevenue")}
              </th>
              <th colSpan={3} className={GROUP}>
                {t("groupCharges")}
              </th>
              <th className={cn(GROUP, "jv-argent-c-hlv")} />
              <th className={GROUP}>{t("groupTreasury")}</th>
              <th />
            </tr>
            <tr>
              <th>{t("month")}</th>
              <th className={cn(NUM, GROUP)}>{t("gross")}</th>
              <th className={NUM}>{t("refunds")}</th>
              <th className={NUM}>{t("disputes")}</th>
              <th className={NUM}>{t("fees")}</th>
              <th className={cn(NUM, "jv-argent-c-hl on")}>{t("net")}</th>
              <th className={cn(NUM, GROUP)}>{t("creators")}</th>
              <th className={NUM}>{t("scans")}</th>
              <th className={NUM}>{t("other")}</th>
              <th className={cn(NUM, GROUP, "jv-argent-c-hlv on")}>{t("result")}</th>
              <th className={cn(NUM, GROUP)}>{t("transfers")}</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {data.rows.length === 0 ? (
              <tr className="jv-argent-c-still">
                <td colSpan={12} className="mut py-10 text-center">
                  {t("empty", { year: data.year })}
                </td>
              </tr>
            ) : first !== null && emptyBefore ? (
              <tr className="jv-argent-c-still">
                <td className="mut3">
                  {first === `${data.year}-02`
                    ? f.monthShort(yearStart)
                    : `${f.monthShort(yearStart)} → ${f.monthShort(previousMonthKey(first))}`}
                </td>
                <td colSpan={11} className={cn(GROUP, "mut3 text-[13.5px]")}>
                  {t("emptyBefore")}
                </td>
              </tr>
            ) : null}
            {data.rows.map((r) => (
              <MonthRows
                key={r.month}
                r={r}
                currency={cur}
                open={open === r.month}
                onToggle={() => setOpen((o) => (o === r.month ? null : r.month))}
                onExport={() => onExport(r.month)}
              />
            ))}
          </tbody>
          {data.rows.length > 0 && (
            <tfoot>
              <tr>
                <td>{t("total", { year: data.year })}</td>
                <td className={cn(NUM, GROUP)}>
                  <Amount v={data.totals.gross} currency={cur} f={f} />
                </td>
                <td className={NUM}>
                  <Amount v={data.totals.refunds} currency={cur} f={f} />
                </td>
                <td className={NUM}>
                  <Amount v={data.totals.disputes} currency={cur} f={f} />
                </td>
                <td className={NUM}>
                  <Amount v={data.totals.fees} currency={cur} f={f} />
                </td>
                <td className={cn(NUM, "jv-argent-c-hl")}>{f.signed(data.totals.net, cur)}</td>
                <td className={cn(NUM, GROUP)}>
                  <Amount v={-data.totals.creators} currency={cur} f={f} />
                </td>
                <td className={NUM}>
                  <Amount v={-data.totals.scans} currency={cur} f={f} />
                </td>
                <td className={NUM}>
                  <Amount v={-data.totals.other} currency={cur} f={f} />
                </td>
                <td className={cn(NUM, GROUP, "jv-argent-c-hlv", data.totals.result >= 0 ? "pos" : "neg")}>
                  {f.signed(data.totals.result, cur)}
                </td>
                <td className={cn(NUM, GROUP)}>
                  <Amount v={data.totals.transfersReceived} currency={cur} f={f} />
                </td>
                <td />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </article>
  );
}

function MonthRows({
  r,
  currency,
  open,
  onToggle,
  onExport,
}: {
  r: Row;
  currency: string | null;
  open: boolean;
  onToggle: () => void;
  onExport: () => void;
}) {
  const t = useTranslations("admin.money.Compta.table");
  const f = useComptaFormat();
  const reasons = r.incomplete.map((k) => t(`reason.${k as "unclassified"}`));
  return (
    <Fragment>
      <tr
        aria-expanded={open}
        onClick={onToggle}
        className={cn("jv-argent-c-mrow", open && "is-open")}
        data-testid={`compta-row-${r.month}`}
      >
        <td>
          <span className="jv-argent-c-mname">
            <ChevronRightIcon className={cn("i s jv-argent-c-chev", open && "rotate-90")} />
            {f.monthName(r.month)}
            {r.inProgress && <span className="tg jv-argent-c-tgn">{t("inProgress")}</span>}
            {r.ledger.unclassified.count > 0 && (
              <span className="tg a jv-argent-c-tgi">
                <AlertTriangleIcon className="size-3" aria-hidden />
                {t("toClassify", { count: r.ledger.unclassified.count })}
              </span>
            )}
            {reasons.length > 0 && r.ledger.unclassified.count === 0 && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="jv-argent-c-incl" aria-label={t("incompleteTitle")}>
                      <AlertTriangleIcon className="size-3.5" />
                    </span>
                  }
                />
                <TooltipContent>{t("incompleteList", { reasons: reasons.join(" · ") })}</TooltipContent>
              </Tooltip>
            )}
          </span>
        </td>
        <td className={cn(NUM, GROUP)}>
          <Amount v={r.ledger.gross} currency={currency} f={f} />
        </td>
        <td className={NUM}>
          <Amount v={r.ledger.refunds} currency={currency} f={f} />
        </td>
        <td className={NUM}>
          <Amount v={r.ledger.disputes} currency={currency} f={f} />
        </td>
        <td className={NUM}>
          <Amount v={r.ledger.fees} currency={currency} f={f} />
        </td>
        <td className={cn(NUM, "jv-argent-c-hl font-semibold")}>{f.signed(r.ledger.net, currency)}</td>
        <td className={cn(NUM, GROUP)}>
          <Amount
            v={r.creators === null ? null : -r.creators}
            currency={currency}
            f={f}
            warn={r.creatorsControl?.significant ?? false}
            testId={`compta-creators-${r.month}`}
            title={
              r.creatorsControl?.significant && r.creatorsControl.gap !== null
                ? t("creatorsGapTitle", {
                    sent: f.money(r.creatorsControl.sent ?? 0, currency),
                    paid: f.money(r.creatorsControl.paid ?? 0, currency),
                    gap: f.delta(r.creatorsControl.gap, currency),
                  })
                : t("reason.creatorsCurrency")
            }
          />
        </td>
        <td className={NUM}>
          <Amount
            v={r.scans === null ? null : -r.scans}
            currency={currency}
            f={f}
            warn={r.scanPaidLow}
            testId={`compta-scans-${r.month}`}
            title={
              r.scanPaidLow && r.scans !== null && r.scanEstimate !== null
                ? t("scanPaidLowTitle", { paid: f.money(r.scans, currency), estimate: f.money(r.scanEstimate, currency) })
                : r.scanSource === "paid"
                ? r.scans === null
                  ? t("reason.scanPaidCurrency")
                  : t("scanPaidTitle")
                : r.incomplete.includes("scanUnknown")
                  ? t("reason.scanUnknown")
                  : r.scans === null
                    ? t("reason.scanMissing")
                    : t("scanEstimateTitle")
            }
          />
        </td>
        <td className={NUM}>
          <Amount v={-r.other} currency={currency} f={f} />
        </td>
        <td className={cn(NUM, GROUP, "jv-argent-c-hlv font-semibold", r.result >= 0 ? "pos" : "neg")}>
          {f.signed(r.result, currency)}
        </td>
        <td className={cn(NUM, GROUP)}>
          <Amount v={r.ledger.transfersReceived} currency={currency} f={f} />
        </td>
        <td className={NUM}>
          <button
            type="button"
            className="ib jv-argent-c-ibx jv-argent-c-b"
            aria-label={t("exportMonth", { month: f.month(r.month) })}
            onClick={(e) => {
              e.stopPropagation();
              onExport();
            }}
          >
            <FileSpreadsheetIcon className="i s" />
          </button>
        </td>
      </tr>
      {open && (
        <tr className="jv-argent-c-det">
          <td colSpan={12}>
            <MonthDetail month={r.month} />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

// ─── Détail d'un mois ───────────────────────────────────────────────────────

function Panel({
  title,
  aside,
  children,
  testId,
}: {
  title: string;
  aside?: string;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="jv-argent-c-panel" data-testid={testId}>
      <div className="jv-argent-c-panelh">
        <h3>{title}</h3>
        {aside && <span>{aside}</span>}
      </div>
      <div className="jv-argent-c-panelb">{children}</div>
    </div>
  );
}

const BUCKET_ORDER = ["gross", "refunds", "disputes", "fees", "transfers", "internal", "unclassified"] as const;

type MonthData = FunctionReturnType<typeof api.compta.getComptaMonth>;

/**
 * Contrôle créatrices d'un mois : la paie marquée versée (au-dessus) face à
 * l'argent sorti de Whop pour elles d'après la ventilation des virements.
 */
function CreatorsControl({ c, cur }: { c: NonNullable<MonthData["creatorsControl"]>; cur: string | null }) {
  const t = useTranslations("admin.money.Compta.detail");
  const f = useComptaFormat();
  const tone = c.gap === null ? "mut" : c.significant ? "jv-argent-c-wtx" : "pos";
  return (
    <div className="jv-argent-c-ctrl" data-testid="compta-creators-control">
      <div className="jv-argent-c-kv">
        <span className="mut">{t("creatorsSent")}</span>
        <span>{c.sent === null ? "—" : f.money(c.sent, cur)}</span>
      </div>
      <div className={cn("jv-argent-c-kv font-medium", tone)}>
        <span>{t("creatorsGap")}</span>
        <span>{c.gap === null ? "—" : f.delta(c.gap, cur)}</span>
      </div>
      <p className={cn("jv-argent-c-iline", tone)}>
        {c.significant ? (
          <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
        ) : c.gap !== null ? (
          <CheckCircle2Icon className="size-3.5 shrink-0" aria-hidden />
        ) : null}
        {c.gap === null
          ? t("creatorsGapNoRate")
          : !c.significant
            ? t("creatorsGapOk")
            : c.gap > 0
              ? t("creatorsGapMore")
              : t("creatorsGapLess")}
      </p>
    </div>
  );
}

function MonthDetail({ month }: { month: string }) {
  const t = useTranslations("admin.money.Compta.detail");
  const tb = useTranslations("admin.money.Compta.buckets");
  const tu = useTranslations("admin.money.Compta.usages");
  const tc = useTranslations("admin.money.Compta.categories");
  const f = useComptaFormat();
  const router = useRouter();
  const projectPath = useProjectPath();
  const d = useProjectQuery(api.compta.getComptaMonth, { month });
  if (d === undefined) {
    return (
      <div className="space-y-2 py-2" aria-label={t("loading")}>
        <Skeleton className="h-6 w-2/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  const cur = d.currency;
  const lineCount = d.types.reduce((s, x) => s + x.count, 0);
  const openingDay = `${previousMonthKey(month)}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 0)).getUTCDate()).padStart(2, "0")}`;
  const closingDay = `${month}-${String(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`;
  const scanParts = (d.scan?.parts ?? []).filter((p) => p.usd !== 0 || p.kind !== "other");

  return (
    <div className="jv-argent-c-detail" data-testid={`compta-detail-${month}`}>
      {d.foreign.length > 0 && cur && (
        <div className="jv-argent-c-note">
          <InfoIcon className="i s" />
          <span>
            {t("foreign", {
              currency: cur.toUpperCase(),
              list: d.foreign
                .map((x) =>
                  x.rate === null
                    ? t("foreignNoRate", { currency: x.currency.toUpperCase() })
                    : t("foreignItem", { currency: x.currency.toUpperCase(), rate: f.rate(x.rate) }),
                )
                .join(" · "),
            })}
          </span>
        </div>
      )}
      <div className="jv-argent-c-dgrid">
        <Panel title={t("revenue")} aside={t("revenueLines", { count: lineCount })} testId="compta-detail-revenue">
          <div className="jv-argent-c-dcol">
            {BUCKET_ORDER.filter((b) => b !== "transfers").map((b) => {
              const lines = d.types.filter((x) => x.bucket === b);
              if (lines.length === 0 && (b === "internal" || b === "unclassified")) return null;
              const total = lines.reduce((s, x) => s + (x.converted ?? 0), 0);
              return (
                <div key={b}>
                  <div className="jv-argent-c-kv">
                    <span className={cn("font-medium", b === "unclassified" && "jv-argent-c-wtx")}>
                      {tb(b)}
                    </span>
                    <span
                      className={cn(
                        "font-medium tabular-nums",
                        b === "internal" || b === "unclassified" ? "mut3" : null,
                      )}
                    >
                      {f.signed(Math.round(total * 100) / 100, cur)}
                    </span>
                  </div>
                  {lines.length === 0 ? (
                    <p className="mut3 jv-argent-c-xs">{t("noLines")}</p>
                  ) : (
                    <ul className="jv-argent-c-lines jv-argent-c-sm">
                      {lines.map((x) => (
                        <li
                          key={`${x.lineType}|${x.currency}`}
                          className="jv-argent-c-line3"
                        >
                          <span className="mut min-w-0 truncate">
                            <code className="jv-argent-c-code">
                              {x.lineType}
                            </code>
                            {x.currency !== cur && (
                              <span className="mut3 ml-1.5">{f.signed(x.amount, x.currency)}</span>
                            )}
                          </span>
                          <span className="mut3 text-right">
                            {t("linesShort", { count: f.int(x.count) })}
                          </span>
                          <span className="mut w-24 text-right">
                            {x.converted === null ? t("noRate") : f.signed(x.converted, cur)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
            <div className="jv-argent-c-kv jv-argent-c-tot">
              <span className="font-semibold">{t("net")}</span>
              <span className="font-semibold">{f.signed(d.ledger.net, cur)}</span>
            </div>
            {d.ledger.unclassified.count === 0 ? (
              <p className="jv-argent-c-iline pos">
                <CheckCircle2Icon className="size-3.5" />
                {t("allClassified")}
              </p>
            ) : (
              <p className="jv-argent-c-iline jv-argent-c-wtx">
                <AlertTriangleIcon className="size-3.5" />
                {t("unclassifiedLeft", { count: d.ledger.unclassified.count })}
              </p>
            )}
          </div>
        </Panel>

        <div className="jv-argent-c-dcol">
          <Panel title={t("creatorsTitle")} aside={t("creatorsAside")} testId="compta-detail-creators">
            {d.creators.length === 0 ? (
              <p className="mut3 jv-argent-c-xs">{t("creatorsNone")}</p>
            ) : (
              <>
                <ul className="jv-argent-c-lines">
                  {d.creators.map((c, i) => (
                    <li key={i} className="jv-argent-c-line4">
                      <span className="mut3">{f.dayShort(c.day)}</span>
                      <span className="min-w-0 truncate">
                        {c.name ?? t("creatorDeleted")}
                        {c.kind === "advance" && (
                          <span className="mut3"> · {t("advance")}</span>
                        )}
                      </span>
                      <span className="mut3 text-right">
                        {f.money(c.amount, c.currency ?? d.payCurrency)}
                      </span>
                      <span className="w-20 text-right">
                        {c.converted === null ? t("noRate") : f.money(c.converted, cur)}
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="jv-argent-c-kv jv-argent-c-tot">
                  <span className="font-medium">
                    {d.creatorsTotal.payByCurrency.length > 1
                      ? // Plusieurs devises de paie ce mois-ci : chacune à SON
                        // taux, donc aucun taux unique à afficher.
                        t("creatorsTotalMulti", {
                          pay: d.creatorsTotal.payByCurrency
                            .map((x) => f.money(x.amount, x.currency))
                            .join(" · "),
                        })
                      : d.creatorsTotal.rate === null
                        ? t("creatorsTotalNoRate", {
                            pay: f.money(
                              d.creatorsTotal.pay,
                              d.creatorsTotal.payByCurrency[0]?.currency ?? d.payCurrency,
                            ),
                          })
                        : t("creatorsTotal", {
                            pay: f.money(
                              d.creatorsTotal.pay,
                              d.creatorsTotal.payByCurrency[0]?.currency ?? d.payCurrency,
                            ),
                            rate: f.rate(d.creatorsTotal.rate),
                          })}
                  </span>
                  <span className="font-semibold">
                    {d.creatorsTotal.converted === null ? "—" : f.signed(-d.creatorsTotal.converted, cur)}
                  </span>
                </div>
              </>
            )}
            {d.creatorsControl && <CreatorsControl c={d.creatorsControl} cur={cur} />}
            <button
              type="button"
              onClick={() => router.push(projectPath("/paiements"))}
              className="jv-argent-c-link"
            >
              {t("creatorsLink")}
            </button>
          </Panel>

          <Panel
            title={t("scansTitle")}
            aside={d.scanSource === "paid" ? t("scansAsidePaid") : t("scansAside")}
            testId="compta-detail-scans"
          >
            {d.scanSource === "paid" ? (
              <>
                <ul className="jv-argent-c-lines">
                  {d.scanPaid.map((c) => (
                    <li key={c.id} className="jv-argent-c-line4">
                      <span className="mut3">{f.dayShort(c.day)}</span>
                      <span className="min-w-0 truncate">
                        {c.label}
                        {c.transferLineId !== null && (
                          <Link2Icon
                            className="mut3 ml-1 inline size-3"
                            aria-label={t("scansFromTransfer", { date: f.dayShort(c.day) })}
                          />
                        )}
                      </span>
                      <span className="mut3 text-right">
                        {c.currency !== cur ? f.money(c.amount, c.currency) : ""}
                      </span>
                      <span className="w-20 text-right">
                        {c.converted === null ? t("noRate") : f.money(c.converted, cur)}
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="jv-argent-c-kv jv-argent-c-tot">
                  <span className="font-medium">{t("scansPaidTotal")}</span>
                  <span className="font-semibold">
                    {d.scanTotal === null ? "—" : f.signed(-d.scanTotal, cur)}
                  </span>
                </div>
                {d.scan?.converted !== null && d.scan?.converted !== undefined &&
                  (isScanPaidLow(d.scanTotal, d.scan.converted) ? (
                    <p
                      className="jv-argent-c-iline jv-argent-c-wtx"
                      data-testid="compta-detail-scans-low"
                    >
                      <AlertTriangleIcon className="size-3.5 shrink-0" />
                      {t("scansPaidLow", { estimate: f.money(d.scan.converted, cur) })}
                    </p>
                  ) : (
                    <p className="mut3 jv-argent-c-xs">
                      {t("scansEstimateCompare", { amount: f.money(d.scan.converted, cur) })}
                    </p>
                  ))}
              </>
            ) : d.scan === null ? (
              <p className="mut3 jv-argent-c-xs">{t("scansMissing")}</p>
            ) : d.scan.usd === null ? (
              <p className="jv-argent-c-wtx jv-argent-c-xs">{t("scansUnknown", { runs: f.int(d.scan.runs) })}</p>
            ) : (
              <>
                <ul className="jv-argent-c-lines">
                  {scanParts.map((p) => (
                    <li key={p.kind} className="jv-argent-c-line3">
                      <span>
                        {p.kind === "light" ? t("scanLight") : p.kind === "full" ? t("scanFull") : t("scanOther")}
                      </span>
                      <span className="mut3 text-right">
                        {f.money(p.usd, d.scanCurrency)}
                      </span>
                      <span className="w-20 text-right">
                        {p.converted === null ? t("noRate") : f.money(p.converted, cur)}
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="jv-argent-c-kv jv-argent-c-tot">
                  <span className="font-medium">
                    {d.scan.rate === null
                      ? f.money(d.scan.usd, d.scanCurrency)
                      : t("scansTotal", { usd: f.money(d.scan.usd, d.scanCurrency), rate: f.rate(d.scan.rate) })}
                  </span>
                  <span className="font-semibold">
                    {d.scan.converted === null ? "—" : f.signed(-d.scan.converted, cur)}
                  </span>
                </div>
                <p className="mut3 jv-argent-c-xs">
                  {t("scanRuns", { count: f.int(d.scan.runs) })} · {d.scan.frozen ? t("scansFrozen") : t("scansLive")}
                </p>
              </>
            )}
          </Panel>

          <Panel
            title={t("otherTitle")}
            aside={t("otherAside", { count: d.charges.length })}
            testId="compta-detail-other"
          >
            {d.charges.length === 0 ? (
              <p className="mut3 jv-argent-c-xs">{t("otherNone")}</p>
            ) : (
              <>
                <ul className="jv-argent-c-lines">
                  {Object.entries(
                    d.charges.reduce<Record<string, { n: number; v: number | null }>>((acc, c) => {
                      const a = acc[c.category] ?? { n: 0, v: 0 };
                      a.n += 1;
                      a.v = a.v === null || c.converted === null ? null : a.v + c.converted;
                      acc[c.category] = a;
                      return acc;
                    }, {}),
                  ).map(([cat, a]) => (
                    <li key={cat} className="jv-argent-c-line2">
                      <span>
                        {tc(cat as "hosting")} <span className="mut3">· {a.n}</span>
                      </span>
                      <span className="w-20 text-right">
                        {a.v === null ? t("noRate") : f.money(Math.round(a.v * 100) / 100, cur)}
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="jv-argent-c-kv jv-argent-c-tot">
                  <span className="font-medium">{t("otherTotal")}</span>
                  <span className="font-semibold">
                    {f.signed(
                      -Math.round(d.charges.reduce((s, c) => s + (c.converted ?? 0), 0) * 100) / 100,
                      cur,
                    )}
                  </span>
                </div>
              </>
            )}
          </Panel>
        </div>

        <div className="jv-argent-c-dcol">
          <Panel title={t("transfersTitle")} aside={t("transfersAside")} testId="compta-detail-transfers">
            {d.transfers.filter((x) => !x.failed).length === 0 ? (
              <p className="mut3 jv-argent-c-xs">{t("transfersNone")}</p>
            ) : (
              <>
                <ul className="jv-argent-c-lines">
                  {d.transfers
                    .filter((x) => !x.failed)
                    .map((x) => (
                      <li key={x._id} className="jv-argent-c-line3d">
                        <span className="mut3">{f.dayShort(x.day)}</span>
                        <span className="min-w-0 truncate">
                          {x.parts.length === 0 ? (
                            <span className="mut3 italic">{t("noUsage")}</span>
                          ) : x.parts.length === 1 ? (
                            <span className="mut">{tu(x.parts[0].usage)}</span>
                          ) : (
                            <span className="mut">{t("transferParts", { count: x.parts.length })}</span>
                          )}
                        </span>
                        <span className="text-right">{f.money(x.amount, x.currency)}</span>
                      </li>
                    ))}
                </ul>
                <div className="jv-argent-c-kv jv-argent-c-tot">
                  <span className="font-medium">
                    {t("transfersCount", { count: d.transfers.filter((x) => !x.failed).length })}
                  </span>
                  <span className="font-semibold">
                    {f.money(d.ledger.transfersReceived, cur)}
                  </span>
                </div>
              </>
            )}
          </Panel>
          <Panel title={t("reconTitle")} testId="compta-detail-recon">
            {d.reconciliation.opening === null || d.reconciliation.closing === null ? (
              <p className="jv-argent-c-wtx jv-argent-c-xs">{t("reconNoRate")}</p>
            ) : (
              <>
                <dl className="jv-argent-c-lines">
                  <div className="jv-argent-c-kv">
                    <dt className="mut">{t("opening", { date: f.dayShort(openingDay) })}</dt>
                    <dd>{f.signed(d.reconciliation.opening, cur)}</dd>
                  </div>
                  <div className="jv-argent-c-kv">
                    <dt className="mut">{t("plusNet")}</dt>
                    <dd>{f.signed(d.reconciliation.net, cur)}</dd>
                  </div>
                  <div className="jv-argent-c-kv">
                    <dt className="mut">{t("minusTransfers")}</dt>
                    <dd>{f.signed(-d.reconciliation.transfersReceived, cur)}</dd>
                  </div>
                  {d.reconciliation.otherMovements !== 0 && (
                    <div className="jv-argent-c-kv">
                      <dt className="mut" title={t("otherMovementsHint")}>
                        {t("otherMovements")}
                      </dt>
                      <dd>{f.signed(d.reconciliation.otherMovements, cur)}</dd>
                    </div>
                  )}
                  <div className="jv-argent-c-kv jv-argent-c-tot font-semibold">
                    <dt>{t("closing", { date: f.dayShort(closingDay) })}</dt>
                    <dd>{f.signed(d.reconciliation.closing, cur)}</dd>
                  </div>
                </dl>
                <p className="mut3 jv-argent-c-xs">{t("reconNote")}</p>
              </>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
