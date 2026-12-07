"use client";

import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { useIsMobile } from "@/components/layout/use-is-mobile";
import { useFormatDuree } from "@/components/admin/ReviewDelayCard";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";

type Envois = FunctionReturnType<typeof api.videoSendFailures.listRecent>;
type Ligne = Envois["lignes"][number];

/**
 * ENVOIS RATÉS — sur l'écran Validation, sous la file : les vidéos qu'un
 * créateur a essayé d'envoyer sans y arriver (fichier refusé par le téléphone,
 * envoi coupé, refus du stockage ou de Jarvia), avec le message qu'il a vu.
 *
 * Avant, ces échecs ne laissaient aucune trace : l'équipe l'apprenait par un
 * message du créateur, et devait lui demander une capture.
 *
 * Même bloc que la file (`review.manage`). « Vidéo arrivée » dit si la mission
 * a reçu sa vidéo depuis : un échec suivi d'un envoi réussi ne demande rien.
 */
export function VideoSendFailures() {
  const tr = useTranslations("admin.validation.VideoSendFailures");
  const isMobile = useIsMobile();
  const loc = useIntlLocale();
  const envois = useProjectQuery(api.videoSendFailures.listRecent, {});

  // Avant `mesureDepuis`, rien n'était relevé : « aucun envoi raté » ne vaut que
  // depuis ce jour-là quand il tombe dans la fenêtre (absent ≠ aucun).
  const depuis =
    envois === undefined ? null : new Date(`${envois.mesureDepuis}T00:00:00`);

  return (
    <section className="space-y-3" data-testid="send-failures">
      <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500">
        {tr("titre", { jours: envois?.jours ?? 7 })}
      </h2>
      {envois === undefined ? (
        <Skeleton className="h-24 w-full" />
      ) : envois.lignes.length === 0 ? (
        <Card>
          <CardContent className="py-6 text-center text-sm text-slate-500" data-testid="send-failures-empty">
            {envois.releveRecent && depuis
              ? tr("aucunDepuis", {
                  date: depuis.toLocaleDateString(loc, { day: "numeric", month: "long" }),
                })
              : tr("aucun", { jours: envois.jours })}
          </CardContent>
        </Card>
      ) : isMobile ? (
        <Card className="py-0">
          <ul className="divide-y divide-slate-100">
            {envois.lignes.map((l) => (
              <li key={l._id} className="space-y-2 p-4" data-testid="send-failure">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-semibold text-slate-900">{l.creatorName}</span>
                  <Quand at={l.at} />
                </div>
                <Quoi l={l} />
                <Erreur l={l} />
                <Fichier l={l} />
                {/* Pas de mission (vidéo en plus) : rien à suivre, pas de tiret seul. */}
                {l.mission !== null && <Arrivee l={l} />}
              </li>
            ))}
          </ul>
        </Card>
      ) : (
        <Card>
          <CardContent className="overflow-x-auto p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr("quand")}</TableHead>
                  <TableHead>{tr("createur")}</TableHead>
                  <TableHead>{tr("quoi")}</TableHead>
                  <TableHead>{tr("erreur")}</TableHead>
                  <TableHead>{tr("fichier")}</TableHead>
                  <TableHead>{tr("depuis")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {envois.lignes.map((l) => (
                  <TableRow key={l._id} data-testid="send-failure" className="align-top">
                    <TableCell className="whitespace-nowrap">
                      <Quand at={l.at} />
                    </TableCell>
                    <TableCell className="font-medium text-slate-900">{l.creatorName}</TableCell>
                    <TableCell className="max-w-56">
                      <Quoi l={l} />
                    </TableCell>
                    <TableCell className="min-w-64 max-w-96 whitespace-normal">
                      <Erreur l={l} />
                    </TableCell>
                    <TableCell className="max-w-64 whitespace-normal">
                      <Fichier l={l} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Arrivee l={l} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </section>
  );
}

function Quand({ at }: { at: number }) {
  const loc = useIntlLocale();
  return (
    <span className="text-sm text-slate-600 tabular-nums">
      {new Date(at).toLocaleString(loc, {
        day: "2-digit",
        month: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })}
    </span>
  );
}

function Quoi({ l }: { l: Ligne }) {
  const tr = useTranslations("admin.validation.VideoSendFailures");
  const loc = useIntlLocale();
  const quoi =
    l.context === "extra"
      ? tr("videoEnPlus")
      : l.context === "clip"
        ? tr("clip")
        : l.mission?.postDate
          ? tr("missionDu", {
              date: new Date(l.mission.postDate).toLocaleDateString(loc, {
                day: "2-digit",
                month: "2-digit",
              }),
            })
          : tr("mission");
  return (
    <p className="truncate text-sm text-slate-700" title={l.mission?.titre ?? undefined}>
      {quoi}
      {l.mission?.titre && <span className="text-slate-500"> · « {l.mission.titre} »</span>}
    </p>
  );
}

/** Ce qui a cassé, puis le texte que le créateur a vu chez lui. */
function Erreur({ l }: { l: Ligne }) {
  const tr = useTranslations("admin.validation.VideoSendFailures");
  const duree = useFormatDuree();
  const loc = useIntlLocale();
  const poids = (o: number) =>
    new Intl.NumberFormat(loc, {
      style: "unit",
      unit: o < 1e9 ? "megabyte" : "gigabyte",
      maximumFractionDigits: o < 1e9 ? 0 : 1,
    }).format(o < 1e9 ? Math.max(1, o / 1e6) : o / 1e9);
  const quoi =
    l.kind === "http" ? tr("kind.http", { status: l.httpStatus ?? 0 }) : tr(`kind.${l.kind}`);
  const detail =
    l.kind === "too_heavy" && l.fileSize !== null
      ? poids(l.fileSize)
      : l.kind === "format"
        ? l.fileType
          ? l.fileType
          : tr("typeVide")
        : l.sentBytes !== null && l.elapsedMs !== null && l.fileSize
          ? tr("coupure", {
              pct: Math.min(100, Math.round((l.sentBytes / l.fileSize) * 100)),
              duree: l.elapsedMs < 60_000 ? tr("secondes", { s: Math.round(l.elapsedMs / 1000) }) : duree(l.elapsedMs),
            })
          : null;
  return (
    <div className="space-y-1">
      <p className="text-sm font-semibold text-rose-700" data-testid="send-failure-kind" data-kind={l.kind}>
        {quoi}
        {detail && <span className="font-normal text-slate-700"> — {detail}</span>}
      </p>
      <p className="text-sm text-slate-600" data-testid="send-failure-message">
        {tr("messageVu", { message: l.message })}
      </p>
    </div>
  );
}

function Fichier({ l }: { l: Ligne }) {
  const tr = useTranslations("admin.validation.VideoSendFailures");
  const appareil = l.appareil
    ? [l.appareil.os, l.appareil.appli && tr("dansAppli", { appli: l.appareil.appli })]
        .filter(Boolean)
        .join(" · ")
    : null;
  return (
    <div className="space-y-1 text-sm text-slate-600">
      {l.fileName && <p className="truncate" title={l.fileName}>{l.fileName}</p>}
      {appareil && <p>{appareil}</p>}
    </div>
  );
}

function Arrivee({ l }: { l: Ligne }) {
  const tr = useTranslations("admin.validation.VideoSendFailures");
  if (l.mission === null) return <span className="text-sm text-slate-400">—</span>;
  return (
    <span
      data-testid="send-failure-arrived"
      data-arrived={l.mission.arriveeDepuis}
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold",
        l.mission.arriveeDepuis
          ? "border-emerald-200 bg-emerald-50 text-emerald-700"
          : "border-amber-300 bg-amber-50 text-amber-800",
      )}
    >
      {l.mission.arriveeDepuis ? tr("arrivee") : tr("pasArrivee")}
    </span>
  );
}
