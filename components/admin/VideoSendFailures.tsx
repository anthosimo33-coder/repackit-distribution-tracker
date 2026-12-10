"use client";

import { useTranslations } from "next-intl";
import type { FunctionReturnType } from "convex/server";
import { CircleCheckIcon, ClockIcon, CloudOffIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { useIsMobile } from "@/components/layout/use-is-mobile";
import { InitialAvatar, useFormatDuree } from "@/components/admin/ReviewDelayCard";
import { Skeleton } from "@/components/ui/skeleton";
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
 *
 * Carte de la refonte : tableau `.tb` sur ordinateur, rangées sous filets sur
 * téléphone ; ce qui a cassé en rouge, le reste en gris.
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
    <section className="card" data-testid="send-failures">
      <div className="ch">
        <h2 className="cti">
          <CloudOffIcon aria-hidden />
          {tr("titre", { jours: envois?.jours ?? 7 })}
        </h2>
      </div>
      {envois === undefined ? (
        <Skeleton className="h-24 w-full rounded-[20px]" />
      ) : envois.lignes.length === 0 ? (
        <p className="jv-validation-ok" data-testid="send-failures-empty">
          <CircleCheckIcon aria-hidden />
          {envois.releveRecent && depuis
            ? tr("aucunDepuis", {
                date: depuis.toLocaleDateString(loc, { day: "numeric", month: "long" }),
              })
            : tr("aucun", { jours: envois.jours })}
        </p>
      ) : isMobile ? (
        <ul className="jv-validation-mlist">
          {envois.lignes.map((l) => (
            <li key={l._id} data-testid="send-failure">
              <div className="l1">
                <span className="who">
                  <InitialAvatar name={l.creatorName} />
                  <span>{l.creatorName}</span>
                </span>
                <span className="dat">
                  <Quand at={l.at} />
                </span>
              </div>
              <Quoi l={l} />
              <Erreur l={l} />
              <Fichier l={l} />
              {/* Pas de mission (vidéo en plus) : rien à suivre, pas de tiret seul. */}
              {l.mission !== null && (
                <div>
                  <Arrivee l={l} />
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <div className="tw">
          <table className="tb">
            <thead>
              <tr>
                <th>{tr("quand")}</th>
                <th>{tr("createur")}</th>
                <th>{tr("quoi")}</th>
                <th>{tr("erreur")}</th>
                <th>{tr("fichier")}</th>
                <th>{tr("depuis")}</th>
              </tr>
            </thead>
            <tbody>
              {envois.lignes.map((l) => (
                <tr key={l._id} data-testid="send-failure" className="vt">
                  <td className="m2">
                    <Quand at={l.at} />
                  </td>
                  <th>
                    <span className="who">
                      <InitialAvatar name={l.creatorName} />
                      {l.creatorName}
                    </span>
                  </th>
                  <td className="wr s">
                    <Quoi l={l} />
                  </td>
                  <td className="wr">
                    <Erreur l={l} />
                  </td>
                  <td className="wr s">
                    <Fichier l={l} />
                  </td>
                  <td>
                    <Arrivee l={l} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Quand({ at }: { at: number }) {
  const loc = useIntlLocale();
  return (
    <span>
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
    <p className="jv-validation-small" title={l.mission?.titre ?? undefined}>
      <span className="text-[var(--jv-tx)]">{quoi}</span>
      {l.mission?.titre && <span> · « {l.mission.titre} »</span>}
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
    <div className="flex flex-col gap-1">
      <p className="jv-validation-kind" data-testid="send-failure-kind" data-kind={l.kind}>
        {quoi}
        {detail && <span> — {detail}</span>}
      </p>
      <p className="jv-validation-small" data-testid="send-failure-message">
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
  if (!l.fileName && !appareil) return null;
  return (
    <div className="jv-validation-small flex flex-col gap-0.5">
      {l.fileName && (
        <p className="text-[var(--jv-tx)]" title={l.fileName}>
          {l.fileName}
        </p>
      )}
      {appareil && <p>{appareil}</p>}
    </div>
  );
}

function Arrivee({ l }: { l: Ligne }) {
  const tr = useTranslations("admin.validation.VideoSendFailures");
  if (l.mission === null) return <span className="m3">—</span>;
  return (
    <span
      data-testid="send-failure-arrived"
      data-arrived={l.mission.arriveeDepuis}
      className={cn("st", l.mission.arriveeDepuis ? "ok" : "w")}
    >
      {l.mission.arriveeDepuis ? <i aria-hidden /> : <ClockIcon className="i" aria-hidden />}
      {l.mission.arriveeDepuis ? tr("arrivee") : tr("pasArrivee")}
    </span>
  );
}
