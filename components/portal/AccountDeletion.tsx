"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { useAuthActions } from "@convex-dev/auth/react";
import { useTranslations } from "next-intl";
import { ArrowLeftIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Skeleton } from "@/components/ui/skeleton";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import { usePortalBase, useReadOnly } from "@/components/portal/ViewAsContext";
import { formatMoneyByCurrency, hasAmount } from "@/lib/money-by-currency";
import { useConvexError } from "@/lib/use-convex-error";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { portalHref } from "@/lib/view-as";
import { cn } from "@/lib/utils";

/**
 * FERMER SON COMPTE depuis l'app (exigence App Store) — maquettes 4B1 et 4B2.
 *
 * Variante B (cf convex/accountDeletion.ts) : on lui paie d'abord ce qu'on lui
 * doit, puis on efface. Deux pièces :
 *   - `AccountDeletionScreen`, l'écran qui annonce le calendrier et envoie la
 *     demande (route /app/moi/suppression) ;
 *   - `DeletionPendingBanner`, le bandeau en tête de Moi tant que la demande
 *     court, avec « Annuler la demande » jusqu'à la date du dernier paiement.
 *
 * Jamais publié : rien à lui verser, l'effacement est immédiat. Le compte de
 * connexion disparaît avec lui, donc l'écran de fin ne peut pas vivre dans le
 * portail (sa garde le démonte) : on déconnecte et on l'envoie sur la page
 * publique /compte-supprime (maquette 4A2).
 *
 * Rien de tout ça en « voir comme » : l'équipe lit la demande sur la fiche.
 */

function useDayMonth() {
  const loc = useIntlLocale();
  return (ts: number) =>
    new Date(ts).toLocaleDateString(loc, { day: "numeric", month: "long" });
}

export function AccountDeletionScreen() {
  const t = useTranslations("portal.moi.deletion");
  const router = useRouter();
  const base = usePortalBase();
  const readOnly = useReadOnly();
  const { current } = useCreatorProject();
  const projectId = current.projectId;
  const { signOut } = useAuthActions();
  const showError = useConvexError();
  const loc = useIntlLocale();
  const dayMonth = useDayMonth();
  const plan = useQuery(
    api.accountDeletion.myDeletionPlan,
    readOnly ? "skip" : { projectId },
  );
  const pending = useQuery(
    api.accountDeletion.myDeletionRequest,
    readOnly ? "skip" : { projectId },
  );
  const request = useMutation(api.accountDeletion.requestAccountDeletion);
  const [busy, setBusy] = useState(false);
  const moi = portalHref(base, "/moi");

  async function onConfirm() {
    setBusy(true);
    try {
      const res = await request({ projectId });
      if (res.status === "done") {
        // Le compte n'existe peut-être plus : la déconnexion peut échouer côté
        // serveur, elle efface quand même la session de cet appareil.
        try {
          await signOut();
        } catch {
          // rien : on part de toute façon.
        }
        router.replace("/compte-supprime");
        return;
      }
      router.replace(moi);
    } catch (e) {
      toast.error(showError(e, t("error")));
      setBusy(false);
    }
  }

  if (readOnly) return null;

  const back = (
    <Link
      href={moi}
      className="inline-flex min-h-11 items-center gap-1 text-[15px] font-medium text-slate-600 hover:text-slate-900"
    >
      <ArrowLeftIcon aria-hidden className="size-4" />
      {t("back")}
    </Link>
  );

  if (plan === undefined || pending === undefined) {
    return (
      <div className="mx-auto max-w-2xl space-y-6">
        {back}
        <Skeleton className="h-10 w-2/3 rounded-xl" />
        <Skeleton className="h-56 w-full rounded-2xl" />
      </div>
    );
  }

  // Déjà demandée (deux appareils, retour arrière) : Moi porte le bandeau.
  if (pending !== null) {
    return (
      <div className="mx-auto max-w-2xl space-y-6">
        {back}
        <p className="text-[17px] text-slate-700">{t("alreadyRequested")}</p>
      </div>
    );
  }

  const now = plan.payoutAt === null;
  const owed = formatMoneyByCurrency(plan.owed, loc, current.payCurrency);

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-12rem)] max-w-2xl flex-col gap-6">
      {back}
      <header className="space-y-2">
        <h1 className="text-[34px] leading-tight font-bold tracking-tight text-slate-900">
          {t("title")}
        </h1>
        <p className="text-[17px] text-slate-700">{now ? t("subNow") : t("sub")}</p>
      </header>

      {plan.payoutAt !== null && plan.deleteBy !== null && (
        <>
          <ol
            className="space-y-5 rounded-2xl border border-[#E7E7EA] bg-white p-5"
            data-testid="deletion-timeline"
          >
            <Step label={t("today")} text={t("noNewMissions")} />
            <Step
              label={dayMonth(plan.payoutAt)}
              text={
                hasAmount(plan.owed)
                  ? t("lastPayout", { amount: owed })
                  : t("cycleEnd")
              }
            />
            <Step
              label={t("deleteBy", { date: dayMonth(plan.deleteBy) })}
              text={t("erased")}
              last
            />
          </ol>
          <p className="text-[15px] text-slate-600">
            {t("changeMind", { date: dayMonth(plan.payoutAt) })}
          </p>
        </>
      )}

      <div className="mt-auto space-y-3 pt-4">
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-[#D92D20] text-[19px] font-bold text-white transition-colors hover:bg-[#B42318] disabled:opacity-70"
        >
          {busy && <Loader2Icon aria-hidden className="size-5 animate-spin" />}
          {now ? t("confirmNow") : t("confirm")}
        </button>
        <Link
          href={moi}
          className="flex h-[52px] w-full items-center justify-center rounded-2xl border border-[#D4D4D8] bg-white text-[17px] font-semibold text-slate-900 transition-colors hover:bg-slate-50"
        >
          {t("keep")}
        </Link>
      </div>
    </div>
  );
}

function Step({ label, text, last }: { label: string; text: string; last?: boolean }) {
  return (
    <li className="flex gap-3.5">
      <span
        aria-hidden
        className={cn(
          "mt-1.5 size-3 shrink-0 rounded-full",
          last ? "bg-[#D92D20]" : "bg-[#FF5200]",
        )}
      />
      <span className="min-w-0 space-y-0.5">
        <span className="block text-[14px] font-semibold text-[#6B6B76]">{label}</span>
        <span className="block text-[17px] font-semibold text-slate-900">{text}</span>
      </span>
    </li>
  );
}

/**
 * Bandeau 4B2, en tête de Moi, tant qu'une demande court. « Annuler la
 * demande » disparaît à la date du dernier paiement : passé ce jour, le serveur
 * refuserait de toute façon.
 */
export function DeletionPendingBanner({ projectId }: { projectId: Id<"projects"> }) {
  const t = useTranslations("portal.moi.deletion");
  const readOnly = useReadOnly();
  const { current } = useCreatorProject();
  const loc = useIntlLocale();
  const dayMonth = useDayMonth();
  const showError = useConvexError();
  const pending = useQuery(
    api.accountDeletion.myDeletionRequest,
    readOnly ? "skip" : { projectId },
  );
  const plan = useQuery(
    api.accountDeletion.myDeletionPlan,
    readOnly || !pending ? "skip" : { projectId },
  );
  const cancel = useMutation(api.accountDeletion.cancelAccountDeletion);
  const [busy, setBusy] = useState(false);
  // L'heure est lue au rendu : le bandeau ne reste pas ouvert des jours.
  const [now] = useState(() => Date.now());

  if (readOnly || !pending) return null;

  const owed = plan && hasAmount(plan.owed)
    ? formatMoneyByCurrency(plan.owed, loc, current.payCurrency)
    : null;
  const canCancel = now < pending.payoutAt;

  async function onCancel() {
    setBusy(true);
    try {
      await cancel({ projectId });
      toast.success(t("cancelled"));
    } catch (e) {
      toast.error(showError(e, t("error")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      role="status"
      data-testid="deletion-banner"
      className="space-y-1.5 rounded-2xl border border-[#FFD8C2] bg-[#FFF1EA] px-4 pt-4 pb-2"
    >
      <h2 className="text-[17px] font-bold text-slate-900">{t("bannerTitle")}</h2>
      <p className="text-[15px] text-slate-700">
        {owed
          ? t("bannerBody", { date: dayMonth(pending.deleteBy), amount: owed })
          : t("bannerBodyNoAmount", { date: dayMonth(pending.deleteBy) })}
      </p>
      {canCancel ? (
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="inline-flex min-h-11 items-center gap-2 text-[15px] font-semibold text-orange-700 hover:underline disabled:opacity-70"
        >
          {busy && <Loader2Icon aria-hidden className="size-4 animate-spin" />}
          {t("cancel")}
        </button>
      ) : (
        <p className="pb-2 text-[15px] text-slate-600">{t("tooLateToCancel")}</p>
      )}
    </section>
  );
}

/** La ligne rouge « Supprimer mon compte », sous la déconnexion. */
export function DeleteAccountRow() {
  const t = useTranslations("portal.moi.deletion");
  const base = usePortalBase();
  const readOnly = useReadOnly();
  const { current } = useCreatorProject();
  const pending = useQuery(
    api.accountDeletion.myDeletionRequest,
    readOnly ? "skip" : { projectId: current.projectId },
  );
  // Demande en cours : le bandeau en haut de Moi tient lieu de ligne.
  if (readOnly || pending !== null) return null;
  return (
    <Link
      href={portalHref(base, "/moi/suppression")}
      className="flex h-[52px] w-full items-center justify-center rounded-2xl text-[16px] font-semibold text-[#D92D20] transition-colors hover:bg-rose-50"
    >
      {t("row")}
    </Link>
  );
}
