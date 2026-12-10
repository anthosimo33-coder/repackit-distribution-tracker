"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useProjectQuery, useProjectMutation } from "@/components/project/use-project-convex";
import { useProject } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoneyByCurrency, sumByCurrency } from "@/lib/money-by-currency";
import { formatCycleRange } from "@/lib/pay-cycle";
import { downloadCsv } from "@/lib/csv";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { WhopRevenueCard } from "@/components/whop/WhopRevenueCard";
import { ProfitabilityCard } from "@/components/ProfitabilityCard";
import { TalentPayCard } from "@/components/admin/TalentPayCard";
import { PayCurrencyWarning } from "@/components/PayCurrencyWarning";
import { PermissionGate } from "@/components/project/PermissionGate";
import { isBulkPayable, regrouperPaiements } from "@/convex/paymentsView";
import { usePermissions } from "@/components/project/use-permissions";
import { ClosedBanner, DueMesh, SettledWeek } from "./_components/Overview";
import { DueChart, type DueBar } from "./_components/DueChart";
import { Settlements, shortRange } from "./_components/Settlements";
import { BulkPayDialog, DueTable, type Filtre, type Tri, type TriCle } from "./_components/DueTable";
import { IcDownload } from "./_components/icons";
import {
  groupHasClosed,
  isClosedDue,
  METHOD_NAMES,
  settledAt,
  startOfWeek,
  sumParts,
  type CreatorGroup,
} from "./_components/model";

/**
 * Paiements admin — CYCLES J+30 GLISSANTS par créateur (fenêtre de 30 j ancrée
 * sur son 1er post). 1 ligne = 1 créateur et ses cycles ouverts ; « Payer » se
 * fait PAR CYCLE (markCyclePaid). Le montant est inchangé (même moteur) — seul
 * l'affichage suit la maquette noir/blanc (Paiements-noir/blanc, 10/12/2026).
 *
 * Paiement EN MASSE (sélection par l'avatar, « Tout payer », « tout ce qui est
 * dû ») avec confirmation chiffrée : il boucle sur markCyclePaid, donc le gel
 * des montants et l'idempotence sont exactement ceux du bouton unitaire.
 * markPeriodPaid n'est PAS utilisé : il cible la clé `period`, propre à chaque
 * créateur depuis le modèle J+30 glissant.
 */

/** Libellés du fichier CSV : c'est le contenu du fichier, pas l'écran. Inchangé. */
const CSV_METHOD_LABELS: Record<string, string> = { ...METHOD_NAMES, autre: "Autre" };
const CSV_HEADERS = ["Créateur", "Email", "Méthode", "Coordonnées", "Cycle", "Total dû", "Devise", "Statut"];

const lower = (c: string | null | undefined) => (c ?? "").toLowerCase() || null;

function PaiementsPageContenu() {
  const t = useTranslations("admin.money.Paiements");
  const loc = useIntlLocale();
  const droitsNav = usePermissions();
  // Devise de paie du PROJET — celle par défaut. Chaque cycle porte la SIENNE
  // (`p.currency`) ; les totaux sont donnés par devise, jamais fondus.
  const { project } = useProject();
  const payCurrency = project.payCurrency;
  const [now] = useState(() => Date.now());
  const payments = useProjectQuery(api.payments.listPayments, {});
  const rows = useMemo(() => payments ?? [], [payments]);
  const partage = useMemo(() => regrouperPaiements(rows, now), [rows, now]);

  // ── Paiement EN MASSE ──────────────────────────────────────────────────────
  const markCyclePaid = useProjectMutation(api.payments.markCyclePaid);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkDone, setBulkDone] = useState(0);
  const [bulkTotal, setBulkTotal] = useState(0);

  const payableRows = useMemo(() => rows.filter(isBulkPayable), [rows]);
  const selectedRows = useMemo(() => payableRows.filter((p) => selected.has(p.key)), [payableRows, selected]);
  const selectedTotal = sumByCurrency(selectedRows.map((p) => ({ amount: p.remainingDue, currency: p.currency })));
  // Vidéos rémunérées dont AUCUNE vue n'a pu être mesurée, et vidéos dont le
  // bonus peut encore monter, sur la sélection : on le DIT, on ne bloque pas.
  const selectedUnmeasured = selectedRows.reduce((s, p) => s + (p.pricingBreakdown?.unmeasuredPayablePosts ?? 0), 0);
  const selectedStillOpen = selectedRows.reduce((s, p) => s + (p.pricingBreakdown?.videoBonusStillOpen ?? 0), 0);
  const selectedCreators = new Set(selectedRows.map((p) => p.creatorId)).size;
  const allSelected = payableRows.length > 0 && selectedRows.length === payableRows.length;

  const groupesAvecDu = partage.avecDu;
  const groupesAZero = partage.aZero;
  const [zerosOuverts, setZerosOuverts] = useState(false);
  const resteEcranEn = (currency: string | null) =>
    partage.aVerser.find((m) => m.currency === currency)?.amount ?? 0;

  /** « Payer » d'un créateur à plusieurs cycles : SES cycles payables, puis le
   *  récap — la sélection du « Tout payer » d'avant la refonte, à l'identique. */
  function payAll(g: CreatorGroup) {
    setSelected(new Set(g.cycles.filter(isBulkPayable).map((c) => c.key)));
    setConfirmOpen(true);
  }

  /** « Tout payer » : tout ce qui est dû, puis le récap — jamais de virement sans lui. */
  function payEverything() {
    setSelected(new Set(payableRows.filter((p) => p.remainingDue > 0).map((p) => p.key)));
    setConfirmOpen(true);
  }

  function toggleCreator(g: CreatorGroup) {
    const keys = g.cycles.filter(isBulkPayable).map((c) => c.key);
    const tous = keys.every((k) => selected.has(k));
    setSelected((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (tous) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }

  function toggleRow(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(payableRows.map((p) => p.key)));
  }

  async function runBulkPay() {
    // Snapshot AVANT la boucle : la query est réactive, la cible ne doit pas bouger.
    const targets = selectedRows.map((p) => ({
      key: p.key,
      creatorId: p.creatorId,
      cycleIndex: p.cycleIndex,
      creatorName: p.creatorName,
      // Le montant MONTRÉ : la mutation refuse de geler un autre chiffre.
      totalDue: p.totalDue,
    }));
    if (targets.length === 0) return;
    setBulkBusy(true);
    setBulkTotal(targets.length);
    setBulkDone(0);
    let ok = 0;
    const failedKeys: string[] = [];
    const failedNames: string[] = [];
    const changedNames: string[] = [];
    for (const c of targets) {
      try {
        const r = await markCyclePaid({
          creatorId: c.creatorId,
          cycleIndex: c.cycleIndex,
          expectedTotalDue: c.totalDue,
        });
        if (r.ok) ok++;
        else {
          failedKeys.push(c.key);
          changedNames.push(c.creatorName);
        }
      } catch {
        // Cas partiel : on continue, l'échec n'annule pas les cycles déjà passés.
        failedKeys.push(c.key);
        failedNames.push(c.creatorName);
      }
      setBulkDone((d) => d + 1);
    }
    // Ne restent sélectionnés que les échecs → nouvel essai en un clic.
    setSelected(new Set(failedKeys));
    setBulkBusy(false);
    setConfirmOpen(false);
    const noms = (l: string[]) => `${l.slice(0, 3).join(", ")}${l.length > 3 ? "…" : ""}`;
    if (ok > 0) toast.success(t("bulk.ok", { count: ok }));
    if (changedNames.length > 0) toast.error(t("bulk.change", { names: noms(changedNames) }));
    if (failedNames.length > 0) toast.error(t("bulk.echecs", { count: failedNames.length, names: noms(failedNames) }));
  }

  // ── Ce que la maquette montre ─────────────────────────────────────────────
  const devisePrincipale = partage.aVerser[0]?.currency ?? lower(payCurrency);
  const enDevise = (g: CreatorGroup) => lower(g.currency ?? payCurrency) === lower(devisePrincipale);

  const debutSemaine = startOfWeek(now);
  const semaine = partage.reglees.filter((p) => settledAt(p) >= debutSemaine);
  const payesSemaine = semaine.filter((p) => p.status === "paid");
  const regleSemaine = sumByCurrency(payesSemaine.map((p) => ({ amount: p.totalDue, currency: p.currency })));

  const cyclesDus = groupesAvecDu.flatMap((g) => g.cycles);
  const sansMoyen = groupesAvecDu.filter((g) => !g.paymentMethod);
  const bonusOuverts = cyclesDus.reduce((s, c) => s + (c.pricingBreakdown?.videoBonusStillOpen ?? 0), 0);
  const topBonus = groupesAvecDu
    .map((g) => ({
      name: g.creatorName.trim().split(/\s+/)[0] ?? g.creatorName,
      count: g.cycles.reduce((s, c) => s + (c.pricingBreakdown?.videoBonusStillOpen ?? 0), 0),
    }))
    .sort((a, b) => b.count - a.count)[0];
  const missionsBloquees = cyclesDus.reduce((s, c) => s + (c.pricingBreakdown?.blockedMissions ?? 0), 0);
  const clos = cyclesDus.filter((c) => isClosedDue(c, now));
  const plusVieuxClos = clos.length > 0 ? Math.min(...clos.map((c) => c.cycleEnd)) : null;

  const bars: DueBar[] = groupesAvecDu
    .filter(enDevise)
    .sort((a, b) => b.remaining - a.remaining)
    .slice(0, 8)
    .map((g) => {
      const aVenir = g.cycles.filter((c) => c.cycleEnd > now).map((c) => c.cycleEnd);
      return {
        id: `${g.creatorId}|${g.currency ?? ""}`,
        name: g.creatorName,
        parts: sumParts(g.cycles),
        remaining: g.remaining,
        advances: g.cycles.reduce((s, c) => s + c.advances.reduce((x, a) => x + a.amount, 0), 0),
        range: g.cycles.length === 1 ? shortRange(g.cycles[0].cycleStart, g.cycles[0].cycleEnd, loc) : null,
        cycles: g.cycles.length,
        nextEnd: aVenir.length > 0 ? Math.min(...aVenir) : Number.POSITIVE_INFINITY,
      };
    });
  const autresDevises = groupesAvecDu.filter((g) => !enDevise(g));
  const codesAutres = [...new Set(autresDevises.map((g) => lower(g.currency ?? payCurrency)))];

  // ── Tableau « À payer » : filtre et tri ───────────────────────────────────
  const [filtre, setFiltre] = useState<Filtre>("tous");
  const [tri, setTri] = useState<Tri>({ cle: "reste", sens: "desc" });
  const garde = (g: CreatorGroup) =>
    filtre === "clos" ? groupHasClosed(g, now) : filtre === "sansMoyen" ? !g.paymentMethod : true;
  const trier = (gs: CreatorGroup[]) => {
    if (tri.cle === "reste") return tri.sens === "desc" ? gs : [...gs].reverse();
    const cle = (g: CreatorGroup) =>
      tri.cle === "createur" ? 0 : Math.min(...g.cycles.map((c) => c.cycleStart));
    const out = [...gs].sort((a, b) =>
      tri.cle === "createur" ? a.creatorName.localeCompare(b.creatorName, loc) : cle(a) - cle(b),
    );
    return tri.sens === "asc" ? out : out.reverse();
  };
  function onTri(cle: TriCle) {
    setTri((prev) =>
      prev.cle === cle
        ? { cle, sens: prev.sens === "asc" ? "desc" : "asc" }
        : { cle, sens: cle === "reste" ? "desc" : "asc" },
    );
  }
  function voirClos() {
    setFiltre("clos");
    document.getElementById("jv-argent-a-payer")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function exportCsv() {
    downloadCsv("paiements-cycles.csv", [
      // UNE DEVISE PAR LIGNE, dans sa propre colonne : la devise vient de la
      // DONNÉE (celle du cycle), jamais d'un littéral.
      CSV_HEADERS,
      ...rows.map((p) => [
        p.creatorName,
        p.creatorEmail,
        p.creatorPaymentMethod ? (CSV_METHOD_LABELS[p.creatorPaymentMethod] ?? p.creatorPaymentMethod) : "",
        p.creatorPaymentDetails ?? "",
        formatCycleRange(p.cycleStart, p.cycleEnd),
        String(p.totalDue),
        (p.currency ?? payCurrency ?? "").toUpperCase(),
        p.status,
      ]),
    ]);
  }

  return (
    <div className="main">
      <AdminPageHeader
        title={t("titre")}
        subtitle={
          payments === undefined
            ? t("chargement")
            : t("sousTitre", { projet: project.name, count: groupesAvecDu.length })
        }
        actions={
          rows.length > 0 ? (
            <button type="button" className="ib" onClick={exportCsv} aria-label={t("exportCsv")} title={t("exportCsv")}>
              <IcDownload />
            </button>
          ) : null
        }
      />
      <PayCurrencyWarning payCurrency={payCurrency} />

      {payments === undefined ? (
        <>
          <section className="row">
            <Skeleton className="h-[300px] flex-[1_1_320px] rounded-[28px]" />
            <Skeleton className="h-[300px] flex-[2_1_560px] rounded-[28px]" />
          </section>
          <Skeleton className="h-[420px] w-full rounded-[28px]" />
        </>
      ) : rows.length === 0 ? (
        <article className="card">
          <p className="mut jv-argent-vide">{t("vide")}</p>
        </article>
      ) : (
        <>
          <section className="row">
            <DueMesh
              aVerser={partage.aVerser}
              payCurrency={payCurrency}
              creators={groupesAvecDu.length}
              cycles={partage.cyclesDus}
              ageDays={partage.ageDuPlusVieux}
              showAge={plusVieuxClos === null}
              onPayAll={payEverything}
              payAllDisabled={bulkBusy || !payableRows.some((p) => p.remainingDue > 0)}
            />
            <SettledWeek
              paid={regleSemaine}
              payCurrency={payCurrency}
              paidCount={payesSemaine.length}
              erasedCount={semaine.length - payesSemaine.length}
              noMethodNames={sansMoyen.map((g) => g.creatorName)}
              openBonus={bonusOuverts}
              openBonusTop={topBonus && topBonus.count > 0 ? topBonus : null}
              blockedMissions={missionsBloquees}
            />
          </section>

          {plusVieuxClos !== null && (
            <ClosedBanner count={clos.length} oldest={plusVieuxClos} onShow={voirClos} />
          )}

          <section className="row">
            <DueChart
              bars={bars}
              currency={devisePrincipale ?? payCurrency}
              otherCurrencyCreators={autresDevises.length}
              otherCurrency={codesAutres.length === 1 ? codesAutres[0] : null}
            />
            <Settlements
              reglees={partage.reglees}
              remaining={partage.aVerser}
              payCurrency={payCurrency}
              now={now}
              totalCycles={rows.length}
              totalHistorique={partage.totalHistorique}
            />
          </section>

          <DueTable
            groups={trier(groupesAvecDu.filter(garde))}
            zeroGroups={trier(groupesAZero.filter(garde))}
            zerosOpen={zerosOuverts}
            onToggleZeros={() => setZerosOuverts((v) => !v)}
            counts={{
              tous: groupesAvecDu.length,
              clos: groupesAvecDu.filter((g) => groupHasClosed(g, now)).length,
              sansMoyen: sansMoyen.length,
            }}
            filtre={filtre}
            onFiltre={setFiltre}
            tri={tri}
            onTri={onTri}
            now={now}
            payCurrency={payCurrency}
            resteEcranEn={resteEcranEn}
            selected={selected}
            onToggleCycle={toggleRow}
            onToggleCreator={toggleCreator}
            onPayAll={payAll}
            busy={bulkBusy}
            selectedCount={selectedRows.length}
            selectedTotal={selectedTotal}
            payableCount={payableRows.length}
            allSelected={allSelected}
            onToggleAll={toggleAll}
            onClearSelection={() => setSelected(new Set())}
            onBulkPay={() => setConfirmOpen(true)}
            aVerser={partage.aVerser}
          />
        </>
      )}

      {/* FORFAITS DES TALENTS — un talent ne publie jamais, donc il n'a aucun
          cycle et n'apparaît pas dans le tableau. La carte se masque d'elle-même
          si aucun talent n'est activé. */}
      <TalentPayCard />

      {/* Revenu et marge = `business.read`, un bloc DIFFÉRENT de celui de la
          page : quelqu'un peut porter la paie sans le chiffre d'affaires. */}
      {droitsNav.has("business.read") && (
        <>
          <WhopRevenueCard />
          <ProfitabilityCard />
        </>
      )}

      <BulkPayDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        busy={bulkBusy}
        done={bulkDone}
        total={bulkTotal}
        count={selectedRows.length}
        creators={selectedCreators}
        amount={formatMoneyByCurrency(selectedTotal, loc, payCurrency)}
        unmeasured={selectedUnmeasured}
        stillOpen={selectedStillOpen}
        onConfirm={runBulkPay}
      />
    </div>
  );
}

/**
 * Garde d'écran : payments.manage. Le menu ne propose plus cette page à qui n'a
 * pas le bloc, mais son URL répond toujours — sans cette enveloppe, y arriver
 * par un favori déclenche les queries de la page, qui lèvent.
 *
 * ⚠️ Ce n'est PAS la barrière : le serveur refuse déjà chaque appel.
 */
export default function PaiementsPage() {
  return (
    <PermissionGate bloc="payments.manage">
      <PaiementsPageContenu />
    </PermissionGate>
  );
}
