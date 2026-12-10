"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  HourglassIcon,
  ImageIcon,
  Loader2Icon,
  RefreshCwIcon,
  ScaleIcon,
  WalletIcon,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import {
  useProjectMutation,
  useProjectQuerySafe,
} from "@/components/project/use-project-convex";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { InfoTip } from "@/components/InfoTip";
import { convexErrorMessage } from "@/lib/convex-error";
import { buildComptaRecap } from "@/lib/compta-recap";
import { cn } from "@/lib/utils";
import { parisDayKey } from "@/convex/comptaMath";
import { useComptaFormat } from "./compta-format";
import { COMPTA_DD } from "./compta-ui";
import { ComptaMonthRevenueCard, ComptaThresholdCard } from "./ComptaThresholdCard";
import { ComptaMonthlyTable } from "./ComptaMonthlyTable";
import { ComptaTransfersCard } from "./ComptaTransfersCard";
import { ComptaChargesCard } from "./ComptaChargesCard";
import { ComptaTreasuryCard } from "./ComptaTreasuryCard";
import { ComptaPartnersCard } from "./ComptaPartnersCard";
import { ComptaMethod } from "./ComptaMethod";
import { ComptaClassifyDialog, type ClassifyTarget } from "./ComptaClassifyDialog";
import { ComptaExportDialog } from "./ComptaExportDialog";
import { ComptaRecapDialog } from "./ComptaRecapDialog";

export type ComptaOverview = FunctionReturnType<typeof api.compta.getComptaOverview>;

/**
 * ONGLET COMPTA — revenus du grand livre Whop, charges (créatrices versées,
 * scans, autres charges), résultat du mois, compteur des seuils de CA, export
 * pour le comptable. Les calculs vivent dans convex/compta.ts et
 * convex/comptaMath.ts : l'écran affiche, il ne recalcule pas.
 */
export function ComptaPage() {
  const t = useTranslations("admin.money.Compta");
  const f = useComptaFormat();
  const [year, setYear] = useState(() => Number(parisDayKey(Date.now()).slice(0, 4)));
  // Le mois regardé (`null` = toute l'année) : les cartes du haut, le tableau,
  // les virements et les charges s'ouvrent dessus.
  const [period, setPeriod] = useState<string | null>(null);
  const overviewQ = useProjectQuerySafe(api.compta.getComptaOverview, { year });
  const requestSync = useProjectMutation(api.compta.requestComptaSync);
  const [syncing, setSyncing] = useState(false);
  const [now] = useState(() => Date.now());
  const [exportMonth, setExportMonth] = useState<string | null>(null);
  const [recapOpen, setRecapOpen] = useState(false);
  const [classify, setClassify] = useState<ClassifyTarget | null>(null);
  // « Voir le virement » depuis l'argent à récupérer : le bloc Virements se
  // rouvre sur le mois du retrait (le compteur force la réouverture).
  const [transfersFocus, setTransfersFocus] = useState<{ month: string; n: number } | null>(null);
  const transfersRef = useRef<HTMLDivElement>(null);

  if (overviewQ.status === "error") {
    return (
      <div className="main">
        <div className="card jv-argent-c-warnbox">{t("loadError", { error: overviewQ.error })}</div>
      </div>
    );
  }
  const data = overviewQ.data;
  if (data === undefined) {
    return (
      <div className="main">
        <Skeleton className="h-16 w-80 max-w-full rounded-[20px]" />
        <div className="row">
          <Skeleton className="h-[440px] rounded-[28px]" style={{ flex: "1 1 360px" }} />
          <Skeleton className="h-[440px] rounded-[28px]" style={{ flex: "2 1 560px" }} />
        </div>
        <Skeleton className="h-80 w-full rounded-[28px]" />
      </div>
    );
  }

  async function onSync() {
    setSyncing(true);
    try {
      const r = await requestSync({});
      if (r.scheduled) toast.success(t("syncStarted"));
      else toast.info(t("syncNotConfigured"));
    } catch (e) {
      toast.error(convexErrorMessage(e, t("syncFailed")));
    } finally {
      setSyncing(false);
    }
  }

  const months = data.rows.map((r) => r.month);
  const defaultMonth = months.length > 0 ? months[months.length - 1] : data.currentMonth;
  // Les virements s'ouvrent sur le dernier mois qui en a : un mois en cours
  // sans virement afficherait un bloc vide à chaque visite.
  // Le récap s'ouvre sur le dernier mois CLOS : le mois en cours n'est pas fini.
  const lastClosedMonth =
    [...data.rows].reverse().find((r) => !r.inProgress)?.month ?? defaultMonth;
  const lastTransferMonth =
    [...data.rows].reverse().find((r) => r.ledger.transfersReceived !== 0)?.month ?? defaultMonth;
  // Un mois choisi qui n'est pas dans l'exercice affiché (changement d'année
  // en cours de chargement) : retour à l'année entière.
  const selected = period !== null && months.includes(period) ? period : null;

  return (
    <div className="main">
      <div>
        <AdminPageHeader
          title={t("title")}
          subtitle={
            data.currency
              ? t("subtitle", { year: data.year, currency: data.currency.toUpperCase() })
              : t("subtitleNoCurrency", { year: data.year })
          }
          actions={
            <button
              type="button"
              className="wp pp jv-argent-c-b jv-argent-c-h44"
              onClick={() => setExportMonth(selected ?? defaultMonth)}
              disabled={months.length === 0}
            >
              <DownloadIcon className="i s" />
              {t("export")}
            </button>
          }
        />
        <div className="jv-argent-c-bar">
          <Select
            value={String(year)}
            onValueChange={(v) => {
              if (v === null) return;
              setYear(Number(v));
              setPeriod(null);
            }}
            items={Object.fromEntries(data.years.map((y) => [String(y), t("yearOption", { year: y })]))}
          >
            <SelectTrigger className={COMPTA_DD} aria-label={t("yearOption", { year })}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start" alignItemWithTrigger={false}>
              {data.years.map((y) => (
                <SelectItem key={y} value={String(y)}>
                  {t("yearOption", { year: y })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {months.length > 0 && <PeriodPicker rows={data.rows} value={selected} onChange={setPeriod} />}
          <div className="jv-argent-c-baracts">
            {data.configured && (
              <button type="button" className="ol jv-argent-c-b jv-argent-c-h44" onClick={onSync} disabled={syncing}>
                {syncing ? <Loader2Icon className="i s animate-spin" /> : <RefreshCwIcon className="i s" />}
                {t("sync")}
              </button>
            )}
            <button
              type="button"
              className="ol jv-argent-c-b jv-argent-c-h44"
              onClick={() => setRecapOpen(true)}
              disabled={months.length === 0}
            >
              <ImageIcon className="i s" />
              {t("recap.open")}
            </button>
          </div>
        </div>
        <SyncStatus data={data} now={now} />
      </div>

      {!data.configured ? (
        <section className="card jv-argent-c-empty">
          <span className="jv-argent-c-emptyic">
            <WalletIcon className="i" />
          </span>
          <p className="jv-argent-c-emptyt">{t("notConfigured.title")}</p>
          <p className="mut">{t("notConfigured.body")}</p>
        </section>
      ) : null}

      {data.unclassified.length > 0 && (
        <div className="ban jv-argent-c-ban" role="status" data-testid="compta-unclassified-banner">
          <span className="bic">!</span>
          <p>
            <strong>{t("banner.title", { count: data.unclassified.length })}</strong>
            <span className="jv-argent-c-bansub">
              {t("banner.body", {
                types: data.unclassified.map((u) => u.lineType).join(", "),
                lines: data.unclassified.reduce((s, u) => s + u.count, 0),
                amount: f.signed(
                  data.unclassified.reduce((s, u) => s + u.amount, 0),
                  data.currency,
                ),
              })}
            </span>
          </p>
          <button type="button" className="bcta jv-argent-c-b" onClick={() => setClassify({ kind: "pending" })}>
            {t("banner.action")}
            <ArrowRightIcon className="i" />
          </button>
        </div>
      )}

      {data.toRecover.length > 0 && (
        <RecoverBanner
          data={data}
          onSee={(month) => {
            setTransfersFocus((cur) => ({ month, n: (cur?.n ?? 0) + 1 }));
            transfersRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
        />
      )}

      <section className="row">
        <div className="jv-argent-c-side">
          <ResultCard data={data} month={selected} />
          <BalanceCard data={data} month={selected} />
        </div>
        {selected ? <ComptaMonthRevenueCard data={data} month={selected} /> : <ComptaThresholdCard data={data} />}
      </section>

      {data.configured && <ComptaTreasuryCard />}

      {data.configured && <ComptaPartnersCard />}

      <ComptaMonthlyTable
        key={`table:${selected ?? "year"}`}
        data={data}
        focusMonth={selected}
        onExport={(m) => setExportMonth(m)}
      />

      <div ref={transfersRef} className="scroll-mt-4">
        <ComptaTransfersCard
          key={transfersFocus ? `${transfersFocus.month}:${transfersFocus.n}` : (selected ?? "default")}
          months={months}
          defaultMonth={transfersFocus?.month ?? selected ?? lastTransferMonth}
        />
      </div>

      <ComptaChargesCard
        key={`charges:${selected ?? "year"}`}
        months={months}
        defaultMonth={selected ?? defaultMonth}
        currentMonth={data.currentMonth}
        neverSynced={data.sync.lastSyncAt === null}
      />

      <ComptaMethod data={data} onClassify={setClassify} />

      {months.length > 0 && (
        <ComptaRecapDialog
          open={recapOpen}
          onOpenChange={setRecapOpen}
          data={data}
          defaultMonth={selected ?? lastClosedMonth}
        />
      )}

      <ComptaClassifyDialog
        data={data}
        target={classify}
        onClose={() => setClassify(null)}
      />
      <ComptaExportDialog
        data={data}
        month={exportMonth}
        onMonthChange={setExportMonth}
        onClose={() => setExportMonth(null)}
      />
    </div>
  );
}

/**
 * ARGENT À RÉCUPÉRER — les parts de virement marquées « À récupérer » : sorties
 * de Whop, jamais arrivées. Toutes années : elles restent ici tant que l'usage
 * de la part ne change pas.
 */
function RecoverBanner({ data, onSee }: { data: ComptaOverview; onSee: (month: string) => void }) {
  const t = useTranslations("admin.money.Compta.recover");
  const f = useComptaFormat();
  const items = data.toRecover;
  const total = items.every((x) => x.converted !== null)
    ? f.money(items.reduce((s, x) => s + (x.converted ?? 0), 0), data.currency)
    : items.map((x) => f.money(x.amount, x.currency)).join(" + ");
  return (
    <div className="ban pay jv-argent-c-banx" role="status" data-testid="compta-recover-banner">
      <div className="jv-argent-c-banh">
        <span className="bic">
          <HourglassIcon className="size-3.5" aria-hidden />
        </span>
        <p>
          <strong>{t("title", { amount: total })}</strong>
          <span className="jv-argent-c-bansub">{t("subtitle")}</span>
        </p>
      </div>
      <ul className="jv-argent-c-banl">
        {items.map((x) => (
          <li key={`${x.lineId}:${x.partId}`}>
            <span className="min-w-0 flex-1">
              <b>{f.money(x.amount, x.currency)}</b>
              {x.currency !== data.currency && x.converted !== null && (
                <span className="jv-argent-c-banm"> (≈ {f.money(x.converted, data.currency)})</span>
              )}
              <span> · {x.note ?? t("noNote")}</span>
              <span className="jv-argent-c-banm block">
                {t("meta", { date: f.day(x.day), destination: x.destination ?? "—", days: x.ageDays })}
              </span>
            </span>
            <button type="button" className="bcta jv-argent-c-b" onClick={() => onSee(x.day.slice(0, 7))}>
              {t("see")}
              <ArrowRightIcon className="i" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SyncStatus({ data, now }: { data: ComptaOverview; now: number }) {
  const t = useTranslations("admin.money.Compta.status");
  const f = useComptaFormat();
  if (!data.configured) return null;
  const { sync } = data;
  const lines: { tone: "ok" | "warn"; text: string }[] = [];
  if (sync.lastSyncAt === null) {
    lines.push({ tone: "warn", text: t("never") });
  } else if (sync.lastError) {
    lines.push({
      tone: "warn",
      text: sync.lastError.includes("company:balance:read")
        ? t("scope")
        : t("error", { ago: f.ago(sync.lastSyncAt, now), error: sync.lastError }),
    });
  } else if (data.unclassified.length > 0) {
    lines.push({
      tone: "warn",
      text: t("pending", { ago: f.ago(sync.lastSyncAt, now), count: data.unclassified.length }),
    });
  } else {
    lines.push({ tone: "ok", text: t("ok", { ago: f.ago(sync.lastSyncAt, now) }) });
  }
  if (sync.lastSyncAt !== null && !sync.historyComplete) lines.push({ tone: "warn", text: t("partial") });
  if (sync.scanError) lines.push({ tone: "warn", text: t("scanError", { error: sync.scanError }) });
  // Avant le premier import, aucune devise n'a été vue : la référence est
  // inconnue par construction, et « jamais lu » le dit déjà. L'alerte ne vaut
  // qu'après un import qui n'a pas pu la fixer.
  if (data.currency === null && sync.lastSyncAt !== null) lines.push({ tone: "warn", text: t("noCurrency") });
  return (
    <div className="jv-argent-c-sync" data-testid="compta-sync-status">
      {lines.map((l) =>
        l.tone === "ok" ? (
          <p key={l.text} className="st ok">
            <i />
            <span>{l.text}</span>
          </p>
        ) : (
          <p key={l.text} className="st w">
            <AlertTriangleIcon className="i" />
            <span>{l.text}</span>
          </p>
        ),
      )}
    </div>
  );
}

/**
 * LA PÉRIODE REGARDÉE — toute l'année ou un mois de l'exercice, et des flèches
 * pour passer d'un mois à l'autre. Depuis l'année entière, « ‹ » ouvre le
 * dernier mois.
 */
function PeriodPicker({
  rows,
  value,
  onChange,
}: {
  rows: ComptaOverview["rows"];
  value: string | null;
  onChange: (month: string | null) => void;
}) {
  const t = useTranslations("admin.money.Compta.period");
  const f = useComptaFormat();
  const keys = rows.map((r) => r.month);
  const i = value === null ? keys.length : keys.indexOf(value);
  const prev = i > 0 ? keys[i - 1] : null;
  const next = value !== null && i < keys.length - 1 ? keys[i + 1] : null;
  const label = (r: ComptaOverview["rows"][number]) => {
    const name = f.month(r.month);
    const cap = name.charAt(0).toUpperCase() + name.slice(1);
    return r.inProgress ? t("inProgress", { month: cap }) : cap;
  };
  const newestFirst = [...rows].reverse();
  return (
    <div className="jv-argent-c-period" data-testid="compta-period">
      <button
        type="button"
        className="ib jv-argent-c-b"
        onClick={() => prev && onChange(prev)}
        disabled={!prev}
        aria-label={t("prev")}
      >
        <ChevronLeftIcon className="i" />
      </button>
      <Select
        value={value ?? "year"}
        onValueChange={(v) => v !== null && onChange(v === "year" ? null : v)}
        items={{ year: t("year"), ...Object.fromEntries(rows.map((r) => [r.month, label(r)])) }}
      >
        <SelectTrigger className={cn(COMPTA_DD, "min-w-44")} aria-label={t("label")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false}>
          <SelectItem value="year">{t("year")}</SelectItem>
          {newestFirst.map((r) => (
            <SelectItem key={r.month} value={r.month}>
              {label(r)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <button
        type="button"
        className="ib jv-argent-c-b"
        onClick={() => next && onChange(next)}
        disabled={!next}
        aria-label={t("next")}
      >
        <ChevronRightIcon className="i" />
      </button>
    </div>
  );
}

/**
 * Résultat de l'exercice, ou du mois regardé (comparé au mois d'avant) — le
 * chiffre héros de la page, sur l'aplat `.mesh` de la maquette.
 */
function ResultCard({ data, month }: { data: ComptaOverview; month: string | null }) {
  const t = useTranslations("admin.money.Compta.kpi");
  const f = useComptaFormat();
  const { currency } = data;
  const recap = month ? buildComptaRecap(data.rows, month, month) : null;
  const v = recap
    ? {
        title: t("resultMonth", { month: f.month(month!) }),
        info: t("resultInfoMonth"),
        net: recap.net,
        creators: recap.creators,
        scans: recap.scans,
        other: recap.other,
        result: recap.result,
        incomplete: recap.incomplete,
      }
    : { title: t("result", { year: data.year }), info: t("resultInfo"), ...data.totals };
  const charges = v.creators + v.scans + v.other;
  return (
    <article className="mesh jv-argent-c-res">
      <svg className="grain" aria-hidden="true">
        <filter id="jv-argent-c-grain">
          <feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves={3} stitchTiles="stitch" />
          <feColorMatrix type="saturate" values="0" />
        </filter>
        <rect width="100%" height="100%" filter="url(#jv-argent-c-grain)" />
      </svg>
      <div className="mh">
        <span className="mic">
          <ScaleIcon className="i l" />
        </span>
        <div className="min-w-0">
          <h2 className="flex items-center gap-2">
            {v.title}
            <InfoTip label={t("resultInfoLabel")} className="text-white/60 hover:text-white">
              {v.info}
            </InfoTip>
          </h2>
          <p>
            {t("resultDetail", { net: f.signed(v.net, currency), charges: f.money(charges, currency) })}
            {recap?.previous && (
              <>
                {" · "}
                {t("resultPrevious", { month: f.month(recap.previous.from), amount: f.signed(recap.previous.result, currency) })}
              </>
            )}
          </p>
        </div>
      </div>
      <div className="mb">
        <div className="min-w-0">
          <div
            className={cn("mbig", v.result >= 0 ? "jv-argent-c-up" : "jv-argent-c-down")}
            data-testid="compta-result-total"
          >
            {f.signed(v.result, currency)}
          </div>
          <div className="jv-argent-c-mchips">
            <span className="mchip">
              {t("creators")} <b>{f.money(v.creators, currency)}</b>
            </span>
            <span className="mchip">
              {t("scans")} <b>{f.money(v.scans, currency)}</b>
            </span>
            <span className="mchip">
              {t("other")} <b>{f.money(v.other, currency)}</b>
            </span>
          </div>
          {recap?.inProgress && (
            <p className="jv-argent-c-mnote">
              <HourglassIcon className="size-3.5 shrink-0" aria-hidden />
              {t("inProgress")}
            </p>
          )}
          {v.incomplete && (
            <p className="jv-argent-c-mnote jv-argent-c-mwarn">
              <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
              {t("incomplete")}
            </p>
          )}
        </div>
      </div>
    </article>
  );
}

/** Solde Whop d'aujourd'hui ; les virements de l'exercice, ou du mois regardé. */
function BalanceCard({ data, month }: { data: ComptaOverview; month: string | null }) {
  const t = useTranslations("admin.money.Compta.kpi");
  const f = useComptaFormat();
  const { balance, currency } = data;
  const monthRow = month ? data.rows.find((r) => r.month === month) : undefined;
  const unconverted = balance.byCurrency.filter((b) => b.converted === null);
  return (
    <article className="card jv-argent-c-bal">
      <div className="ch">
        <h2 className="cti">
          {t("balance")}
          <InfoTip label={t("balanceInfoLabel")}>{t("balanceInfo")}</InfoTip>
        </h2>
      </div>
      <div className="kl">
        <div className="big m" data-testid="compta-balance">
          {balance.converted === null ? "—" : f.signed(balance.converted, currency)}
        </div>
        <span className="mut jv-argent-c-small">
          {monthRow
            ? t("transfersMonth", { amount: f.money(monthRow.ledger.transfersReceived, currency), month: f.month(monthRow.month) })
            : t("transfersYear", { amount: f.money(data.totals.transfersReceived, currency) })}
          {" · "}
          {balance.lastTransfer
            ? t("lastTransfer", {
                date: f.dayShort(parisDayKey(balance.lastTransfer.at)),
                amount: f.money(balance.lastTransfer.amount, balance.lastTransfer.currency),
              })
            : t("noTransfer")}
        </span>
      </div>
      {unconverted.length > 0 && (
        <p className="jv-argent-c-warn">
          {t("balanceUnconverted", {
            list: unconverted.map((b) => f.money(b.amount, b.currency)).join(" · "),
          })}
        </p>
      )}
    </article>
  );
}
