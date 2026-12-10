"use client";

import { useState } from "react";
import type { FunctionReturnType } from "convex/server";
import { useTranslations } from "next-intl";
import { EraserIcon, Loader2Icon, Undo2Icon } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import {
  useProjectMutation,
  useProjectQuerySafe,
} from "@/components/project/use-project-convex";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatMoney } from "@/lib/format-rate";
import { formatCycleRange } from "@/lib/pay-cycle";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";
import { ORPHAN_KEY_PREFIX } from "@/convex/paymentsView";

/**
 * EFFACER LE DÛ d'une créatrice — l'écran Paiements (maquette validée le
 * 25/11/2026).
 *
 * Le geste vit dans l'en-tête du bloc de la créatrice ; la fenêtre liste ses
 * cycles ouverts, tous cochés, et exige un motif. Un dû effacé quitte « À
 * payer » pour « Réglé », où il se lit « Dû effacé » et d'où il se rétablit.
 * Arbitrages du fondateur : cycle par cycle, rentabilité inchangée, rétablir à
 * tout moment (journalisé), aucun e-mail — l'espace de la créatrice affiche
 * « Annulé », sans le motif.
 *
 * Le mot « Annuler » appartient déjà au paiement posé par erreur : d'où
 * « Effacer » et « Rétablir » ici, pour que les deux gestes ne se confondent pas.
 */

type Payment = FunctionReturnType<typeof api.payments.listPayments>[number];

const NS = "admin.money.CancelDue";
const round2 = (n: number) => Math.round(n * 100) / 100;

/** Fenêtres de la refonte (rendues dans <body>, hors `.jv`) : mêmes classes que l'écran Paiements. */
const FEN =
  "jv gap-[18px] rounded-[28px] p-[26px] text-[15px] sm:max-w-lg [&>[data-slot=dialog-close]]:top-[18px] [&>[data-slot=dialog-close]]:right-[18px]";
const FEN_TITRE = "pr-10 text-[22px] leading-[1.2] font-semibold tracking-[-0.025em]";
const FEN_DESC = "text-[14.5px] leading-relaxed text-[var(--jv-tx2)]";
const FEN_PIED =
  "-mx-[26px] -mb-[26px] mt-1 gap-2.5 border-[var(--jv-line)] bg-transparent px-[26px] pt-[18px] pb-[22px]";
const BTN = "h-10 rounded-full px-[18px] text-[14.5px] font-semibold";

const jour = (ts: number, loc: string) =>
  new Date(ts).toLocaleDateString(loc, { day: "numeric", month: "short" });
const instant = (ts: number, loc: string) =>
  new Date(ts).toLocaleString(loc, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

function RecapLine({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <li className="jv-argent-li">
      <span>{label}</span>
      <b>{children}</b>
    </li>
  );
}

/**
 * « Effacer le dû… » — dans l'en-tête du bloc d'une créatrice. `cycles` = ses
 * cycles OUVERTS rattachés à une fiche vivante (ceux qu'on pourrait payer).
 * `resteEcran` = le « Reste à payer » de l'écran dans SA devise, pour dire ce
 * qu'il deviendra.
 */
export function CancelDueButton({
  creatorName,
  cycles,
  currency,
  resteEcran,
  disabled,
}: {
  creatorName: string;
  cycles: Payment[];
  currency?: string | null;
  resteEcran: number | null;
  disabled: boolean;
}) {
  const tr = useTranslations(NS);
  const loc = useIntlLocale();
  const showError = useConvexError();
  const cancel = useProjectMutation(api.payments.cancelCycleDue);
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  if (cycles.length === 0) return null;

  function ouvrir() {
    setChecked(new Set(cycles.map((c) => c.key)));
    setReason("");
    setNow(Date.now());
    setOpen(true);
  }

  function basculer(key: string) {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  /** « Fixe 93,33 € · CPM 26,33 € » — ce qui compose la valeur d'un cycle ouvert. */
  function composition(p: Payment): string {
    const b = p.pricingBreakdown;
    const legacy = round2(p.lineItems.reduce((s, li) => s + li.amount, 0));
    const parts: [string, number][] = [
      [tr("compoFixe"), b.fixedTotal],
      [tr("compoCpm"), b.cpmTotal],
      [tr("compoPaliers"), b.bonusTierCashTotal],
      [tr("compoDefis"), b.challengeTotal],
      [tr("compoBonusVideo"), b.videoBonusTotal],
      [tr("compoLignes"), legacy],
    ];
    return parts
      .filter(([, n]) => n > 0)
      .map(([l, n]) => `${l} ${formatMoney(n, currency, loc)}`)
      .join(" · ");
  }

  const choisis = cycles.filter((c) => checked.has(c.key));
  const efface = round2(choisis.reduce((s, c) => s + c.remainingDue, 0));
  const enCours = choisis.filter((c) => c.cycleEnd > now);
  const motif = reason.trim();
  const pret = motif.length > 0 && choisis.length > 0 && !busy;

  async function submit() {
    // Snapshot : la query est réactive, un cycle effacé sort de la liste.
    const cibles = choisis.map((c) => ({
      creatorId: c.creatorId,
      cycleIndex: c.cycleIndex,
      totalDue: c.totalDue,
      range: formatCycleRange(c.cycleStart, c.cycleEnd, loc),
    }));
    setBusy(true);
    let ok = 0;
    const changes: string[] = [];
    try {
      for (const c of cibles) {
        const r = await cancel({
          creatorId: c.creatorId,
          cycleIndex: c.cycleIndex,
          reason: motif,
          // Le montant MONTRÉ : la mutation refuse d'effacer un autre chiffre.
          expectedTotalDue: c.totalDue,
        });
        if (r.ok) ok++;
        else changes.push(c.range);
      }
    } catch (e) {
      toast.error(showError(e, tr("erreur")));
    } finally {
      setBusy(false);
    }
    if (ok > 0) toast.success(tr("effaceOk", { count: ok, creatorName }));
    if (changes.length > 0) {
      toast.error(tr("montantChange", { cycles: changes.join(", ") }));
    }
    if (ok === cibles.length) setOpen(false);
  }

  return (
    <>
      <button
        type="button"
        className="ib sm jv-argent-ib jv-argent-erase"
        onClick={ouvrir}
        disabled={disabled}
        aria-label={tr("bouton")}
        title={tr("bouton")}
        data-testid="cancel-due-open"
      >
        <EraserIcon className="i" aria-hidden />
      </button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent className={FEN}>
          <DialogHeader>
            <DialogTitle className={FEN_TITRE}>{tr("titre", { creatorName })}</DialogTitle>
            <DialogDescription className={FEN_DESC}>{tr("description")}</DialogDescription>
          </DialogHeader>

          <fieldset className="jv-argent-fs">
            <legend>{tr("cyclesAEffacer")}</legend>
            {cycles.map((c) => {
              const avances = round2(c.advances.reduce((s, a) => s + a.amount, 0));
              const id = `cancel-due-${c.key}`;
              const compo = composition(c);
              return (
                <label key={c.key} htmlFor={id} className="jv-argent-opt">
                  <Checkbox
                    id={id}
                    checked={checked.has(c.key)}
                    onCheckedChange={() => basculer(c.key)}
                    disabled={busy}
                    className="mt-0.5"
                  />
                  <span className="jv-argent-optm">
                    <span className="jv-argent-optt">
                      {formatCycleRange(c.cycleStart, c.cycleEnd, loc)}
                      {now < c.cycleEnd && <span className="tg jv-argent-k0">{tr("enCours")}</span>}
                    </span>
                    {compo && <span className="jv-argent-opts">{compo}</span>}
                    {avances > 0 && (
                      <span className="jv-argent-opts">
                        {tr("acompteGarde", { amount: formatMoney(avances, currency, loc) })}
                      </span>
                    )}
                  </span>
                  <b className="tabular-nums">{formatMoney(c.remainingDue, currency, loc)}</b>
                </label>
              );
            })}
            {enCours.length > 0 && (
              <p className="jv-argent-alert a">
                {tr("avertissementEnCours", {
                  count: enCours.length,
                  date: jour(Math.max(...enCours.map((c) => c.cycleEnd)), loc),
                })}
              </p>
            )}
          </fieldset>

          <div className="jv-argent-field">
            <label htmlFor="cancel-due-reason">
              {tr("motif")} <span className="neg">{tr("obligatoire")}</span>
            </label>
            <Textarea
              id="cancel-due-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={1000}
              placeholder={tr("motifExemple")}
              disabled={busy}
            />
            <p className="jv-argent-aide">{tr("motifAide")}</p>
          </div>

          <ul className="jv-argent-recap">
            <RecapLine label={tr("recapEfface")}>{formatMoney(efface, currency, loc)}</RecapLine>
            {resteEcran !== null && (
              <RecapLine label={tr("recapResteEcran")}>
                {formatMoney(resteEcran, currency, loc)} →{" "}
                {formatMoney(Math.max(0, round2(resteEcran - efface)), currency, loc)}
              </RecapLine>
            )}
            <RecapLine label={tr("recapCompta")}>
              − {formatMoney(efface, currency, loc)}
            </RecapLine>
            <RecapLine label={tr("recapRentabilite")}>{tr("inchange")}</RecapLine>
            <RecapLine label={tr("recapEmail", { creatorName })}>{tr("aucunEmail")}</RecapLine>
          </ul>

          <DialogFooter className={FEN_PIED}>
            <Button className={BTN} variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              {tr("retour")}
            </Button>
            <Button className={BTN}
              variant="destructive"
              onClick={submit}
              disabled={!pret}
              data-testid="cancel-due-confirm"
            >
              {busy && <Loader2Icon className="size-4 animate-spin" />}
              {tr("effacerMontant", { amount: formatMoney(efface, currency, loc) })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * Le JOURNAL d'un cycle : chaque effacement et chaque rétablissement, avec qui
 * et quand. Rien si le cycle n'a jamais été effacé.
 */
export function CancellationJournal({
  entries,
  currency,
}: {
  entries: Payment["cancellationLog"] | undefined;
  currency?: string | null;
}) {
  const tr = useTranslations(NS);
  const loc = useIntlLocale();
  if (!entries || entries.length === 0) return null;
  return (
    <ul className="jv-argent-journal" aria-label={tr("journal")}>
      {entries.map((e, i) => {
        const morceaux = [
          tr(e.kind === "cancel" ? "journalEfface" : "journalRetabli", {
            quand: instant(e.at, loc),
          }),
          e.byName ? tr("par", { qui: e.byName }) : null,
          e.kind === "cancel" && e.amount !== null
            ? `— ${tr("journalValait", { amount: formatMoney(e.amount, currency, loc) })}`
            : null,
          e.kind === "cancel" && e.reason ? `— « ${e.reason} »` : null,
        ];
        return <li key={i}>{morceaux.filter(Boolean).join(" ")}</li>;
      })}
    </ul>
  );
}

/**
 * UN DÛ EFFACÉ dans « Derniers règlements » : qui, le motif, le montant effacé
 * (barré) ; au clic, ce qui a été versé (acomptes), les lignes effacées et le
 * journal ; « Rétablir » à droite. `leading` = le rond de la personne.
 */
export function CancelledRow({
  p,
  currency,
  leading,
}: {
  p: Payment;
  currency?: string | null;
  leading?: React.ReactNode;
}) {
  const tr = useTranslations(NS);
  const loc = useIntlLocale();
  const [open, setOpen] = useState(false);
  const c = p.cancellation;
  if (!c) return null;
  const avances = round2(p.advances.reduce((s, a) => s + a.amount, 0));
  return (
    <div data-testid={`cycle-${p.key}`} className="jv-argent-txw">
      <div className="tx">
        {leading}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="txm jv-argent-txb"
        >
          <span className="n">{p.creatorName}</span>
          <span className="s">
            <span className="jv-argent-ell">{tr("ligneSous", { motif: c.reason })}</span>
          </span>
        </button>
        <span className="jv-argent-mm tabular-nums">
          {avances > 0 && <span className="m">{formatMoney(avances, currency, loc)}</span>}
          <span className="m x">{formatMoney(c.remaining, currency, loc)}</span>
        </span>
        <RestoreButton p={p} currency={currency} />
      </div>
      {open && (
        <div className="jv-argent-txd">
          <p className="mut">
            {[
              formatCycleRange(p.cycleStart, p.cycleEnd, loc),
              [tr("effaceLe", { date: jour(c.at, loc) }), c.byName ? tr("par", { qui: c.byName }) : null]
                .filter(Boolean)
                .join(" "),
            ].join(" · ")}
          </p>
          <p className="jv-argent-motif">
            <span className="mut3">{tr("motifLabel")}</span> {c.reason}
          </p>
          <ul className="jv-argent-lines">
            <li className="jv-argent-li">
              <span>{tr("duEfface")}</span>
              <b className="jv-argent-barre">
                {formatMoney(c.remaining, currency, loc)} {tr("effaces")}
              </b>
            </li>
            {c.lineItems.map((li, i) => (
              <li key={i} className="jv-argent-li">
                <span>{tr("ligneEffacee", { label: li.label })}</span>
                <b>{formatMoney(li.amount, currency, loc)}</b>
              </li>
            ))}
            {p.advances.map((a, i) => (
              <li key={`a${i}`} className="jv-argent-li jv-argent-adv">
                <span>{tr("acompteVerseLe", { date: new Date(a.at).toLocaleDateString(loc) })}</span>
                <b>{formatMoney(a.amount, currency, loc)}</b>
              </li>
            ))}
          </ul>
          {/* Le dernier « effacé » du journal EST l'effacement affiché au-dessus :
              on ne montre que ce qui l'a précédé (effacé, rétabli…). */}
          <CancellationJournal entries={p.cancellationLog.slice(0, -1)} currency={currency} />
        </div>
      )}
    </div>
  );
}

/**
 * RÉTABLIR un dû effacé — à tout moment. Le cycle redevient dû et se
 * recalcule : la fenêtre dit ce qu'il vaut AUJOURD'HUI, pas seulement ce qu'il
 * valait quand on l'a effacé.
 */
function RestoreButton({ p, currency }: { p: Payment; currency?: string | null }) {
  const tr = useTranslations(NS);
  const loc = useIntlLocale();
  const showError = useConvexError();
  const restore = useProjectMutation(api.payments.restoreCycleDue);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // Une row orpheline (fiche supprimée) n'a plus de cycle à recalculer.
  const orpheline = p.key.startsWith(ORPHAN_KEY_PREFIX);
  const apercu = useProjectQuerySafe(
    api.payments.restoreCycleDuePreview,
    open && !orpheline ? { creatorId: p.creatorId, cycleIndex: p.cycleIndex } : "skip",
  );
  const c = p.cancellation;
  if (!c || p.paymentId === null) return null;
  const paymentId = p.paymentId;

  async function submit() {
    setBusy(true);
    try {
      await restore({ id: paymentId });
      toast.success(tr("retabliOk", { creatorName: p.creatorName }));
      setOpen(false);
    } catch (e) {
      toast.error(showError(e, tr("erreur")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="ib sm jv-argent-ib"
        onClick={() => setOpen(true)}
        aria-label={tr("retablirBouton")}
        title={tr("retablirBouton")}
        data-testid={`restore-due-${p.key}`}
      >
        <Undo2Icon className="i" aria-hidden />
      </button>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)}>
        <DialogContent className={FEN}>
          <DialogHeader>
            <DialogTitle className={FEN_TITRE}>{tr("retablirTitre", { creatorName: p.creatorName })}</DialogTitle>
            <DialogDescription className={FEN_DESC}>
              {tr("retablirDescription", {
                range: formatCycleRange(p.cycleStart, p.cycleEnd, loc),
                date: jour(c.at, loc),
              })}
            </DialogDescription>
          </DialogHeader>
          <div className="jv-argent-quote">
            <p className="mut3">{tr("motifEffacement")}</p>
            <p>{c.reason}</p>
          </div>
          <ul className="jv-argent-recap">
            <RecapLine label={tr("valaitALEffacement")}>
              {formatMoney(c.amount, currency, loc)}
            </RecapLine>
            {!orpheline && (
              <RecapLine label={tr("vautAujourdhui")}>
                <span data-testid="restore-due-now">
                  {apercu.status === "ok"
                    ? formatMoney(apercu.data.totalDue, apercu.data.currency ?? currency, loc)
                    : apercu.status === "error"
                      ? tr("indisponible")
                      : tr("calcul")}
                </span>
              </RecapLine>
            )}
          </ul>
          <p className="jv-argent-aide">{tr("retablirAide")}</p>
          <DialogFooter className={FEN_PIED}>
            <Button className={BTN} variant="outline" onClick={() => setOpen(false)} disabled={busy}>
              {tr("retour")}
            </Button>
            <Button className={BTN} onClick={submit} disabled={busy} data-testid="restore-due-confirm">
              {busy && <Loader2Icon className="size-4 animate-spin" />}
              {tr("retablirConfirmer")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
