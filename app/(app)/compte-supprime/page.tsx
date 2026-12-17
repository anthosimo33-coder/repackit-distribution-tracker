"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { CheckIcon } from "lucide-react";

/**
 * Fin de la suppression IMMÉDIATE d'un compte créateur (maquette 4A2) : la
 * personne n'avait rien à toucher, tout est effacé, la session avec.
 *
 * Page publique (proxy.ts, AppShell) : quand on y arrive, le compte n'existe
 * plus — un écran du portail serait démonté par sa propre garde. Rien n'y est
 * lu : la page ne dit que ce qui vient de se passer.
 */
export default function CompteSupprimePage() {
  const t = useTranslations("portal.moi.deletion");
  return (
    <main className="flex min-h-dvh flex-col bg-slate-50 px-5 pt-[max(env(safe-area-inset-top),4rem)] pb-[max(env(safe-area-inset-bottom),1.5rem)]">
      <div className="mx-auto flex w-full max-w-md flex-1 flex-col">
        <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
          <span
            aria-hidden
            className="flex size-16 items-center justify-center rounded-full bg-slate-900 text-white"
          >
            <CheckIcon className="size-8" />
          </span>
          <h1 className="text-[28px] leading-tight font-bold tracking-tight text-slate-900">
            {t("doneTitle")}
          </h1>
          <p className="text-[17px] text-slate-700">{t("doneBody")}</p>
        </div>
        <Link
          href="/login"
          className="flex h-14 w-full items-center justify-center rounded-2xl bg-slate-900 text-[17px] font-semibold text-white transition-colors hover:bg-slate-800"
        >
          {t("doneClose")}
        </Link>
      </div>
    </main>
  );
}
