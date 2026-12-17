"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { ChevronRightIcon, Loader2Icon, PlusIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useClipperProject } from "@/components/clip/ClipperProjectProvider";
import {
  useClipperBase,
  useClipperComptes,
  useMyClips,
  useQuotaWindow,
} from "@/components/clip/clipper-data";
import { useReadOnly } from "@/components/portal/ViewAsContext";
import { portalHref } from "@/lib/view-as";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useConvexError } from "@/lib/use-convex-error";
import { ASSIGNMENT_STATUS, type AssignmentStatus } from "@/lib/assignment-status";
import { formatDate } from "@/lib/format";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { useLabel } from "@/lib/use-label";
import { useTranslations } from "next-intl";
import {
  PHASE_INLINE_KEYS,
  accountPhaseAt,
  formatUtcDay,
  postsPerDayAt,
  utcDayKey,
} from "@/convex/accountPhase";
import { PLATEFORMES, type Plateforme } from "@/convex/platforms";
import { PlatformLogo } from "@/components/PlatformLogo";

/**
 * ESPACE CLIPPEUR — une page qui défile, deux objets : SES COMPTES et SES CLIPS.
 *
 * Pas de navigation : deux sections ne justifient pas une bottom-nav, et ses
 * gains n'existent pas encore (chantier pricing). Le montage, lui, se fait sur
 * une route dédiée (`/clip/clips/[id]`) — écran plein, script et dépôt.
 *
 * ⚠️ La phase et le quota sont DÉRIVÉS ici avec `convex/accountPhase.ts`, le
 * module que la garde serveur utilise. On reçoit l'ancre (`validatedAt`), jamais
 * une phase pré-calculée : un second calcul finirait par dériver du premier.
 */


function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
      {children}
    </h2>
  );
}

/**
 * Ce qu'un compte permet AUJOURD'HUI, en une phrase. La journée nommée est la
 * journée UTC — le même repère que le compteur et que le refus serveur.
 */
function EtatDuCompte({
  validatedAt,
  publiable,
  refusedReason,
  postsAujourdhui,
  at,
}: {
  validatedAt: number | null;
  publiable: boolean;
  refusedReason: string | null;
  postsAujourdhui: number;
  /**
   * Instant de référence — venu du SERVEUR (borne haute de la fenêtre de quota),
   * jamais de `Date.now()` côté client. Deux raisons : l'horloge du navigateur
   * peut être décalée de la journée UTC que le serveur compte, et la règle de
   * pureté React interdit un appel impur au rendu.
   */
  at: number;
}) {
  const tLabel = useLabel();
  const loc = useIntlLocale();
  const tc = useTranslations("clip");
  if (refusedReason !== null) {
    return (
      <p className="text-xs text-rose-700">
        {tc("accountRefused", { reason: refusedReason })}
      </p>
    );
  }
  if (validatedAt === null) {
    return (
      <p className="text-xs text-slate-500">{tc("awaitingApproval")}</p>
    );
  }
  const phase = accountPhaseAt(validatedAt, at);
  const quota = postsPerDayAt(validatedAt, at);
  const reste = Math.max(0, quota - postsAujourdhui);
  return (
    <div className="space-y-0.5">
      <p className="text-xs text-slate-600">
        {tc("phaseLine", {
          phase: phase ? tLabel(PHASE_INLINE_KEYS[phase]) : tc("phaseUnknown"),
        })}
        {quota === 0
          ? tc("quotaNoneAtPhase")
          : tc("quotaUsed", {
              count: postsAujourdhui,
              quota,
              date: formatUtcDay(at, loc),
            })}
      </p>
      {quota > 0 && (
        <p className="text-xs font-medium text-slate-900">
          {reste === 0
            ? tc("quotaReached")
            : tc("quotaLeft", { count: reste })}
        </p>
      )}
      {!publiable && quota > 0 && (
        <p className="text-xs text-amber-700">
          {tc("accountNotActivated")}
        </p>
      )}
    </div>
  );
}

function DeclarerCompte() {
  const showError = useConvexError();
  const tc = useTranslations("clip");
  const { projectId } = useClipperProject();
  const declarer = useMutation(api.comptes.declareClipperCompte);
  const [ouvert, setOuvert] = useState(false);
  const [plateforme, setPlateforme] = useState<Plateforme>("TikTok");
  const [handle, setHandle] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await declarer({
        projectId,
        plateforme,
        handle,
        ...(url.trim() ? { url: url.trim() } : {}),
      });
      toast.success(tc("accountDeclared"));
      setHandle("");
      setUrl("");
      setOuvert(false);
    } catch (err) {
      toast.error(showError(err, tc("declareFailed")));
    } finally {
      setBusy(false);
    }
  }

  if (!ouvert) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOuvert(true)}>
        <PlusIcon className="mr-2 size-4" />
        {tc("declareAccount")}
      </Button>
    );
  }

  return (
    <Card>
      <CardContent className="space-y-3 py-4">
        <form onSubmit={onSubmit} className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="clip-plateforme" className="text-xs">
              {tc("platform")}
            </Label>
            <select
              id="clip-plateforme"
              value={plateforme}
              onChange={(e) => setPlateforme(e.target.value as Plateforme)}
              className="h-9 w-full rounded-md border border-slate-200 bg-white px-3 text-sm"
            >
              {PLATEFORMES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="clip-handle" className="text-xs">
              {tc("handle")}
            </Label>
            <Input
              id="clip-handle"
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder={tc("handlePlaceholder")}
              required
            />
            <p className="text-xs text-slate-500">
              {tc("handleHint")}
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="clip-url" className="text-xs">
              {tc("profileUrl")}
            </Label>
            <Input
              id="clip-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://…"
            />
          </div>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
              {tc("declare")}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setOuvert(false)}
            >
              {tc("cancel")}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function MesComptes() {
  const tc = useTranslations("clip");
  const { projectId } = useClipperProject();
  const readOnly = useReadOnly();
  const comptes = useClipperComptes(projectId);
  const quota = useQuotaWindow(projectId);

  // On attend AUSSI le quota : il porte l'instant de référence du serveur, et
  // afficher les comptes sans lui reviendrait à annoncer « 0 publié » avant de
  // savoir. Un compteur faux est pire que pas de compteur.
  if (comptes === undefined || quota === undefined) {
    return <Skeleton className="h-24 w-full" />;
  }

  // Dernier instant de la journée UTC courante CÔTÉ SERVEUR (borne exclusive de
  // la fenêtre − 1 ms). Le champ, le compteur et le refus parlent donc du même
  // jour, sans dépendre de l'horloge du navigateur.
  const maintenant = quota.windowEnd - 1;
  const aujourdhui = utcDayKey(maintenant);
  const postsDuJour = (handle: string) =>
    quota.comptes.find((c) => c.handle === handle)?.parJour[aujourdhui] ?? 0;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <SectionTitle>{tc("myAccounts")}</SectionTitle>
        {/* Déclarer un compte est un geste du clippeur : absent en observation,
            pas grisé (le serveur refuse déjà `declareClipperCompte` à un admin). */}
        {readOnly ? null : <DeclarerCompte />}
      </div>
      {comptes.length === 0 ? (
        <Card>
          <CardContent className="py-6 text-center text-sm text-slate-500">
            {tc("noAccount")}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {comptes.map((c) => (
            <Card key={c._id}>
              <CardContent className="space-y-1.5 py-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-sm text-slate-900">
                    {c.handle}
                  </span>
                  <Badge variant="outline" className="shrink-0">
                    <PlatformLogo plateforme={c.plateforme} />
                    {c.plateforme}
                  </Badge>
                </div>
                <EtatDuCompte
                  validatedAt={c.validatedAt}
                  publiable={c.publiable}
                  refusedReason={c.refusedReason}
                  postsAujourdhui={postsDuJour(c.handle)}
                  at={maintenant}
                />
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function MesClips() {
  const tc = useTranslations("clip");
  const tLabel = useLabel();
  const loc = useIntlLocale();
  const { projectId } = useClipperProject();
  const clips = useMyClips(projectId);
  const base = useClipperBase();

  if (clips === undefined) return <Skeleton className="h-32 w-full" />;

  return (
    <div className="space-y-3">
      <SectionTitle>{tc("myClips")}</SectionTitle>
      {clips.length === 0 ? (
        <Card>
          <CardContent className="py-6 text-center text-sm text-slate-500">
            {tc("noClips")}
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {clips.map((c) => {
            const badge = ASSIGNMENT_STATUS[c.status as AssignmentStatus];
            return (
              <Link
                key={c._id}
                href={portalHref(base, `/clips/${c._id}`)}
                prefetch={false}
                className="block"
              >
                <Card className="transition-colors hover:border-slate-300">
                  <CardContent className="flex items-center gap-3 py-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" className={badge?.className}>
                          {badge ? tLabel(badge.labelKey) : c.status}
                        </Badge>
                        {c.dueDate !== undefined && (
                          <span className="text-xs text-slate-500">
                            {tc("dueOn", { date: formatDate(c.dueDate, loc) })}
                          </span>
                        )}
                      </div>
                      <p className="truncate text-sm text-slate-600">
                        {c.targets.length === 0
                          ? tc("noTargetShort")
                          : c.targets.map((t, i) => (
                              <Fragment key={`${t.platform}-${t.accountHandle ?? ""}`}>
                                {i > 0 && ", "}
                                <PlatformLogo plateforme={t.platform} className="mr-[0.4em]" />
                                {t.accountHandle
                                  ? `${t.platform} · ${t.accountHandle}`
                                  : t.platform}
                              </Fragment>
                            ))}
                      </p>
                    </div>
                    <ChevronRightIcon className="size-4 shrink-0 text-slate-400" />
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ClipperSpaceScreen() {
  return (
    <div className="space-y-8">
      <MesComptes />
      <MesClips />
    </div>
  );
}
