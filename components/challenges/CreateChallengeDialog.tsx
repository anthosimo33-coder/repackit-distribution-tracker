"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { useProject, useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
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
import { toast } from "sonner";
import { Loader2Icon } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { formatMoney } from "@/lib/format-rate";
import { formatViews, maxCommitment } from "./challenge-format";
import { useTranslations } from "next-intl";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useConvexError } from "@/lib/use-convex-error";

/**
 * Création d'un défi. Le défi naît en BROUILLON : on le crée, puis on lui donne
 * son matériel et ses participantes sur sa page, et on l'ouvre seulement là.
 *
 * Cette modale ne demande donc QUE les termes du contrat (objectif, mode,
 * récompense, gagnantes, deadline, barème) — ceux qui se verrouillent à
 * l'ouverture. Tout ce qui reste modifiable ensuite (nom mis à part) vit sur la
 * page de détail, où on a la place de le faire bien.
 */
const DAY_MS = 86_400_000;

/** Minuit local + N jours — même convention que les dates de publication. */
function midnightPlus(days: number): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime() + days * DAY_MS;
}

function toDateInput(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Fin de journée LOCALE du jour choisi : une deadline « le 12 » inclut le 12. */
function fromDateInput(value: string): number | null {
  const [y, m, d] = value.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
}

export function CreateChallengeDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const showError = useConvexError();
  const loc = useIntlLocale();
  const tr = useTranslations("admin.challenges.CreateChallengeDialog");
  const router = useRouter();
  const projectPath = useProjectPath();
  const payCurrency = useProject().project.payCurrency;
  const pricings = useProjectQuery(api.challenges.listChallengePricings, {});
  const create = useProjectMutation(api.challenges.createChallenge);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [targetViews, setTargetViews] = useState("");
  const [mode, setMode] = useState<"cumulative" | "single">("cumulative");
  const [rewardType, setRewardType] = useState<"cash" | "nature">("cash");
  const [amount, setAmount] = useState("");
  const [libelle, setLibelle] = useState("");
  const [coutReel, setCoutReel] = useState("");
  const [winnerKind, setWinnerKind] = useState<"first" | "topN" | "all">(
    "first",
  );
  const [winnerN, setWinnerN] = useState("3");
  const [deadline, setDeadline] = useState(() => toDateInput(midnightPlus(14)));
  const [pricingId, setPricingId] = useState<string>("");
  // La prime est versée dans la devise du BARÈME choisi (celle des créatrices
  // qui y produiront) ; celle du projet tant qu'aucun n'est choisi.
  const prizeCurrency =
    (pricings ?? []).find((p) => p._id === pricingId)?.currency ?? payCurrency;
  const [saving, setSaving] = useState(false);
  // ⚠️ `items` sur chaque Select : sans lui, base-ui affiche la VALEUR BRUTE
  // dans le champ fermé (« cumulative », « first », « cash ») et ne rend le
  // libellé que dans le menu ouvert. L'écran parlait donc anglais une fois
  // refermé. Un objet valeur → libellé suffit ; les <SelectItem> gardent le
  // même texte, il n'y a pas deux sources.
  const modeItems = {
    cumulative: tr("cumuleLaSommeDeSes"),
    single: tr("uneSeuleVideoDoitAtteindre"),
  };
  const rewardItems = { cash: tr("monetaire"), nature: tr("enNature") };
  const winnerItems = {
    first: tr("laPremiere"),
    topN: tr("lesNPremieres"),
    all: tr("toutesCellesQuiFranchissent"),
  };
  // Ancre temporelle STABLE au montage : `Date.now()` au render est impur
  // (react-hooks/purity), et la validation d'une deadline n'a pas besoin de la
  // seconde exacte.
  const [mountedAt] = useState(() => Date.now());

  const target = Number(targetViews.trim());
  const targetOk = Number.isInteger(target) && target > 0;
  const nOk = winnerKind !== "topN" || Number(winnerN) >= 1;
  const rewardOk =
    rewardType === "cash"
      ? Number(amount) > 0
      : libelle.trim().length > 0;
  const deadlineTs = fromDateInput(deadline);
  const deadlineOk = deadlineTs !== null && deadlineTs > mountedAt;
  const canSubmit =
    name.trim().length > 0 &&
    targetOk &&
    nOk &&
    rewardOk &&
    deadlineOk &&
    pricingId.length > 0 &&
    !saving;

  const rule =
    winnerKind === "topN"
      ? ({ kind: "topN", n: Number(winnerN) } as const)
      : ({ kind: winnerKind } as const);
  const engagement = rewardOk
    ? maxCommitment(
        rewardType === "cash"
          ? { type: "cash", amount: Number(amount) }
          : {
              type: "nature",
              libelle,
              coutReel: coutReel.trim() === "" ? undefined : Number(coutReel),
            },
        rule,
      )
    : null;

  async function handleCreate() {
    if (!canSubmit || deadlineTs === null) return;
    setSaving(true);
    try {
      const { challengeId } = await create({
        name: name.trim(),
        description: description.trim() || undefined,
        targetViews: target,
        mode,
        reward:
          rewardType === "cash"
            ? { type: "cash", amount: Number(amount) }
            : {
                type: "nature",
                libelle: libelle.trim(),
                coutReel:
                  coutReel.trim() === "" ? undefined : Number(coutReel),
              },
        winnerRule: rule,
        deadline: deadlineTs,
        pricingId: pricingId as Id<"pricings">,
      });
      toast.success(tr("defiCreeEnBrouillon"));
      onOpenChange(false);
      router.push(projectPath(`/defis/${challengeId}`));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{tr("nouveauDefi")}</DialogTitle>
          <DialogDescription>
            {tr("leDefiEstCreeEn")}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 grid-cols-1 gap-4">
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="ch-name">{tr("nom")}</Label>
            <Input
              id="ch-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tr("sprintDeSeptembre")}
            />
          </div>

          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="ch-desc">{tr("consigneVisibleDesCreatrices")}</Label>
            <Textarea
              id="ch-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder={tr("ceQuOnAttendD")}
            />
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="ch-target">{tr("objectifDeVues")}</Label>
              <Input
                id="ch-target"
                inputMode="numeric"
                value={targetViews}
                aria-invalid={targetViews.length > 0 && !targetOk}
                onChange={(e) => setTargetViews(e.target.value)}
                placeholder="100000"
              />
              <p className="text-xs text-[var(--jv-tx3)]">
                {targetOk ? tr("vues", { count: formatViews(target, loc) }) : tr("unEntierPositif")}
              </p>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label>{tr("mode")}</Label>
              <Select
                items={modeItems}
                value={mode}
                onValueChange={(v) => setMode((v ?? "cumulative") as "cumulative" | "single")}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cumulative">
                    {modeItems.cumulative}
                  </SelectItem>
                  <SelectItem value="single">{modeItems.single}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="grid min-w-0 gap-1.5">
              <Label>{tr("recompense")}</Label>
              <Select
                items={rewardItems}
                value={rewardType}
                onValueChange={(v) => setRewardType((v ?? "cash") as "cash" | "nature")}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">{rewardItems.cash}</SelectItem>
                  <SelectItem value="nature">{rewardItems.nature}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label>{tr("gagnantes")}</Label>
              <Select
                items={winnerItems}
                value={winnerKind}
                onValueChange={(v) =>
                  setWinnerKind((v ?? "first") as "first" | "topN" | "all")
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="first">{winnerItems.first}</SelectItem>
                  <SelectItem value="topN">{winnerItems.topN}</SelectItem>
                  <SelectItem value="all">{winnerItems.all}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            {rewardType === "cash" ? (
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="ch-amount">{tr("montantParGagnante")}</Label>
                <Input
                  id="ch-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="200"
                />
              </div>
            ) : (
              <>
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="ch-libelle">{tr("ceQuiEstOffert")}</Label>
                  <Input
                    id="ch-libelle"
                    value={libelle}
                    onChange={(e) => setLibelle(e.target.value)}
                    placeholder={tr("iphone16")}
                  />
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="ch-cout">
                    {tr("ceQuIlNousCoute")}
                  </Label>
                  <Input
                    id="ch-cout"
                    inputMode="decimal"
                    value={coutReel}
                    onChange={(e) => setCoutReel(e.target.value)}
                    placeholder="620"
                  />
                </div>
              </>
            )}
            {winnerKind === "topN" && (
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor="ch-n">{tr("combienDeGagnantes")}</Label>
                <Input
                  id="ch-n"
                  inputMode="numeric"
                  value={winnerN}
                  onChange={(e) => setWinnerN(e.target.value)}
                />
              </div>
            )}
          </div>

          {/* Le montant est PAR GAGNANTE. Cet encart existe parce que « 200 € »
              avec 3 gagnantes se lit spontanément comme 200 € à partager — et
              c'est 600 €. Mieux vaut le chiffrer ici qu'au moment de payer. */}
          <p
            className="rounded-[18px] bg-[var(--jv-warn-bg)] px-3.5 py-3 text-xs text-[var(--jv-warn)]"
            data-testid="ch-engagement"
          >
            {engagement !== null ? (
              <>
                {tr("laRecompenseEst")}{" "}<strong>{tr("parGagnante")}</strong>{tr("jamaisPartageeEngagementMaximal")}{" "}
                <strong>{formatMoney(engagement, prizeCurrency, loc)}</strong>
                {` ${tr("siToutesLesPlacesSont")}`}
              </>
            ) : (
              <>
                {tr("laRecompenseEst")}{" "}<strong>{tr("parGagnante")}</strong>{tr("jamaisPartagee")}
                {winnerKind === "all"
                  ? ` ${tr("avecToutesCellesQuiFranchissent")}`
                  : rewardType === "cash"
                    ? ` ${tr("renseigneLeMontantPourChiffrer")}`
                    : ` ${tr("renseigneLeCoutReelPour")}`}
              </>
            )}
          </p>

          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor="ch-deadline">{tr("deadline")}</Label>
              <Input
                id="ch-deadline"
                type="date"
                value={deadline}
                aria-invalid={!deadlineOk}
                onChange={(e) => setDeadline(e.target.value)}
              />
              <p className="text-xs text-[var(--jv-tx3)]">
                {tr("leDefiCourtJusquA")}
              </p>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label>{tr("baremeDesVideosDuDefi")}</Label>
              <Select
                items={Object.fromEntries(
                  (pricings ?? []).map((p) => [
                    p._id,
                    `${p.name} — ${formatMoney(p.tauxCPM, p.currency ?? payCurrency, loc)}/1000 vues`,
                  ]),
                )}
                value={pricingId}
                onValueChange={(v) => setPricingId(v ?? "")}
              >
                <SelectTrigger>
                  <SelectValue placeholder={tr("choisirUnBareme")} />
                </SelectTrigger>
                <SelectContent>
                  {(pricings ?? []).map((p) => (
                    <SelectItem key={p._id} value={p._id}>
                      {tr("n1000Vues", { name: p.name, amount: formatMoney(p.tauxCPM, p.currency ?? payCurrency, loc) })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-[var(--jv-tx3)]">
                {/* ⚠️ `{" "}` EXPLICITE : l'espace qui suit une balise inline
                    est mangé au transpile — la page affichait « fixe nulsont
                    proposés », vu à l'œil sur une capture, pas à la relecture
                    (l'espace EST dans le source). */}
                {tr("seulsLesBaremesA")}{" "}<strong>{tr("fixeNul")}</strong>{" "}{tr("sontProposesLesVideosD")}
              </p>
              {pricings !== undefined && pricings.length === 0 && (
                <p className="text-xs text-[var(--jv-neg)]">
                  {tr("aucunBaremeEligibleCreeEn")}
                </p>
              )}
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {tr("annuler")}
          </Button>
          <Button onClick={handleCreate} disabled={!canSubmit}>
            {saving && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {tr("creerLeBrouillon")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
