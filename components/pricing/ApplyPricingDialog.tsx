"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangleIcon } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import {
  useProjectMutation,
  useProjectQuery,
} from "@/components/project/use-project-convex";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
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
import { formatMoney } from "@/lib/format-rate";
import { formatCycleRange } from "@/lib/pay-cycle";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";

/** Fenêtre à la maquette (utilitaires : seuls à passer devant ceux du composant). */
const FEN =
  "jv gap-[18px] rounded-[28px] p-[26px] text-[15px] [&>[data-slot=dialog-close]]:top-[18px] [&>[data-slot=dialog-close]]:right-[18px]";
const FEN_PIED =
  "-mx-[26px] -mb-[26px] mt-1 gap-2.5 border-[var(--jv-line)] bg-transparent px-[26px] pt-[18px] pb-[22px]";
const BTN = "h-10 rounded-full px-[18px] text-[14.5px] font-semibold";
const CHAMP = "h-10 px-4 text-[15px] md:text-[14.5px]";

type Preview = FunctionReturnType<typeof api.pricingReassign.previewReassign>;
type Terms = Preview["terms"];
type Refusal = NonNullable<Preview["videos"][number]["refusal"]>;

/** Aujourd'hui à Paris, AAAA-MM-JJ — le défaut de « à partir du ». */
const todayParis = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());

/**
 * APPLIQUER UN BARÈME À DES VIDÉOS DÉJÀ ATTRIBUÉES — « elle est passée à son
 * nouveau contrat le 7 ».
 *
 * Le barème d'une vidéo est figé à son attribution : créer le nouveau barème ne
 * change la paie d'aucune vidéo existante. Cette modale passe les vidéos d'UNE
 * créatrice sur ce barème à partir d'un jour (publication, sinon jour prévu),
 * publiées comprises — après un APERÇU qui liste chaque vidéo et ce qui en
 * laisse certaines (cycle payé, défi, pas de barème).
 *
 * Le nombre montré par l'aperçu part avec le clic : si la liste a bougé entre
 * les deux (une vidéo payée entre-temps), le serveur refuse au lieu d'écrire
 * un périmètre que personne n'a vu.
 */
export function ApplyPricingDialog({
  pricingId,
  pricingName,
  open,
  onOpenChange,
}: {
  pricingId: Id<"pricings">;
  pricingName: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const t = useTranslations("admin.money.ApplyPricingDialog");
  const tStatus = useTranslations("admin.assignments.statusFilter");
  const locale = useIntlLocale();
  const creators = useProjectQuery(
    api.pricingReassign.listReassignCreators,
    open ? {} : "skip",
  );
  const apply = useProjectMutation(api.pricingReassign.reassignPricing);

  const [creatorId, setCreatorId] = useState<string>("");
  const [from, setFrom] = useState(todayParis);
  const [to, setTo] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Reset à l'ouverture (pattern du dépôt : au rendu, pas dans un effet).
  const [lastOpen, setLastOpen] = useState(open);
  if (open !== lastOpen) {
    setLastOpen(open);
    setCreatorId("");
    setFrom(todayParis());
    setTo("");
  }

  // Une plage à l'envers ne part pas au serveur : sa query lèverait, et une
  // query qui lève emporte l'écran entier.
  const rangeOk = from !== "" && (to === "" || to >= from);
  const preview = useProjectQuery(
    api.pricingReassign.previewReassign,
    open && creatorId !== "" && rangeOk
      ? {
          creatorId: creatorId as Id<"creators">,
          pricingId,
          du: from,
          ...(to !== "" ? { au: to } : {}),
        }
      : "skip",
  );

  const money = (n: number, currency: string | null) => formatMoney(n, currency, locale);
  const termsText = (x: Terms) =>
    [
      t("termsFixed", { amount: money(x.montantFixe, x.currency), videos: x.nbVideosCible }),
      t("termsCpm", { amount: money(x.tauxCPM, x.currency) }),
      ...(x.seuilVuesFixe > 0
        ? [t("termsThreshold", { views: new Intl.NumberFormat(locale).format(x.seuilVuesFixe) })]
        : []),
      ...(x.minVuesParVideo > 0
        ? [t("termsMinPerVideo", { views: new Intl.NumberFormat(locale).format(x.minVuesParVideo) })]
        : []),
    ].join(" · ");
  const dayText = (day: string) =>
    new Date(`${day}T12:00:00Z`).toLocaleDateString(locale, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });
  const refusalText = (r: Refusal) => t(`refusal.${r}`);

  const canApply =
    preview !== undefined &&
    preview.toChange > 0 &&
    preview.currency.compatible &&
    !submitting;

  async function handleApply() {
    if (!preview) return;
    setSubmitting(true);
    try {
      const res = await apply({
        creatorId: creatorId as Id<"creators">,
        pricingId,
        du: from,
        ...(to !== "" ? { au: to } : {}),
        expected: preview.toChange,
      });
      toast.success(t("done", { count: res.changed, pricing: pricingName }));
      onOpenChange(false);
    } catch (e) {
      toast.error(convexErrorMessage(e));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn(FEN, "sm:max-w-2xl")}>
        <DialogHeader>
          <DialogTitle className="pr-10 text-[22px] leading-[1.2] font-semibold tracking-[-0.025em]">
            {t("title", { pricing: pricingName })}
          </DialogTitle>
          <DialogDescription className="text-[14.5px] leading-relaxed text-[var(--jv-tx2)]">
            {t("description")}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-w-0 flex-col gap-[18px]">
          {/* Colonne bornée aussi sur mobile : une piste `auto` prend la largeur
              du plus long nom de créatrice et pousse les champs hors de la modale. */}
          <div className="grid grid-cols-[minmax(0,1fr)] gap-3.5 sm:grid-cols-[minmax(0,1fr)_10rem_10rem]">
            <div className="jv-reglages-field">
              <Label htmlFor="apply-pricing-creator">{t("creator")}</Label>
              <Select
                value={creatorId}
                onValueChange={(v) => setCreatorId(v ?? "")}
                items={(creators ?? []).map((c) => ({ value: c._id, label: c.name }))}
              >
                <SelectTrigger
                  id="apply-pricing-creator"
                  className="h-10 w-full min-w-0 rounded-full pr-3 pl-4 text-[14.5px] data-[size=default]:h-10"
                >
                  <SelectValue placeholder={t("creatorPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {(creators ?? []).map((c) => (
                    <SelectItem key={c._id} value={c._id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="jv-reglages-field">
              <Label htmlFor="apply-pricing-from">{t("from")}</Label>
              <Input
                id="apply-pricing-from"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                disabled={submitting}
                className={CHAMP}
              />
            </div>
            <div className="jv-reglages-field">
              <Label htmlFor="apply-pricing-to">{t("to")}</Label>
              <Input
                id="apply-pricing-to"
                type="date"
                value={to}
                min={from || undefined}
                onChange={(e) => setTo(e.target.value)}
                disabled={submitting}
                className={CHAMP}
              />
            </div>
          </div>

          {!rangeOk ? (
            <p className="text-[14.5px] text-[var(--jv-warn)]">{t("rangeInvalid")}</p>
          ) : creatorId === "" ? (
            <p className="jv-reglages-hint">{t("pickCreator")}</p>
          ) : preview === undefined ? (
            <div className="flex flex-col gap-2">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-24 w-full rounded-[18px]" />
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <p className="text-[15px]">
                <b className="font-semibold">
                  {t("summary", { count: preview.toChange, pricing: pricingName })}
                </b>{" "}
                <span className="text-[var(--jv-tx2)]">{termsText(preview.terms)}</span>
              </p>
              {!preview.currency.compatible && (
                <div className="jv-reglages-note">
                  <AlertTriangleIcon aria-hidden />
                  <p>
                    {t("currencyMismatch", {
                      name: preview.creatorName,
                      creatorCurrency: (preview.currency.createatrice ?? "—").toUpperCase(),
                      pricingCurrency: (preview.currency.bareme ?? "—").toUpperCase(),
                    })}
                  </p>
                </div>
              )}
              {preview.videos.length === 0 ? (
                <p className="jv-reglages-hint">{t("noVideos")}</p>
              ) : (
                <ul
                  className="jv-reglages-sub jv-reglages-lines max-h-72 overflow-y-auto px-4 py-1"
                  data-testid="apply-pricing-videos"
                >
                  {preview.videos.map((v) => (
                    <li
                      key={v.assignmentId}
                      className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2.5 text-[14.5px]"
                    >
                      <span className="w-16 shrink-0 font-semibold tabular-nums">
                        {dayText(v.day)}
                      </span>
                      <span className="w-24 shrink-0 text-[13.5px] text-[var(--jv-tx2)]">
                        {tStatus(v.status as "todo")}
                      </span>
                      {/* Mobile : le barème actuel passe sous la ligne, pleine
                          largeur, au lieu de s'écraser entre deux colonnes fixes. */}
                      <span className="order-last min-w-0 basis-full text-[13.5px] text-[var(--jv-tx2)] sm:order-none sm:basis-0 sm:flex-1">
                        {v.currentPricingName ?? t("noPricing")}
                        {v.currentTerms && ` — ${termsText(v.currentTerms)}`}
                        {v.cycleStart !== null && v.cycleEnd !== null && (
                          <span className="block text-[var(--jv-tx3)]">
                            {t("cycle", { range: formatCycleRange(v.cycleStart, v.cycleEnd, locale) })}
                          </span>
                        )}
                      </span>
                      <span
                        className={
                          v.refusal === null
                            ? "tg v jv-reglages-tgs ml-auto shrink-0"
                            : "ml-auto shrink-0 text-[13px] text-[var(--jv-tx3)]"
                        }
                      >
                        {v.refusal === null ? t("willChange") : refusalText(v.refusal)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-[13px] leading-relaxed text-[var(--jv-tx3)]">{t("footnote")}</p>
            </div>
          )}
        </div>

        <DialogFooter className={FEN_PIED}>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
            className={BTN}
          >
            {t("cancel")}
          </Button>
          <Button onClick={handleApply} disabled={!canApply} className={BTN}>
            {t("apply", { count: preview?.toChange ?? 0 })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
