"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuthActions } from "@convex-dev/auth/react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { PlatformGlyph } from "@/components/portal/PlatformGlyph";
import { useCreatorProject } from "@/components/portal/CreatorProjectProvider";
import {
  useMyComptes,
  useMyProfile,
} from "@/components/portal/creator-data";
import { usePortalBase, useReadOnly } from "@/components/portal/ViewAsContext";
import { Skeleton } from "@/components/ui/skeleton";
import { InstallAppRow } from "@/components/portal/InstallAppRow";
import {
  DeleteAccountRow,
  DeletionPendingBanner,
} from "@/components/portal/AccountDeletion";
import { needsPaymentInfo } from "@/lib/creator-payment";
import { getCreatorTools } from "@/lib/creator-tools";
import { portalHref } from "@/lib/view-as";
import { cn } from "@/lib/utils";
import { useTranslations } from "next-intl";

/**
 * « MOI » — l'onglet de ce qu'on configure une fois et qu'on consulte rarement.
 *
 * Il réunit ce qui occupait quatre places dans la barre (Comptes, Profil, Guide,
 * Outils/Fichiers). Un écran de liens seul serait un détour : on y montre donc
 * ce qui peut demander un geste — l'état de chaque compte (chauffe du jour, bio
 * à appliquer) et des coordonnées de paiement manquantes.
 *
 * Chaque ligne mène à l'écran existant, qui garde toute sa fonction. Une ligne
 * de compte = le logo de la plateforme, le pseudo (UN seul « @ », cf
 * displayHandle) et son état ; « Déclarer un compte » est la dernière ligne de
 * la même liste. Les lignes de « Mon espace » ne portent que leur nom, plus un
 * état à droite quand il demande un geste (paiement à compléter).
 *
 * Écran RÉUTILISÉ en observation : pas de déconnexion (l'admin reste lui-même).
 */
type Compte = NonNullable<ReturnType<typeof useMyComptes>>[number];

function compteStatus(c: Compte): "warmup" | "actif" | "shadowban" | "archived" {
  if (c.status) return c.status;
  return c.actif ? "actif" : "archived";
}

export default function MoiScreen() {
  const t = useTranslations("portal");
  const { current } = useCreatorProject();
  const base = usePortalBase();
  const readOnly = useReadOnly();
  const profile = useMyProfile(current.projectId);
  const comptes = useMyComptes(current.projectId);
  const tools = getCreatorTools(current.slug);
  const showFiles = current.fileDropEnabled;
  const name = profile?.name ?? current.creatorName ?? "";

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      {/* Suppression du compte demandée : rappelée en tête tant qu'elle court. */}
      <DeletionPendingBanner projectId={current.projectId} />
      <header className="flex items-center gap-4">
        <span
          aria-hidden
          className="flex size-16 shrink-0 items-center justify-center rounded-full bg-slate-900 text-[22px] font-bold text-white"
        >
          {initialsOf(name)}
        </span>
        <div className="min-w-0 space-y-1">
          <h1 className="truncate text-[28px] leading-tight font-bold tracking-tight text-slate-900">
            {name || t("moi.title")}
          </h1>
          <p className="truncate text-[15px] font-medium text-slate-600">
            {t("moi.roleIn", { project: current.name })}
          </p>
        </div>
      </header>

      <section className="space-y-3" data-testid="moi-accounts">
        {/* Le titre reste un LIEN vers l'écran Comptes (chauffe, bio, ajout) :
            c'est le chemin quand aucun compte n'est encore déclaré. */}
        <h2>
          <Link
            href={portalHref(base, "/comptes")}
            className="text-[17px] font-bold text-slate-900 hover:underline"
          >
            {t("sidebar.comptes")}
          </Link>
        </h2>
        {comptes === undefined ? (
          <Skeleton className="h-32 w-full rounded-2xl" />
        ) : (
          <ul className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {comptes.length === 0 && (
              <li className="px-4 py-4 text-[15px] text-slate-600">
                {t("comptes.noneDeclared")}
              </li>
            )}
            {comptes.map((c) => (
              <li key={c._id}>
                <CompteRow compte={c} href={portalHref(base, "/comptes")} />
              </li>
            ))}
            {!readOnly && (
              <li>
                <Link
                  href={portalHref(base, "/comptes")}
                  className="flex min-h-16 items-center gap-3 px-4 py-3 text-[16px] font-semibold text-orange-700 transition-colors hover:bg-slate-50"
                >
                  <span
                    aria-hidden
                    className="flex size-10 shrink-0 items-center justify-center rounded-xl border-[1.5px] border-dashed border-slate-300"
                  >
                    <PlusIcon className="size-[18px]" />
                  </span>
                  {t("comptes.declare")}
                </Link>
              </li>
            )}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-[17px] font-bold text-slate-900">{t("moi.space")}</h2>
        <ul className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <li>
            <MoiRow
              href={portalHref(base, "/profil")}
              label={t("moi.payment")}
              status={
                profile && needsPaymentInfo(profile) ? t("moi.paymentTodo") : undefined
              }
            />
          </li>
          <li>
            <MoiRow href={portalHref(base, "/guide")} label={t("sidebar.guide")} />
          </li>
          {showFiles && (
            <li>
              <MoiRow href={portalHref(base, "/fichiers")} label={t("sidebar.fichiers")} />
            </li>
          )}
          {tools.length > 0 && (
            <li>
              <MoiRow href={portalHref(base, "/outils")} label={t("tools.title")} />
            </li>
          )}
          {!readOnly && <InstallAppRow />}
          <li>
            <MoiRow href={portalHref(base, "/profil")} label={t("moi.profile")} />
          </li>
        </ul>
      </section>

      {!readOnly && (
        <div className="space-y-2">
          <SignOutButton label={t("sidebar.logout")} />
          {/* Exigence App Store : fermer son compte depuis l'app. */}
          <DeleteAccountRow />
        </div>
      )}
    </div>
  );
}

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
}

const PILL = {
  emerald: "bg-emerald-50 text-emerald-700",
  amber: "bg-amber-50 text-amber-800",
  primary: "bg-primary/10 text-primary",
  slate: "bg-slate-100 text-slate-500",
  rose: "bg-rose-50 text-rose-700",
} as const;

function Pill({ tone, children }: { tone: keyof typeof PILL; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center rounded-full px-2 text-xs font-medium",
        PILL[tone],
      )}
    >
      {children}
    </span>
  );
}

/** Le pseudo tel qu'il s'affiche : UN seul « @ », qu'il soit enregistré avec
 *  ou sans (« @lea.snytch » s'affichait « @@lea.snytch »). */
export function displayHandle(handle: string): string {
  return `@${handle.trim().replace(/^@+/, "")}`;
}

function CompteRow({ compte: c, href }: { compte: Compte; href: string }) {
  const t = useTranslations("portal");
  const status = compteStatus(c);
  const checksDone = c.warmupProtocol?.dailyChecks?.length ?? 0;
  const handle = displayHandle(c.handle);
  return (
    <Link
      href={href}
      className="flex min-h-16 items-center gap-3 px-4 py-3 transition-colors hover:bg-slate-50"
    >
      <PlatformGlyph plateforme={c.plateforme} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[16px] font-semibold text-slate-900">{handle}</span>
        <span className="text-sm text-slate-600">{c.plateforme}</span>
        {(c.dueToday || c.bioStatus === "to_apply") && (
          <span className="mt-1.5 flex flex-wrap gap-1.5">
            {c.dueToday && <Pill tone="primary">{t("moi.account.checkToday")}</Pill>}
            {c.bioStatus === "to_apply" && <Pill tone="primary">{t("moi.account.bio")}</Pill>}
          </span>
        )}
      </span>
      {status === "actif" && <Pill tone="emerald">{t("moi.account.active")}</Pill>}
      {status === "warmup" && (
        <Pill tone="amber">
          {t("moi.account.warmup", { done: Math.min(checksDone, c.targetDays), target: c.targetDays })}
        </Pill>
      )}
      {status === "archived" && <Pill tone="slate">{t("moi.account.archived")}</Pill>}
      {status === "shadowban" && <Pill tone="rose">{t("moi.account.pending")}</Pill>}
    </Link>
  );
}

function MoiRow({
  href,
  label,
  status,
}: {
  href: string;
  label: string;
  /** Ce qui demande un geste (« À compléter »), à droite. Rien sinon. */
  status?: string;
}) {
  return (
    <Link
      href={href}
      className="flex min-h-14 items-center gap-3 px-4 py-3 text-[16px] text-slate-900 transition-colors hover:bg-slate-50"
    >
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {status && <span className="shrink-0 text-sm font-semibold text-orange-700">{status}</span>}
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-slate-400" />
    </Link>
  );
}

function SignOutButton({ label }: { label: string }) {
  const { signOut } = useAuthActions();
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={async () => {
        await signOut();
        router.push("/login");
      }}
      className="flex h-[52px] w-full items-center justify-center rounded-2xl border border-slate-300 bg-white text-[16px] font-semibold text-slate-900 transition-colors hover:bg-slate-50"
    >
      {label}
    </button>
  );
}
