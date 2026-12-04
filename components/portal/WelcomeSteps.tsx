"use client";

import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { CheckIcon, ChevronRightIcon, CirclePlayIcon } from "lucide-react";
import { ModelVideoEmbed } from "@/components/portal/ModelVideoEmbed";
import { displayHandle } from "@/lib/display-handle";
import { useWelcomeModelVideo } from "@/components/portal/creator-data";
import { useConvexError } from "@/lib/use-convex-error";
import { portalHref } from "@/lib/view-as";
import type { AccountStep, Welcome } from "@/lib/creator-welcome";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";

/**
 * LES PREMIERS PAS (axe 8, choix A) — l'écran d'arrivée d'une créatrice.
 *
 *  - `WelcomeList` (maquette A1) : « Bienvenue Léa », « 0 sur 3 », l'étape à
 *    faire dépliée (le pseudo TikTok s'ajoute SUR PLACE), les autres en lignes.
 *    L'étape 1 suit ensuite la chauffe, puis la validation de l'équipe en
 *    régime strict (décision du 04/12).
 *  - `WelcomeReady` (maquette A2) : « Tout est prêt », les trois étapes cochées,
 *    une vidéo modèle à regarder en attendant la première mission.
 *
 * Sur ordinateur, deux colonnes (règle du 26/11) : le titre à gauche, les
 * étapes à droite. En « voir comme » : lecture seule, aucun champ.
 *
 * `variant="card"` : la même liste dans la colonne de l'accueil, pour une
 * créatrice qui a déjà des missions mais dont le compte ne peut plus en
 * recevoir (régime strict) — c'était l'ancienne checklist d'onboarding.
 */

const STEP_HREF = { 1: "/comptes", 2: "/profil", 3: "/guide" } as const;

export function WelcomeList({
  welcome,
  name,
  projectId,
  base,
  readOnly,
  variant = "page",
}: {
  welcome: Welcome;
  name: string | null;
  projectId: Id<"projects">;
  base: string;
  readOnly: boolean;
  variant?: "page" | "card";
}) {
  const t = useTranslations("portal.welcome");
  const tDash = useTranslations("portal.dashboard");
  const current = welcome.current ?? 1;
  const others = ([1, 2, 3] as const).filter((n) => n !== current);

  const progress = (
    <div className="space-y-2.5">
      <span data-testid="welcome-progress" className="text-sm font-semibold text-slate-700">
        {t("progress", { done: welcome.done })}
      </span>
      <div aria-hidden className="grid grid-cols-3 gap-1.5">
        {[0, 1, 2].map((i) => (
          <span
            key={i}
            className={cn("h-1.5 rounded-full", i < welcome.done ? "bg-primary" : "bg-[#e4e4e7]")}
          />
        ))}
      </div>
    </div>
  );

  const steps = (
    <div className="space-y-4">
      <CurrentStep
        n={current}
        welcome={welcome}
        projectId={projectId}
        base={base}
        readOnly={readOnly}
      />
      <ul className="overflow-hidden rounded-2xl border border-[#e7e7ea] bg-white">
        {others.map((n, i) => (
          <li key={n} className={cn(i > 0 && "border-t border-[#e7e7ea]")}>
            <StepRow n={n} welcome={welcome} base={base} />
          </li>
        ))}
      </ul>
    </div>
  );

  if (variant === "card") {
    return (
      <section data-testid="welcome-list" data-variant="card" className="space-y-5">
        <h2 className="text-[22px] leading-tight font-bold tracking-tight text-slate-900">
          {tDash("onboardTitle")}
        </h2>
        {progress}
        {steps}
      </section>
    );
  }

  return (
    <section
      data-testid="welcome-list"
      data-variant="page"
      className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-start lg:gap-16 lg:pt-6"
    >
      <div className="space-y-6 lg:sticky lg:top-10 lg:space-y-8">
        <div className="space-y-2 lg:space-y-4">
          <h1 className="text-[34px] leading-[1.1] font-bold tracking-tight text-slate-900 lg:text-[56px] lg:leading-[1.05]">
            {name ? t("title", { name }) : t("titleNoName")}
          </h1>
          <p className="text-[17px] leading-relaxed text-slate-700 lg:text-xl">{t("subtitle")}</p>
        </div>
        {progress}
      </div>
      {steps}
    </section>
  );
}

/** Le titre d'une étape. */
function useStepTitle() {
  const t = useTranslations("portal.welcome");
  return (n: 1 | 2 | 3, account: AccountStep): string =>
    n === 1
      ? account.kind === "managed"
        ? t("account.managedTitle")
        : t("account.title", {
            platform: account.kind === "add" ? "TikTok" : account.plateforme,
          })
      : n === 2
        ? t("payment.title")
        : t("guide.title");
}

function StepBadge({ n, done, on }: { n: number; done: boolean; on?: boolean }) {
  return done ? (
    <span
      aria-hidden
      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#e9f7ef]"
    >
      <CheckIcon className="size-4 text-[#067647]" strokeWidth={2.6} />
    </span>
  ) : (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center rounded-full text-[15px] font-bold",
        on ? "bg-primary text-white" : "bg-[#f1f1f3] text-slate-700",
      )}
    >
      {n}
    </span>
  );
}

const isDone = (n: 1 | 2 | 3, w: Welcome) =>
  n === 1 ? w.account.kind === "done" || w.account.kind === "managed" : n === 2 ? w.payment : w.guide;

/** Une étape repliée : son numéro (ou sa coche), son titre, un chevron. */
function StepRow({ n, welcome, base }: { n: 1 | 2 | 3; welcome: Welcome; base: string }) {
  const t = useTranslations("portal.welcome");
  const title = useStepTitle();
  const done = isDone(n, welcome);
  const a = welcome.account;
  const sub =
    n === 1 && a.kind === "done"
      ? displayHandle(a.handle)
      : n === 3 && !done
        ? t("guide.hint")
        : null;
  return (
    <Link
      href={portalHref(base, STEP_HREF[n])}
      prefetch={false}
      data-testid={`welcome-step-${n}`}
      data-done={done}
      className="flex items-center gap-3.5 p-4 text-slate-900 transition-colors hover:bg-slate-50"
    >
      <StepBadge n={n} done={done} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-base font-semibold">{title(n, a)}</span>
        {sub && <span className="truncate text-sm text-slate-500">{sub}</span>}
      </span>
      <ChevronRightIcon aria-hidden className="size-5 shrink-0 text-slate-500" />
    </Link>
  );
}

/** L'étape à faire, dépliée (maquette A1). */
function CurrentStep({
  n,
  welcome,
  projectId,
  base,
  readOnly,
}: {
  n: 1 | 2 | 3;
  welcome: Welcome;
  projectId: Id<"projects">;
  base: string;
  readOnly: boolean;
}) {
  const t = useTranslations("portal.welcome");
  const title = useStepTitle();
  const a = welcome.account;
  let body: ReactNode = null;
  let action: ReactNode = null;
  if (n === 1) {
    if (a.kind === "add") {
      body = t("account.body");
      if (!readOnly) action = <AddAccountForm projectId={projectId} />;
    } else if (a.kind === "warmup") {
      body = (
        <>
          <span className="font-semibold text-slate-900">{displayHandle(a.handle)}</span>
          {" · "}
          {t("account.warmup", { done: a.done, target: a.target })}
        </>
      );
      action = a.dueToday ? (
        <StepButton href={portalHref(base, "/comptes")}>{t("account.warmupCta")}</StepButton>
      ) : (
        <p className="text-[15px] text-slate-500">{t("account.warmupTomorrow")}</p>
      );
    } else if (a.kind === "validation") {
      body = (
        <>
          <span className="font-semibold text-slate-900">{displayHandle(a.handle)}</span>
          {" · "}
          {t("account.validation")}
        </>
      );
    } else if (a.kind === "bio") {
      body = (
        <>
          <span className="font-semibold text-slate-900">{displayHandle(a.handle)}</span>
          {" · "}
          {t("account.bio")}
        </>
      );
      action = <StepButton href={portalHref(base, "/comptes")}>{t("account.bioCta")}</StepButton>;
    }
  } else if (n === 2) {
    body = t("payment.body");
    action = <StepButton href={portalHref(base, "/profil")}>{t("payment.cta")}</StepButton>;
  } else {
    body = t("guide.body");
    action = <StepButton href={portalHref(base, "/guide")}>{t("guide.cta")}</StepButton>;
  }
  return (
    <section
      data-testid="welcome-current"
      data-step={n}
      data-kind={n === 1 ? a.kind : undefined}
      className="flex flex-col gap-4 rounded-[20px] border border-[#e7e7ea] bg-white p-5 lg:gap-5 lg:p-8"
    >
      <div className="flex items-center gap-3.5">
        <StepBadge n={n} done={false} on />
        <h2 className="text-[22px] leading-tight font-bold tracking-tight text-slate-900 lg:text-[26px]">
          {title(n, a)}
        </h2>
      </div>
      {body && <p className="text-base leading-relaxed text-slate-700 lg:text-[17px]">{body}</p>}
      {action}
    </section>
  );
}

function StepButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      prefetch={false}
      className="flex h-14 items-center justify-center rounded-[14px] bg-primary text-[19px] font-bold text-primary-foreground transition-colors hover:bg-primary/90"
    >
      {children}
    </Link>
  );
}

/** Étape 1 sur place : le pseudo TikTok, un bouton (maquette A1). */
function AddAccountForm({ projectId }: { projectId: Id<"projects"> }) {
  const t = useTranslations("portal.welcome");
  const td = useTranslations("portal.declare");
  const showError = useConvexError();
  const declare = useMutation(api.comptes.declareCompte);
  const id = useId();
  const [handle, setHandle] = useState("");
  const [sending, setSending] = useState(false);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (sending || handle.trim() === "") return;
        setSending(true);
        try {
          await declare({ projectId, plateforme: "TikTok", handle: handle.trim() });
          toast.success(td("declared"));
          setHandle("");
        } catch (err) {
          toast.error(showError(err, td("error")));
        } finally {
          setSending(false);
        }
      }}
    >
      <div className="flex flex-col gap-2">
        <label htmlFor={id} className="text-sm font-semibold text-slate-900">
          {t("account.label")}
        </label>
        <input
          id={id}
          type="text"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          placeholder={t("account.placeholder")}
          autoComplete="off"
          autoCapitalize="none" // i18n-exempt: attribut HTML, pas du texte
          spellCheck={false}
          data-testid="welcome-handle"
          className="h-[52px] rounded-[14px] border border-[#d4d4d8] bg-white px-4 text-[17px] text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none"
        />
      </div>
      <button
        type="submit"
        disabled={sending}
        data-testid="welcome-add"
        className="flex h-14 items-center justify-center rounded-[14px] bg-primary text-[19px] font-bold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
      >
        {t("account.cta")}
      </button>
    </form>
  );
}

/** « Tout est prêt » (maquette A2). */
export function WelcomeReady({
  welcome,
  projectId,
}: {
  welcome: Welcome;
  projectId: Id<"projects">;
}) {
  const t = useTranslations("portal.welcome");
  const video = useWelcomeModelVideo(projectId, true);
  const [watching, setWatching] = useState(false);
  const a = welcome.account;
  const rows = [
    a.kind === "done"
      ? t("ready.account", { platform: a.plateforme, handle: displayHandle(a.handle) })
      : t("account.managedTitle"),
    t("ready.payment"),
    t("guide.title"),
  ];
  return (
    <section
      data-testid="welcome-ready"
      className="grid gap-8 pt-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:items-start lg:gap-16"
    >
      <div className="flex flex-col items-start gap-5 lg:gap-7">
        <span className="flex size-[88px] items-center justify-center rounded-full bg-primary lg:size-28">
          <CheckIcon aria-hidden className="size-11 text-white lg:size-14" strokeWidth={2.4} />
        </span>
        <div className="space-y-2.5 lg:space-y-4">
          <h1 className="text-[34px] leading-[1.1] font-bold tracking-tight text-slate-900 lg:text-[56px] lg:leading-[1.05]">
            {t("ready.title")}
          </h1>
          <p className="text-[17px] leading-relaxed text-slate-700 lg:text-xl">{t("ready.body")}</p>
        </div>
      </div>
      <div className="space-y-8">
        <ul className="overflow-hidden rounded-2xl border border-[#e7e7ea] bg-white">
          {rows.map((label, i) => (
            <li
              key={i}
              className={cn(
                "flex items-center gap-3.5 p-4 text-base font-semibold text-slate-900",
                i > 0 && "border-t border-[#e7e7ea]",
              )}
            >
              <span
                aria-hidden
                className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[#e9f7ef]"
              >
                <CheckIcon className="size-4 text-[#067647]" strokeWidth={2.6} />
              </span>
              {label}
            </li>
          ))}
        </ul>
        {video &&
          (watching ? (
            <ModelVideoEmbed video={video} />
          ) : (
            <button
              type="button"
              onClick={() => setWatching(true)}
              data-testid="welcome-model-video"
              className="flex h-[52px] w-full items-center justify-center gap-2.5 rounded-[14px] border border-[#d4d4d8] bg-white text-base font-semibold text-slate-900 transition-colors hover:bg-slate-50"
            >
              <CirclePlayIcon aria-hidden className="size-5" />
              {t("ready.model")}
            </button>
          ))}
      </div>
    </section>
  );
}
