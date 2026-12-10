"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { CancelledRow } from "@/components/admin/CancelDue";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatMoney } from "@/lib/format-rate";
import { formatMoneyByCurrency, sumByCurrency, type MoneyByCurrency } from "@/lib/money-by-currency";
import { formatCycleRange } from "@/lib/pay-cycle";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";
import { Av } from "./Avatar";
import { CycleDetail } from "./CycleDetail";
import { IcArrowRight, IcChevronDown, IcSpinner, IcUndo } from "./icons";
import {
  dayKey,
  FEN,
  BTN,
  FEN_DESC,
  FEN_PIED,
  FEN_TITRE,
  partsOf,
  settledAmount,
  settledAt,
  startOfMonth,
  startOfWeek,
  type Payment,
} from "./model";

const NS = "admin.money.Paiements";

export type Periode = "semaine" | "mois" | "tout";

/** « 06/11 → 06/12 » — les bornes d'un cycle, jour et mois. */
export function shortRange(start: number, end: number, loc: string): string {
  const f = (ts: number) => new Date(ts).toLocaleDateString(loc, { day: "2-digit", month: "2-digit" });
  return `${f(start)} → ${f(end)}`;
}

/**
 * ANNULER un paiement posé par erreur — une fois, et une seule. La fenêtre
 * annonce l'e-mail de correction AVANT le clic : c'est le geste que l'admin
 * doit assumer.
 */
function RevertButton({ row, currency }: { row: Payment; currency?: string | null }) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  const showError = useConvexError();
  const revert = useProjectMutation(api.payments.revertCyclePayment);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Pas d'annulation possible : on DIT pourquoi, au survol et au lecteur d'écran.
  if (!row.canRevert || row.paymentId === null) {
    const raison =
      row.canRevert === false && row.paymentId !== null ? t("reglements.annulationUtilisee") : t("reglements.paye");
    return (
      <span className="ib sm jv-argent-ib-off" role="img" aria-label={raison} title={raison}>
        <IcUndo />
      </span>
    );
  }
  const paymentId = row.paymentId;

  async function submit() {
    setBusy(true);
    try {
      await revert({ id: paymentId });
      toast.success(t("revert.ok"));
      setOpen(false);
    } catch (e) {
      toast.error(showError(e, t("erreur")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="ib sm jv-argent-ib"
        aria-label={t("revert.bouton")}
        title={t("revert.bouton")}
        onClick={() => setOpen(true)}
        data-testid={`revert-${row.key}`}
      >
        <IcUndo />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className={FEN}>
          <DialogHeader>
            <DialogTitle className={FEN_TITRE}>{t("revert.titre", { name: row.creatorName })}</DialogTitle>
            <DialogDescription className={FEN_DESC}>
              {t("revert.description", {
                range: formatCycleRange(row.cycleStart, row.cycleEnd, loc),
                amount: formatMoney(row.totalDue, currency, loc),
              })}
            </DialogDescription>
          </DialogHeader>
          <p className="jv-argent-alert r">{t("revert.alerte", { name: row.creatorName })}</p>
          <DialogFooter className={FEN_PIED}>
            <Button className={BTN} variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              {t("revert.retour")}
            </Button>
            <Button className={BTN} variant="destructive" onClick={submit} disabled={busy}>
              {busy && <IcSpinner />}
              {t("revert.confirmer")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** UN CYCLE PAYÉ dans la liste : qui, quel cycle, combien ; le détail au clic. */
function PaidTx({ p, currency }: { p: Payment; currency?: string | null }) {
  const t = useTranslations(NS);
  const tc = useTranslations("admin.money.CancelDue");
  const loc = useIntlLocale();
  const [open, setOpen] = useState(false);
  const parts = partsOf(p);
  const noms = [
    parts.fixe > 0 ? t("reglements.partFixe") : null,
    parts.cpm > 0 ? tc("compoCpm") : null,
    parts.bonus > 0 ? t("reglements.partBonus") : null,
  ].filter((x): x is string => x !== null);
  const compo =
    noms.length >= 2 ? new Intl.ListFormat(loc, { type: "conjunction" }).format(noms) : null;
  return (
    <div data-testid={`cycle-${p.key}`} className="jv-argent-txw">
      <div className="tx">
        <Av name={p.creatorName} />
        <button
          type="button"
          className="txm jv-argent-txb"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <span className="n">{p.creatorName}</span>
          <span className="s">
            {t("reglements.cycle", { range: shortRange(p.cycleStart, p.cycleEnd, loc) })}
            {compo ? <span className="jv-argent-dot">{compo}</span> : null}
          </span>
        </button>
        <span className="m tabular-nums">{formatMoney(p.totalDue, currency, loc)}</span>
        <RevertButton row={p} currency={currency} />
      </div>
      {open && (
        <div className="jv-argent-txd">
          <p className="mut">
            {formatCycleRange(p.cycleStart, p.cycleEnd, loc)}
            {p.paidAt !== null && (
              <span className="jv-argent-dot">
                {t("reglements.payeLe", { date: new Date(p.paidAt).toLocaleDateString(loc) })}
              </span>
            )}
            {p.canRevert === false && p.paymentId !== null && (
              <span className="jv-argent-dot">{t("reglements.annulationUtilisee")}</span>
            )}
          </p>
          <CycleDetail p={p} currency={currency} />
        </div>
      )}
    </div>
  );
}

/**
 * « DERNIERS RÈGLEMENTS » — les cycles payés et les dûs effacés, groupés par
 * jour, sur la période choisie. C'est ici que vit l'annulation d'un paiement
 * et le rétablissement d'un dû effacé.
 */
export function Settlements({
  reglees,
  remaining,
  payCurrency,
  now,
  totalCycles,
  totalHistorique,
}: {
  reglees: Payment[];
  /** Ce qui reste à verser (pour la barre de progression). */
  remaining: MoneyByCurrency;
  payCurrency: string | null | undefined;
  now: number;
  totalCycles: number;
  totalHistorique: MoneyByCurrency;
}) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  const [periode, setPeriode] = useState<Periode>("semaine");
  const debut = periode === "semaine" ? startOfWeek(now) : periode === "mois" ? startOfMonth(now) : 0;
  const lignes = useMemo(() => reglees.filter((p) => settledAt(p) >= debut), [reglees, debut]);

  // Progression dans la devise principale : réglé sur la période contre ce qui reste.
  const regle = sumByCurrency(
    lignes.filter((p) => p.status === "paid").map((p) => ({ amount: settledAmount(p), currency: p.currency })),
  );
  const devise = remaining[0]?.currency ?? regle[0]?.currency ?? payCurrency ?? null;
  const regleP = regle.find((m) => m.currency === devise)?.amount ?? 0;
  const resteP = remaining.find((m) => m.currency === devise)?.amount ?? 0;
  const ratio = regleP + resteP > 0 ? (regleP / (regleP + resteP)) * 100 : 0;
  const regleTxt = formatMoney(regleP, devise, loc);
  const resteTxt = formatMoney(resteP, devise, loc);

  // Regroupement par jour (heure de qui regarde), du plus récent au plus ancien.
  const jours: { key: string; ts: number; rows: Payment[] }[] = [];
  for (const p of lignes) {
    const ts = settledAt(p);
    const k = dayKey(ts);
    const last = jours[jours.length - 1];
    if (last && last.key === k) last.rows.push(p);
    else jours.push({ key: k, ts, rows: [p] });
  }
  const hier = new Date(now);
  hier.setDate(hier.getDate() - 1);
  const titreJour = (ts: number) => {
    const d = new Date(ts).toLocaleDateString(loc, { weekday: "long", day: "numeric", month: "long" });
    if (dayKey(ts) === dayKey(now)) return t("reglements.aujourdhui", { date: d });
    if (dayKey(ts) === dayKey(hier.getTime())) return t("reglements.hier", { date: d });
    return d.charAt(0).toLocaleUpperCase(loc) + d.slice(1);
  };

  const libelles: Record<Periode, string> = {
    semaine: t("reglements.periode.semaine"),
    mois: t("reglements.periode.mois"),
    tout: t("reglements.periode.tout"),
  };
  const pgKey = periode === "semaine" ? "pg.semaine" : periode === "mois" ? "pg.mois" : "pg.tout";

  return (
    <section className="card" style={{ flex: "5 1 400px" }} aria-label={t("reglements.region")}>
      <div className="ch">
        <h2 className="cti">{t("reglements.titre")}</h2>
        <div className="ca">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button type="button" className="sp dd2 jv-argent-dd" aria-label={t("reglements.periodeAria", { periode: libelles[periode] })}>
                  {libelles[periode]}
                  <IcChevronDown />
                </button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuRadioGroup value={periode} onValueChange={(v) => setPeriode(v as Periode)}>
                {(Object.keys(libelles) as Periode[]).map((k) => (
                  <DropdownMenuRadioItem key={k} value={k}>
                    {libelles[k]}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div>
        <div className="pg" role="img" aria-label={t("pg.aria", { regles: regleTxt, restent: resteTxt })}>
          <i style={{ width: `${ratio.toFixed(1)}%` }} />
        </div>
        <div className="pgl">
          <span>
            <b className="tabular-nums">{regleTxt}</b> {t(pgKey)}
          </span>
          <span>
            <b className="tabular-nums">{resteTxt}</b> {t("pg.restent")}
          </span>
        </div>
      </div>
      <div className="lst jv-argent-lst">
        {jours.length === 0 ? (
          <p className="mut jv-argent-vide">{t("reglements.vide")}</p>
        ) : (
          jours.map((j) => (
            <div key={j.key} className="jv-argent-jour">
              <span className="gp">{titreJour(j.ts)}</span>
              {j.rows.map((p) =>
                p.status === "cancelled" ? (
                  <CancelledRow
                    key={p.key}
                    p={p}
                    currency={p.currency ?? payCurrency}
                    leading={<Av name={p.creatorName} />}
                  />
                ) : (
                  <PaidTx key={p.key} p={p} currency={p.currency ?? payCurrency} />
                ),
              )}
            </div>
          ))
        )}
      </div>
      <div className="foot">
        {periode !== "tout" ? (
          <button type="button" className="more" onClick={() => setPeriode("tout")}>
            {t("reglements.periode.tout")}
            <IcArrowRight className="i s" />
          </button>
        ) : (
          <span />
        )}
        <span className="tabular-nums">
          {t("historique", {
            count: totalCycles,
            total: formatMoneyByCurrency(totalHistorique, loc, payCurrency),
          })}
        </span>
      </div>
    </section>
  );
}
