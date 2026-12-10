"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  managerPayAllPeriods,
  managerPayByCreator,
  managerPeriodStatus,
  roundCents,
  sumManagerPayRows,
  type ManagerPeriodStatus,
} from "@/convex/managerCpm";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { convexErrorMessage } from "@/lib/convex-error";
import { formatMoney } from "@/lib/format-rate";
import { formatMoneyDate, formatNumber } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";

type Payload = NonNullable<FunctionReturnType<typeof api.managerPay.getMyManagerPay>>;

// Refonte noir/blanc. Les fenêtres Base UI sont rendues dans <body>, hors du
// conteneur `.jv` : leur contenu porte `jv` pour lire les jetons de la maquette.
const ALERTE =
  "jv gap-[18px] rounded-[28px] p-[26px] text-[15px] data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-[30rem]";
const ALERTE_TETE = "place-items-start text-left";
const ALERTE_TITRE = "text-[20px] leading-[1.25] font-semibold tracking-[-0.02em]";
const ALERTE_DESC = "text-[14.5px] leading-relaxed text-pretty text-[var(--jv-tx2)]";
const ALERTE_PIED =
  "-mx-[26px] -mb-[26px] mt-1 gap-2.5 rounded-b-[28px] border-[var(--jv-line)] bg-transparent px-[26px] pt-[18px] pb-[22px]";
const BTN = "h-10 rounded-full px-[18px] text-[14.5px] font-semibold";
/** La pilule `.sp.dd2` de la maquette (34 px) sur le déclencheur de la primitive. */
const PILULE =
  "data-[size=default]:h-[34px] w-56 rounded-full pl-3.5 pr-3 gap-1.5 text-[13.5px] font-medium text-[color:var(--jv-ctl-tx)]";

const ALL = "all";

/**
 * RELEVÉ DE RÉMUNÉRATION D'UN MANAGER — partagé par son écran (« Ma
 * rémunération ») et par la carte du superadmin (« Rôles et droits »). Les deux
 * lisent le même payload serveur et le rendent ici : un chiffre ne peut pas
 * différer selon qui le regarde.
 *
 * L'écran ADDITIONNE des montants déjà calculés par le serveur (une ligne par
 * créatrice × mois) ; il ne multiplie jamais un CPM par des vues.
 *
 * `admin` présent (superadmin seul) ⇒ boutons « Marquer payé » et « Annuler ».
 * Le manager voit les mêmes statuts, sans les gestes. Le serveur refuse ces
 * gestes à tout autre que le superadmin, bouton ou pas.
 */
export function ManagerPayReport({
  data,
  admin,
}: {
  data: Payload;
  admin?: { membershipId: Id<"memberships">; managerLabel: string };
}) {
  const tr = useTranslations("admin.money.ManagerPayReport");
  const loc = useIntlLocale();
  const [period, setPeriod] = useState<string>(ALL);

  const periods = useMemo(
    () => managerPayAllPeriods(data.rows, data.payouts),
    [data.rows, data.payouts],
  );
  const statuses = useMemo(
    () => periods.map((p) => managerPeriodStatus(data.rows, data.payouts, p)),
    [periods, data.rows, data.payouts],
  );
  const selected = period === ALL ? null : period;
  const totals = sumManagerPayRows(data.rows, selected);
  const scoped = statuses.filter((s) => selected === null || s.period === selected);
  const due = roundCents(scoped.reduce((s, x) => s + x.due, 0));
  const paid = roundCents(scoped.reduce((s, x) => s + x.paid, 0));
  const remaining = roundCents(scoped.reduce((s, x) => s + Math.max(0, x.remaining), 0));
  const byCreator = managerPayByCreator(data.rows, selected);
  const nameOf = new Map(data.creators.map((c) => [c.creatorId as string, c.name]));
  const creatorOf = new Map(data.creators.map((c) => [c.creatorId as string, c]));

  const money = (n: number) => formatMoney(n, data.currency, loc);
  const cpmLabel = (cpm: number) => tr("cpmValeur", { cpm: money(cpm) });
  // Le taux d'AUJOURD'HUI, et depuis quand s'il a changé : les vidéos d'avant
  // restent à l'ancien taux, le relevé doit permettre de le relire.
  const cpmCell = (creatorId: string) => {
    const c = creatorOf.get(creatorId);
    if (!c) return "—";
    const last = c.history[c.history.length - 1];
    const prev = c.history[c.history.length - 2];
    const date = last?.from != null ? formatMoneyDate(last.from, loc) : null;
    return (
      <>
        <span className="block">
          {c.cpm > 0 ? cpmLabel(c.cpm) : tr("cpmArrete", { date: date ?? "—" })}
        </span>
        {c.cpm > 0 && date && (
          <span className="mut3 block text-[12.5px]">
            {prev
              ? tr("cpmDepuis", { date, ancien: money(prev.cpm) })
              : tr("cpmDepuisSeul", { date })}
          </span>
        )}
      </>
    );
  };
  const monthLabel = (p: string) => {
    const [y, m] = p.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString(loc, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    });
  };

  // Les créatrices sans aucune vidéo sur la période restent listées : un taux
  // posé qui ne rapporte rien doit se voir, pas disparaître.
  const creatorRows = [
    ...byCreator,
    ...data.creators
      .filter((c) => !byCreator.some((b) => b.creatorId === c.creatorId))
      .map((c) => ({
        creatorId: c.creatorId as string,
        videos: 0,
        payableViews: 0,
        totalViews: 0,
        amount: 0,
      })),
  ];

  return (
    <div className="jv-argent-mpr">
      <div className="jv-argent-mpr-per">
        <span className="mut">{tr("periode")}</span>
        <Select value={period} onValueChange={(v) => v && setPeriod(v)}>
          <SelectTrigger className={PILULE} aria-label={tr("periode")}>
            <SelectValue>
              {period === ALL ? tr("toutesPeriodes") : monthLabel(period)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start">
            <SelectItem value={ALL}>{tr("toutesPeriodes")}</SelectItem>
            {periods.map((p) => (
              <SelectItem key={p} value={p}>
                {monthLabel(p)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="tiles jv-argent-mpr-tiles">
        <Stat label={tr("remuneration")} value={money(due)} strong />
        <Stat label={tr("dejaVerse")} value={money(paid)} />
        <Stat
          label={tr("resteAPayer")}
          value={money(remaining)}
          tone={remaining > 0 ? "amber" : "default"}
        />
      </div>

      <div className="tw">
        <table className="tb">
          <thead>
            <tr>
              <th scope="col">{tr("creatrice")}</th>
              <th scope="col" className="nu hidden sm:table-cell">{tr("videos")}</th>
              <th scope="col" className="nu">{tr("vuesPayees")}</th>
              <th scope="col" className="nu hidden sm:table-cell">{tr("vuesTotales")}</th>
              <th scope="col" className="nu hidden sm:table-cell">{tr("cpm")}</th>
              <th scope="col" className="nu">{tr("montant")}</th>
            </tr>
          </thead>
          <tbody>
            {creatorRows.map((r) => (
              <tr key={r.creatorId}>
                <td className="max-w-32 truncate font-medium sm:max-w-56">
                  {nameOf.get(r.creatorId) ?? "—"}
                </td>
                <td className="nu hidden tabular-nums sm:table-cell">
                  {formatNumber(r.videos, loc)}
                </td>
                <td className="nu tabular-nums">{formatNumber(r.payableViews, loc)}</td>
                <td className="nu mut hidden tabular-nums sm:table-cell">
                  {formatNumber(r.totalViews, loc)}
                </td>
                <td className="nu mut hidden sm:table-cell">{cpmCell(r.creatorId)}</td>
                <td className="nu font-semibold tabular-nums">{money(r.amount)}</td>
              </tr>
            ))}
            <tr className="jv-argent-mpr-tot">
              <td>{tr("total")}</td>
              <td className="nu hidden tabular-nums sm:table-cell">
                {formatNumber(totals.videos, loc)}
              </td>
              <td className="nu tabular-nums">{formatNumber(totals.payableViews, loc)}</td>
              <td className="nu mut hidden tabular-nums sm:table-cell">
                {formatNumber(totals.totalViews, loc)}
              </td>
              <td className="hidden sm:table-cell" />
              <td className="nu tabular-nums">{money(totals.amount)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {periods.length > 0 && (
        <section className="jv-argent-mpr-sec">
          <h3 className="jv-argent-mpr-h">{tr("parMois")}</h3>
          <div className="tw">
            <table className="tb">
              <thead>
                <tr>
                  <th scope="col">{tr("mois")}</th>
                  <th scope="col" className="nu hidden sm:table-cell">{tr("vuesPayees")}</th>
                  <th scope="col" className="nu">{tr("montant")}</th>
                  <th scope="col" className="nu hidden sm:table-cell">{tr("verse")}</th>
                  <th scope="col" className="nu">{tr("statut")}</th>
                  {admin && <th scope="col" />}
                </tr>
              </thead>
              <tbody>
                {statuses.map((st) => (
                  <MonthRow
                    key={st.period}
                    st={st}
                    views={sumManagerPayRows(data.rows, st.period).payableViews}
                    label={monthLabel(st.period)}
                    money={money}
                    admin={admin}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {data.payouts.length > 0 && (
        <PayoutHistory data={data} monthLabel={monthLabel} money={money} admin={admin} />
      )}

      {totals.videos === 0 && <p className="mut text-[14px]">{tr("aucuneVideo")}</p>}
      <p className="jv-argent-note">{tr("explication")}</p>
      <p className="jv-argent-note">{tr("explicationVersements")}</p>
    </div>
  );
}

/** Une ligne de mois : dû, versé, statut, et le geste « Marquer payé ». */
function MonthRow({
  st,
  views,
  label,
  money,
  admin,
}: {
  st: ManagerPeriodStatus;
  views: number;
  label: string;
  money: (n: number) => string;
  admin?: { membershipId: Id<"memberships">; managerLabel: string };
}) {
  const tr = useTranslations("admin.money.ManagerPayReport");
  const loc = useIntlLocale();
  const payer = useProjectMutation(api.managerPay.markManagerPeriodPaid);
  const [ouvert, setOuvert] = useState(false);
  const [busy, setBusy] = useState(false);
  // Le mois en cours et le précédent peuvent encore gagner des vues (fenêtre de
  // 30 jours) : on le dit AVANT de payer, pas après.
  const now = new Date();
  const ouvertEncore =
    st.period >= new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
      .toISOString()
      .slice(0, 7);

  async function go() {
    if (!admin) return;
    setBusy(true);
    try {
      await payer({
        membershipId: admin.membershipId,
        period: st.period,
        expectedAmount: st.remaining,
      });
      toast.success(tr("versementEnregistre", { montant: money(st.remaining), mois: label }));
      setOuvert(false);
    } catch (e) {
      toast.error(convexErrorMessage(e, tr("echecVersement")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <tr>
      <td className="capitalize">{label}</td>
      <td className="nu hidden tabular-nums sm:table-cell">{formatNumber(views, loc)}</td>
      <td className="nu font-semibold tabular-nums">{money(st.due)}</td>
      <td className="nu mut hidden tabular-nums sm:table-cell">{money(st.paid)}</td>
      <td className="nu">
        <StatusBadge st={st} money={money} />
      </td>
      {admin && (
        <td className="nu">
          {st.remaining > 0 && (
            <button type="button" className="sp jv-argent-sp" onClick={() => setOuvert(true)}>
              {tr("marquerPaye")}
            </button>
          )}
          <AlertDialog open={ouvert} onOpenChange={setOuvert}>
            <AlertDialogContent className={ALERTE}>
              <AlertDialogHeader className={ALERTE_TETE}>
                <AlertDialogTitle className={ALERTE_TITRE}>
                  {tr("confirmTitre", { montant: money(st.remaining), mois: label })}
                </AlertDialogTitle>
                <AlertDialogDescription className={ALERTE_DESC}>
                  {tr("confirmCorps", { manager: admin.managerLabel })}
                  {ouvertEncore && <> {tr("confirmMoisOuvert")}</>}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter className={ALERTE_PIED}>
                <AlertDialogCancel className={BTN} disabled={busy}>
                  {tr("annuler")}
                </AlertDialogCancel>
                <AlertDialogAction className={BTN} onClick={go} disabled={busy}>
                  {tr("confirmer")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </td>
      )}
    </tr>
  );
}

function StatusBadge({
  st,
  money,
}: {
  st: ManagerPeriodStatus;
  money: (n: number) => string;
}) {
  const tr = useTranslations("admin.money.ManagerPayReport");
  if (st.state === "paid") {
    return <span className="st ok">{tr("etatPaye")}</span>;
  }
  if (st.state === "overpaid") {
    return <span className="st n">{tr("etatTropPercu", { montant: money(-st.remaining) })}</span>;
  }
  if (st.state === "partial") {
    return <span className="st w">{tr("etatReste", { montant: money(st.remaining) })}</span>;
  }
  if (st.remaining === 0) return <span className="dim2">—</span>;
  return <span className="st w">{tr("etatAPayer")}</span>;
}

/** L'historique des versements — avec « Annuler » pour le superadmin. */
function PayoutHistory({
  data,
  monthLabel,
  money,
  admin,
}: {
  data: Payload;
  monthLabel: (p: string) => string;
  money: (n: number) => string;
  admin?: { membershipId: Id<"memberships">; managerLabel: string };
}) {
  const tr = useTranslations("admin.money.ManagerPayReport");
  const loc = useIntlLocale();
  const annuler = useProjectMutation(api.managerPay.cancelManagerPayout);
  const [aAnnuler, setAAnnuler] = useState<Payload["payouts"][number] | null>(null);

  async function go() {
    if (!aAnnuler) return;
    try {
      await annuler({ payoutId: aAnnuler._id });
      toast.success(tr("versementAnnule"));
    } catch (e) {
      toast.error(convexErrorMessage(e, tr("echecAnnulation")));
    } finally {
      setAAnnuler(null);
    }
  }

  return (
    <section className="jv-argent-mpr-sec">
      <h3 className="jv-argent-mpr-h">{tr("versements")}</h3>
      <div className="tw">
        <table className="tb">
          <thead>
            <tr>
              <th scope="col">{tr("date")}</th>
              <th scope="col">{tr("mois")}</th>
              <th scope="col" className="nu">{tr("montant")}</th>
              {admin && <th scope="col" />}
            </tr>
          </thead>
          <tbody>
            {data.payouts.map((p) => (
              <tr key={p._id} className={cn(p.cancelled && "jv-argent-mpr-off")}>
                <td className="tabular-nums">{formatMoneyDate(p.paidAt, loc)}</td>
                <td className="capitalize">{monthLabel(p.period)}</td>
                <td className="nu tabular-nums">
                  <span className={cn(p.cancelled ? "line-through" : "font-semibold")}>
                    {money(p.amount)}
                  </span>
                  {p.cancelled && <span className="tg jv-argent-k0 ml-2">{tr("annule")}</span>}
                </td>
                {admin && (
                  <td className="nu">
                    {!p.cancelled && (
                      <button type="button" className="sp jv-argent-sp" onClick={() => setAAnnuler(p)}>
                        {tr("annuler")}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <AlertDialog open={aAnnuler !== null} onOpenChange={(o) => !o && setAAnnuler(null)}>
        <AlertDialogContent className={ALERTE}>
          <AlertDialogHeader className={ALERTE_TETE}>
            <AlertDialogTitle className={ALERTE_TITRE}>
              {tr("annulerTitre", {
                montant: aAnnuler ? money(aAnnuler.amount) : "",
                mois: aAnnuler ? monthLabel(aAnnuler.period) : "",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription className={ALERTE_DESC}>
              {tr("annulerCorps")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className={ALERTE_PIED}>
            <AlertDialogCancel className={BTN}>{tr("garder")}</AlertDialogCancel>
            <AlertDialogAction className={BTN} onClick={go}>
              {tr("annulerVersement")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function Stat({
  label,
  value,
  strong,
  tone = "default",
}: {
  label: string;
  value: string;
  strong?: boolean;
  tone?: "default" | "amber";
}) {
  return (
    <div className="tile">
      <div className="tl">{label}</div>
      <div
        className={cn(
          "tv tabular-nums",
          strong && "jv-argent-mpr-strong",
          tone === "amber" && "jv-argent-warn",
        )}
      >
        {value}
      </div>
    </div>
  );
}
