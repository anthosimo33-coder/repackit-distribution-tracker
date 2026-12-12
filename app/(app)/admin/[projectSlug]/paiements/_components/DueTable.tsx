"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import { useProjectMutation } from "@/components/project/use-project-convex";
import { CancelDueButton } from "@/components/admin/CancelDue";
import { InfoTip } from "@/components/InfoTip";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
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
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatMoney } from "@/lib/format-rate";
import { formatMoneyByCurrency, type MoneyByCurrency } from "@/lib/money-by-currency";
import { formatCycleRange } from "@/lib/pay-cycle";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";
import { cn } from "@/lib/utils";
import { isBulkPayable } from "@/convex/paymentsView";
import { Av } from "./Avatar";
import { CycleDetail, VideoBonusOpenSentence } from "./CycleDetail";
import {
  IcArrowDown,
  IcArrowUp,
  IcCheck,
  IcChevronDown,
  IcClock,
  IcDotsH,
  IcSort,
  IcSpinner,
  IcWarn,
} from "./icons";
import {
  FEN,
  BTN,
  FEN_DESC,
  FEN_PIED,
  FEN_TITRE,
  groupStatus,
  isClosedDue,
  METHOD_NAMES,
  payablesOf,
  round2,
  sumParts,
  type CreatorGroup,
  type Payment,
} from "./model";

const NS = "admin.money.Paiements";

export type Filtre = "tous" | "clos" | "sansMoyen";
export type TriCle = "createur" | "cycle" | "reste";
export type Tri = { cle: TriCle; sens: "asc" | "desc" };

/**
 * ACOMPTE — verser une partie d'un cycle encore ouvert. Le cycle ne se ferme
 * pas et son montant continue de suivre les vues : la fenêtre le DIT.
 */
function AdvanceButton({ row, currency }: { row: Payment; currency?: string | null }) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  const showError = useConvexError();
  const recordAdvance = useProjectMutation(api.payments.recordAdvance);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = Number(amount.replace(",", "."));
  const valide = Number.isFinite(parsed) && parsed > 0;
  const dejaVerse = row.advances.reduce((s, a) => s + a.amount, 0);
  const inputId = `advance-amount-${row.key}`;

  async function submit() {
    setBusy(true);
    try {
      await recordAdvance({ creatorId: row.creatorId, cycleIndex: row.cycleIndex, amount: parsed });
      toast.success(t("avance.ok", { amount: formatMoney(parsed, currency, loc) }));
      setOpen(false);
      setAmount("");
    } catch (e) {
      toast.error(showError(e, t("erreur")));
    } finally {
      setBusy(false);
    }
  }

  const ligne = (label: string, v: number) => (
    <li className="jv-argent-li">
      <span>{label}</span>
      <b>{formatMoney(v, currency, loc)}</b>
    </li>
  );

  return (
    <>
      <button
        type="button"
        className="sp jv-argent-sp"
        onClick={() => setOpen(true)}
        data-testid={`advance-${row.key}`}
      >
        {t("avance.bouton")}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className={FEN}>
          <DialogHeader>
            <DialogTitle className={FEN_TITRE}>{t("avance.titre", { name: row.creatorName })}</DialogTitle>
            <DialogDescription className={FEN_DESC}>
              {t("avance.description", { range: formatCycleRange(row.cycleStart, row.cycleEnd, loc) })}
            </DialogDescription>
          </DialogHeader>
          <div className="jv-argent-field">
            <label htmlFor={inputId}>{t("avance.montant")}</label>
            <Input
              id={inputId}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              placeholder={formatMoney(0, null, loc)}
              autoFocus
            />
          </div>
          <ul className="jv-argent-recap">
            {ligne(t("avance.du"), row.totalDue)}
            {ligne(t("avance.deja"), dejaVerse)}
            {ligne(
              t("avance.reste"),
              Math.max(0, Math.round((row.remainingDue - (valide ? parsed : 0)) * 100) / 100),
            )}
          </ul>
          <DialogFooter className={FEN_PIED}>
            <Button className={BTN} variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              {t("avance.annuler")}
            </Button>
            <Button className={BTN} onClick={submit} disabled={busy || !valide}>
              {busy && <IcSpinner />}
              {t("avance.enregistrer")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * « Payer » un cycle, sans fenêtre : le montant montré est celui que la
 * mutation gèle (elle refuse un autre chiffre et l'écran se met à jour).
 */
function MarkPaidButton({
  p,
  currency,
  go,
  disabled,
}: {
  p: Payment;
  currency?: string | null;
  go: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  const showError = useConvexError();
  const markCyclePaid = useProjectMutation(api.payments.markCyclePaid);
  const [busy, setBusy] = useState(false);
  const avances = p.advances.reduce((s, a) => s + a.amount, 0);

  async function onMarkPaid() {
    setBusy(true);
    try {
      const r = await markCyclePaid({
        creatorId: p.creatorId,
        cycleIndex: p.cycleIndex,
        expectedTotalDue: p.totalDue,
      });
      if (r.ok) toast.success(t("cyclePaye"));
      else if (r.amountChanged) {
        toast.error(
          t("montantChange", {
            seen: formatMoney(r.amountChanged.seen, currency, loc),
            current: formatMoney(r.amountChanged.current, currency, loc),
          }),
        );
      }
    } catch (e) {
      toast.error(showError(e, t("erreur")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      className={cn("sp jv-argent-sp", go && "go")}
      onClick={onMarkPaid}
      disabled={busy || disabled}
      data-testid={`mark-paid-${p.key}`}
    >
      {busy && <IcSpinner />}
      {avances > 0 ? t("solder") : t("payer")}
    </button>
  );
}

/** Un cycle ouvert dans le détail déplié d'un créateur. */
function CycleBlock({
  p,
  currency,
  multi,
  showMarkPaid,
  checked,
  onToggle,
  selectionDisabled,
  closed,
}: {
  p: Payment;
  currency?: string | null;
  multi: boolean;
  showMarkPaid: boolean;
  checked: boolean;
  onToggle: () => void;
  selectionDisabled: boolean;
  closed: boolean;
}) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  const avances = round2(p.advances.reduce((s, a) => s + a.amount, 0));
  const nonMesurees = p.pricingBreakdown?.unmeasuredPayablePosts ?? 0;
  const nonPayees = p.pricingBreakdown?.blockedMissions ?? 0;
  const bonusOuverts = p.pricingBreakdown?.videoBonusStillOpen ?? 0;
  const range = formatCycleRange(p.cycleStart, p.cycleEnd, loc);

  return (
    <div className="jv-argent-cyc" data-testid={`cycle-${p.key}`}>
      <div className="jv-argent-cyh">
        {multi && isBulkPayable(p) && (
          <Checkbox
            checked={checked}
            onCheckedChange={onToggle}
            disabled={selectionDisabled}
            aria-label={t("selectionnerCycle", { range })}
          />
        )}
        <span className="jv-argent-cyt">{range}</span>
        <span className="jv-argent-tags">
          {/* Plusieurs cycles ouverts : la ligne ne dit le statut que du plus
              pressant, chaque cycle clos le dit donc lui-même. */}
          {multi && closed && (
            <span className="tg a" data-testid={`cycle-closed-${p.key}`}>
              {t("statut.clos", {
                date: new Date(p.cycleEnd).toLocaleDateString(loc, { day: "2-digit", month: "2-digit" }),
              })}
            </span>
          )}
          {avances > 0 && (
            <span
              className="tg v"
              title={p.advances
                .map((a) =>
                  t("avance.badgeTitre", {
                    amount: formatMoney(a.amount, currency, loc),
                    date: new Date(a.at).toLocaleDateString(loc),
                  }),
                )
                .join(" · ")}
              data-testid={`advance-badge-${p.key}`}
            >
              {t("tag.acompte", {
                amount: formatMoney(avances, currency, loc),
                total: formatMoney(p.totalDue, currency, loc),
              })}
            </span>
          )}
          {nonMesurees > 0 && (
            <span className="tg a" title={t("tag.nonMesureesTitre", { count: nonMesurees })}>
              {t("tag.nonMesurees", { count: nonMesurees })}
            </span>
          )}
          {nonPayees > 0 && (
            <span
              className="tg r"
              title={t("tag.nonPayeesTitre", { count: nonPayees })}
              data-testid={`blocked-missions-${p.key}`}
            >
              {t("tag.nonPayees", { count: nonPayees })}
            </span>
          )}
          {p.rushCount !== null && <span className="tg jv-argent-k0">{t("tag.rush", { count: p.rushCount })}</span>}
        </span>
        <span className="jv-argent-cym tabular-nums">
          <b>{formatMoney(p.remainingDue, currency, loc)}</b>
          {avances > 0 && <span className="mut3">{t("surTotal", { amount: formatMoney(p.totalDue, currency, loc) })}</span>}
        </span>
        <span className="jv-argent-cya">
          <AdvanceButton row={p} currency={currency} />
          {showMarkPaid && <MarkPaidButton p={p} currency={currency} go={closed} />}
        </span>
      </div>
      {bonusOuverts > 0 && (
        <p className="jv-argent-bo" data-testid={`video-bonus-open-${p.key}`}>
          <VideoBonusOpenSentence count={bonusOuverts} />
        </p>
      )}
      <CycleDetail p={p} currency={currency} />
    </div>
  );
}

/** Une ligne « À payer » : un créateur, son total, son statut, ses gestes ; son détail en dessous. */
function GroupRows({
  g,
  currency,
  now,
  resteEcran,
  selected,
  onToggleCycle,
  onToggleCreator,
  onPayAll,
  selectionDisabled,
}: {
  g: CreatorGroup;
  currency: string | null | undefined;
  now: number;
  resteEcran: number;
  selected: Set<string>;
  onToggleCycle: (key: string) => void;
  onToggleCreator: () => void;
  onPayAll: () => void;
  selectionDisabled: boolean;
}) {
  const t = useTranslations(NS);
  const loc = useIntlLocale();
  const [open, setOpen] = useState(false);
  const payables = payablesOf(g);
  const nChoisis = payables.filter((c) => selected.has(c.key)).length;
  const coche = payables.length > 0 && nChoisis === payables.length;
  const partiel = nChoisis > 0 && !coche;
  const parts = sumParts(g.cycles);
  const statut = groupStatus(g, now);
  const go = statut.kind === "closed";
  const multi = g.cycles.length > 1;
  // La ligne dit les cycles qui DOIVENT quelque chose (le cycle en cours à 0 ne
  // fait pas « 2 cycles ») ; le détail déplié les montre tous.
  const dus = g.cycles.filter((c) => c.remainingDue > 0);
  const vus = dus.length > 0 ? dus : g.cycles;
  const debut = Math.min(...vus.map((c) => c.cycleStart));
  const fin = Math.max(...vus.map((c) => c.cycleEnd));
  // Le « Payer » de la ligne : le cycle payable s'il est seul (paiement direct,
  // sans fenêtre), sinon le « Tout payer » d'avant — tous ses cycles payables,
  // via le récap chiffré. La refonte ne change pas ce qui part en paiement.
  const cible = payables;
  const seul = !multi ? g.cycles[0] : cible.length === 1 ? cible[0] : null;
  const payerTout = multi && cible.length > 1;
  const jj = (ts: number) => new Date(ts).toLocaleDateString(loc, { day: "2-digit", month: "2-digit" });
  const cell = (v: number) =>
    v > 0 ? <td className="nu tabular-nums">{formatMoney(v, currency, loc)}</td> : <td className="nu dim2">—</td>;
  const methode = g.paymentMethod ? (METHOD_NAMES[g.paymentMethod] ?? t("moyenAutre")) : null;
  const detailId = `pay-detail-${g.creatorId}-${g.currency ?? ""}`;

  return (
    <tbody data-testid={`creator-card-${g.creatorId}`} className={cn(open && "jv-argent-open")}>
      <tr className="jv-argent-tr">
        <th scope="row">
          <span className="who">
            <button
              type="button"
              role="checkbox"
              aria-checked={partiel ? "mixed" : coche}
              aria-label={t("selectionner", { name: g.creatorName })}
              className={cn("jv-argent-pick", (coche || partiel) && "on")}
              onClick={onToggleCreator}
              disabled={selectionDisabled || payables.length === 0}
            >
              <Av name={g.creatorName} />
              <span className="jv-argent-tick" aria-hidden>
                <IcCheck />
              </span>
            </button>
            <button
              type="button"
              className="jv-argent-name"
              aria-expanded={open}
              aria-controls={detailId}
              onClick={() => setOpen((v) => !v)}
            >
              {g.creatorName}
              <IcChevronDown className="i s jv-argent-chev" />
            </button>
          </span>
        </th>
        <td className="cy tabular-nums">
          {`${jj(debut)} → ${jj(fin)}`}
          {vus.length > 1 && <em>{` · ${t("nCycles", { count: vus.length })}`}</em>}
        </td>
        <td className={cn(!methode && "neg")}>{methode ?? t("moyenAucun")}</td>
        {cell(parts.fixe)}
        {cell(parts.cpm)}
        {cell(parts.bonus)}
        <td className="nu tabular-nums">
          <b>{formatMoney(g.remaining, currency, loc)}</b>
        </td>
        <td>
          {statut.kind === "noMethod" ? (
            <span className="st r">
              <IcWarn />
              {t("statut.sansMoyen")}
            </span>
          ) : statut.kind === "closed" ? (
            <span className="st w">
              <IcClock />
              {t("statut.clos", { date: jj(statut.at) })}
            </span>
          ) : statut.kind === "today" ? (
            <span className="st v">
              <IcClock />
              {t("statut.aujourdhui", {
                h: String(new Date(statut.at).getHours()),
                m: String(new Date(statut.at).getMinutes()).padStart(2, "0"),
              })}
            </span>
          ) : (
            <span className="st n">
              <i />
              {t("statut.enCours")}
            </span>
          )}
        </td>
        <td className="nu">
          <span className="jv-argent-acts">
            {seul ? (
              <MarkPaidButton p={seul} currency={currency} go={go} disabled={selectionDisabled} />
            ) : payerTout ? (
              <button
                type="button"
                className={cn("sp jv-argent-sp", go && "go")}
                onClick={onPayAll}
                disabled={selectionDisabled}
                data-testid={`pay-all-${g.creatorId}`}
              >
                {t("payer")}
              </button>
            ) : null}
            {/* EFFACER LE DÛ — on ne le paiera pas (séparation, clause du contrat). */}
            <CancelDueButton
              creatorName={g.creatorName}
              cycles={payables}
              currency={currency}
              resteEcran={resteEcran}
              disabled={selectionDisabled}
            />
          </span>
        </td>
      </tr>
      <tr className="jv-argent-dr" id={detailId} hidden={!open}>
        <td colSpan={9}>
          <div className="jv-argent-drin">
            <p className="jv-argent-coord">
              <span className="mut3">{t("coordonnees")}</span>
              <span className="jv-argent-ell">
                {g.paymentMethod
                  ? `${methode}${g.paymentDetails ? ` · ${g.paymentDetails}` : ""}`
                  : t("methodeNonRenseignee")}
              </span>
              <span className="mut3 jv-argent-dot">{t("cyclesOuverts", { count: g.cycles.length })}</span>
            </p>
            {g.cycles.map((p) => (
              <CycleBlock
                key={p.key}
                p={p}
                currency={currency}
                multi={multi}
                showMarkPaid={multi && p.key !== seul?.key}
                checked={selected.has(p.key)}
                onToggle={() => onToggleCycle(p.key)}
                selectionDisabled={selectionDisabled}
                closed={isClosedDue(p, now)}
              />
            ))}
          </div>
        </td>
      </tr>
    </tbody>
  );
}

/**
 * « À PAYER » — un créateur par ligne : un virement se fait à une PERSONNE.
 * Filtres (tous, cycle clos, sans moyen), tri par colonne, sélection en masse
 * par l'avatar ; les créateurs à zéro sont repliés dans le pied, pas supprimés.
 */
export function DueTable({
  groups,
  zeroGroups,
  zerosOpen,
  onToggleZeros,
  counts,
  filtre,
  onFiltre,
  tri,
  onTri,
  now,
  payCurrency,
  resteEcranEn,
  selected,
  onToggleCycle,
  onToggleCreator,
  onPayAll,
  busy,
  selectedCount,
  selectedTotal,
  payableCount,
  allSelected,
  onToggleAll,
  onClearSelection,
  onBulkPay,
  aVerser,
}: {
  groups: CreatorGroup[];
  zeroGroups: CreatorGroup[];
  zerosOpen: boolean;
  onToggleZeros: () => void;
  counts: Record<Filtre, number>;
  filtre: Filtre;
  onFiltre: (f: Filtre) => void;
  tri: Tri;
  onTri: (cle: TriCle) => void;
  now: number;
  payCurrency: string | null | undefined;
  resteEcranEn: (currency: string | null) => number;
  selected: Set<string>;
  onToggleCycle: (key: string) => void;
  onToggleCreator: (g: CreatorGroup) => void;
  onPayAll: (g: CreatorGroup) => void;
  busy: boolean;
  selectedCount: number;
  selectedTotal: MoneyByCurrency;
  payableCount: number;
  allSelected: boolean;
  onToggleAll: () => void;
  onClearSelection: () => void;
  onBulkPay: () => void;
  aVerser: MoneyByCurrency;
}) {
  const t = useTranslations(NS);
  const tc = useTranslations("admin.money.CancelDue");
  const loc = useIntlLocale();

  const chip = (f: Filtre, label: string) => (
    <button
      key={f}
      type="button"
      className={cn("fc", filtre === f && "on")}
      aria-pressed={filtre === f}
      onClick={() => onFiltre(f)}
    >
      {label} <b className="tabular-nums">{counts[f]}</b>
    </button>
  );

  const th = (cle: TriCle, label: string, className?: string) => {
    const on = tri.cle === cle;
    return (
      <th
        scope="col"
        className={cn(className, on && "on")}
        aria-sort={on ? (tri.sens === "asc" ? "ascending" : "descending") : "none"}
      >
        <button type="button" className="so jv-argent-so" onClick={() => onTri(cle)}>
          {label}
          {on ? tri.sens === "asc" ? <IcArrowUp /> : <IcArrowDown /> : <IcSort />}
        </button>
      </th>
    );
  };

  const rowsFor = (gs: CreatorGroup[]) =>
    gs.map((g) => (
      <GroupRows
        key={`${g.creatorId}|${g.currency ?? ""}`}
        g={g}
        currency={g.currency ?? payCurrency}
        now={now}
        resteEcran={resteEcranEn(g.currency)}
        selected={selected}
        onToggleCycle={onToggleCycle}
        onToggleCreator={() => onToggleCreator(g)}
        onPayAll={() => onPayAll(g)}
        selectionDisabled={busy}
      />
    ));

  return (
    <section className="card" aria-label={t("table.region")} id="jv-argent-a-payer">
      <div className="ch">
        <h2 className="cti">{t("table.titre")}</h2>
        <div className="chips" role="group" aria-label={t("table.filtres")}>
          {chip("tous", t("filtres.tous"))}
          {chip("clos", t("filtres.clos"))}
          {chip("sansMoyen", t("filtres.sansMoyen"))}
        </div>
        <div className="ca">
          {selectedCount > 0 && (
            <>
              <button type="button" className="sp jv-argent-sp" onClick={onClearSelection} disabled={busy}>
                {t("toutDeselectionner")}
              </button>
              <button
                type="button"
                className="sp go jv-argent-sp"
                onClick={onBulkPay}
                disabled={busy}
                data-testid="bulk-mark-paid"
              >
                {busy && <IcSpinner />}
                {t("payerSelection", {
                  count: selectedCount,
                  amount: formatMoneyByCurrency(selectedTotal, loc, payCurrency),
                })}
              </button>
            </>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <button type="button" className="ib sm" aria-label={t("plusOptions")}>
                  <IcDotsH />
                </button>
              }
            />
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onToggleAll} disabled={busy || payableCount === 0} data-testid="select-all-due">
                {allSelected ? t("toutDeselectionner") : t("toutDu", { count: payableCount })}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="tw">
        <table className="tb jv-argent-tb">
          <thead>
            <tr>
              {th("createur", t("col.createur"))}
              <th
                scope="col"
                className={cn(tri.cle === "cycle" && "on")}
                aria-sort={tri.cle === "cycle" ? (tri.sens === "asc" ? "ascending" : "descending") : "none"}
              >
                <span className="jv-argent-thi">
                  <button type="button" className="so jv-argent-so" onClick={() => onTri("cycle")}>
                    {t("col.cycle")}
                    {tri.cle === "cycle" ? tri.sens === "asc" ? <IcArrowUp /> : <IcArrowDown /> : <IcSort />}
                  </button>
                  <InfoTip label={t("cyclesInfoLabel")}>{t("cyclesInfo")}</InfoTip>
                </span>
              </th>
              <th scope="col">{t("col.moyen")}</th>
              <th scope="col" className="nu">
                {t("col.fixe")}
              </th>
              <th scope="col" className="nu">
                {tc("compoCpm")}
              </th>
              <th scope="col" className="nu">
                {t("col.bonus")}
              </th>
              {th("reste", t("col.reste"), "nu")}
              <th scope="col">{t("col.statut")}</th>
              <th scope="col" className="nu">
                {t("col.actions")}
              </th>
            </tr>
          </thead>
          {rowsFor(groups)}
          {zerosOpen && rowsFor(zeroGroups)}
        </table>
        {groups.length === 0 && !(zerosOpen && zeroGroups.length > 0) && (
          <p className="mut jv-argent-vide">{t("filtreVide")}</p>
        )}
      </div>
      <div className="foot">
        {zeroGroups.length > 0 ? (
          <button
            type="button"
            className="more jv-argent-zeros"
            onClick={onToggleZeros}
            aria-expanded={zerosOpen}
            data-testid="zeros-fold"
          >
            <IcChevronDown className={cn("i s jv-argent-chev", zerosOpen && "up")} />
            <span>
              {t("zeros", { count: zeroGroups.length, zero: formatMoney(0, payCurrency, loc) })}
            </span>
            <span className="mut3 jv-argent-ell">{`— ${zeroGroups.map((g) => g.creatorName).join(", ")}`}</span>
          </button>
        ) : (
          <span />
        )}
        <span>
          {t("totalAVerser")}{" "}
          <b className="mut tabular-nums">{formatMoneyByCurrency(aVerser, loc, payCurrency, " + ")}</b>
        </span>
      </div>
    </section>
  );
}

/** Le récap chiffré avant un paiement en masse — c'est de l'argent. */
export function BulkPayDialog({
  open,
  onOpenChange,
  busy,
  done,
  total,
  count,
  creators,
  amount,
  unmeasured,
  stillOpen,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  busy: boolean;
  done: number;
  total: number;
  count: number;
  creators: number;
  amount: string;
  unmeasured: number;
  stillOpen: number;
  onConfirm: () => void;
}) {
  const t = useTranslations(NS);
  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className={FEN}>
        <DialogHeader>
          <DialogTitle className={FEN_TITRE}>{t("bulk.titre", { count })}</DialogTitle>
          <DialogDescription className={FEN_DESC}>{t("bulk.description", { creators, amount })}</DialogDescription>
        </DialogHeader>
        <div className="jv-argent-dlg">
          <p>
            {t("bulk.geleAvant")} <strong>{t("bulk.geleMot")}</strong> {t("bulk.geleApres")}
          </p>
          {unmeasured > 0 && (
            <p className="jv-argent-alert a" data-testid="unmeasured-warning">
              <strong>{t("bulk.nonMesureesTitre", { count: unmeasured })}</strong>{" "}
              {t("bulk.nonMesureesCorps")}
            </p>
          )}
          {stillOpen > 0 && (
            <p className="jv-argent-alert v" data-testid="video-bonus-open-warning">
              <VideoBonusOpenSentence count={stillOpen} />
            </p>
          )}
          <p className="mut3">{t("bulk.note")}</p>
        </div>
        <DialogFooter className={FEN_PIED}>
          <Button className={BTN} variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("bulk.annuler")}
          </Button>
          <Button className={BTN} onClick={onConfirm} disabled={busy || count === 0} data-testid="bulk-mark-paid-confirm">
            {busy && <IcSpinner />}
            {busy ? t("bulk.traitement", { done, total }) : t("bulk.confirmer", { amount })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

