import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NextRequest } from "next/server";
import { convexAuthNextjsToken } from "@convex-dev/auth/nextjs/server";
import { fetchMutation, fetchQuery } from "convex/nextjs";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  ANALYSIS_SAMPLE_RATE,
  analyseSpeech,
  pickHlsSources,
  planRetouch,
  retouchFilterGraph,
  type RetouchEvent,
  type RetouchMode,
} from "@/convex/videoRetouchPlan";

/**
 * RETOUCHE D'UNE VIDÉO EN VALIDATION — couper les blancs, accélérer ×1,25, ou
 * les deux (cf convex/videoRetouch.ts pour le circuit, convex/videoRetouchPlan.ts
 * pour l'analyse).
 *
 * POURQUOI UNE ROUTE NEXT : ffmpeg est un binaire natif, ni le runtime Convex ni
 * le navigateur ne le font tourner (même raison que sharp dans
 * app/(app)/api/assets/postprocess). Le binaire Linux vient de `ffmpeg-static`,
 * embarqué dans la fonction par `outputFileTracingIncludes` (next.config.ts).
 *
 * SÉCURITÉ : la route ne prend AUCUNE URL du navigateur. Elle reçoit une mission
 * et un passage, puis demande à Convex, AVEC LA SESSION de l'admin, quoi lire
 * (`retouchJob`) et où déposer (`retouchUploadUrl`) : chaque appel repasse par
 * le droit « review.manage » et le périmètre de la personne. Une session de
 * créateur obtient un refus dès la première question.
 *
 * DÉROULÉ, renvoyé en direct à l'écran (une ligne JSON par étape) :
 *   analyse du son → plan des coupes → rendu (le gros du temps) → envoi.
 * La route écrit elle-même le résultat dans Convex : un onglet fermé en route
 * n'empêche pas la carte de passer à « prête ».
 */

export const runtime = "nodejs";
// Plafond Vercel Hobby (Fluid compute). Une vidéo d'une minute se rend en
// 30 à 60 s sur un cœur ; le plafond couvre les vidéos de 3 à 4 minutes.
export const maxDuration = 300;

/** Laisse le temps de marquer l'échec avant que Vercel ne coupe la fonction. */
const RENDER_BUDGET_MS = 270_000;

type RetouchRequest = {
  projectId: Id<"projects">;
  id: Id<"assignments">;
  startedAt: number;
};

/**
 * Le binaire : celui de `ffmpeg-static` (Linux sur Vercel), sinon celui du
 * système (poste de dev, où pnpm n'a pas forcément lancé le téléchargement).
 */
function ffmpegBinary(): string {
  // Turbopack trace le programme passé à `spawn` pour l'embarquer. Une valeur
  // qu'il ne peut pas connaître au build (l'ancien `process.env.FFMPEG_PATH`)
  // devient « n'importe quel fichier du projet » : TOUT le projet partait
  // dans la fonction (2 116 fichiers au lieu de 159, avertissement
  // « unexpected file in NFT list »). D'où des chemins à parties FIXES, et pas
  // de variable d'environnement. Le binaire est inclus explicitement par
  // `outputFileTracingIncludes` (next.config.ts).
  const direct = path.join(process.cwd(), "node_modules", "ffmpeg-static", "ffmpeg");
  if (existsSync(direct)) return direct;
  const pnpm = path.join(
    process.cwd(),
    "node_modules",
    ".pnpm",
    "ffmpeg-static@5.3.0",
    "node_modules",
    "ffmpeg-static",
    "ffmpeg",
  );
  if (existsSync(pnpm)) return pnpm;
  return "ffmpeg";
}

/** Lance ffmpeg ; `onStdout` reçoit la sortie (son brut, ou lignes de progression). */
function runFfmpeg(
  args: string[],
  opts: { onStdout?: (chunk: Buffer) => void; deadline: number },
): Promise<{ ok: boolean; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(ffmpegBinary(), ["-hide_banner", "-nostdin", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), Math.max(1_000, opts.deadline - Date.now()));
    child.stdout.on("data", (c: Buffer) => opts.onStdout?.(c));
    // Seule la fin compte (l'en-tête et l'erreur) : on borne la mémoire.
    child.stderr.on("data", (c: Buffer) => {
      stderr = (stderr + c.toString()).slice(-6_000);
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ ok: false, stderr: stderr || "ffmpeg introuvable" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, stderr });
    });
  });
}

/** « Duration: 00:01:10.50 » dans l'en-tête que ffmpeg écrit sur stderr. */
function durationFromHeader(stderr: string): number | null {
  const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
}

export async function POST(req: NextRequest) {
  let body: RetouchRequest;
  try {
    body = (await req.json()) as RetouchRequest;
  } catch {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }
  if (!body?.projectId || !body?.id || typeof body.startedAt !== "number") {
    return Response.json({ error: "bad_request" }, { status: 400 });
  }
  const token = await convexAuthNextjsToken();
  if (!token) return Response.json({ error: "unauthenticated" }, { status: 401 });

  const ref = { projectId: body.projectId, id: body.id, startedAt: body.startedAt };
  let job: Awaited<ReturnType<typeof fetchQuery<typeof api.videoRetouch.retouchJob>>>;
  try {
    job = await fetchQuery(api.videoRetouch.retouchJob, ref, { token });
  } catch {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }
  if (!job) return Response.json({ error: "stale" }, { status: 409 });
  const { mode, hlsUrl, fileUrl } = job;

  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const send = (e: RetouchEvent) => {
    try {
      controller?.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
    } catch {
      // L'écran est parti : le travail continue, Convex recevra le résultat.
    }
  };
  let lastSent = -1;
  const progress = (value: number) => {
    const v = Math.max(0, Math.min(0.99, value));
    if (v - lastSent < 0.01) return;
    lastSent = v;
    send({ type: "progress", value: Math.round(v * 100) / 100 });
  };

  const work = async (): Promise<RetouchEvent> => {
    const deadline = Date.now() + RENDER_BUDGET_MS;
    const dir = await mkdtemp(path.join(tmpdir(), "retouch-"));
    try {
      // 1. SOURCES — la meilleure qualité de Stream, son à part ; sinon le fichier.
      let video = fileUrl;
      let audio: string | null = null;
      if (hlsUrl) {
        try {
          const master = await fetch(hlsUrl, { cache: "no-store" });
          const picked = master.ok ? pickHlsSources(await master.text(), hlsUrl) : null;
          if (picked) {
            video = picked.video;
            audio = picked.audio;
          }
        } catch {
          // Stream injoignable : le fichier d'origine fait l'affaire.
        }
      }
      if (!video) return { type: "error" };
      progress(0.02);

      // 2. ANALYSE — le son en mono 16 kHz, mesuré par fenêtres de 20 ms.
      const chunks: Buffer[] = [];
      const analysis = await runFfmpeg(
        ["-i", audio ?? video, "-vn", "-ac", "1", "-ar", String(ANALYSIS_SAMPLE_RATE), "-f", "s16le", "pipe:1"],
        { onStdout: (c) => chunks.push(c), deadline },
      );
      const raw = Buffer.concat(chunks);
      const hasAudio = analysis.ok && raw.byteLength > 0;
      const pcm = new Int16Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 2));
      const speech = analyseSpeech(pcm, ANALYSIS_SAMPLE_RATE);
      if (!hasAudio) {
        // Vidéo muette : rien à couper ; l'accélération reste possible.
        speech.durationSec = durationFromHeader(analysis.stderr) ?? 0;
        if (speech.durationSec <= 0) return { type: "error" };
      }
      const plan = planRetouch(speech, mode as RetouchMode);
      if (mode !== "speed" && !plan.cutChangesSomething) return { type: "nothing" };
      progress(0.05);

      // 3. RENDU — coupes, recollage, vitesse ; H.264 + AAC, lisible partout.
      const out = path.join(dir, "retouche.mp4");
      const audioSpec = !hasAudio ? null : audio ? "1:a" : "0:a";
      let pending = "";
      const render = await runFfmpeg(
        [
          "-i", video,
          ...(audio && hasAudio ? ["-i", audio] : []),
          "-filter_complex", retouchFilterGraph(plan, audioSpec),
          "-map", "[vo]",
          ...(audioSpec ? ["-map", "[ao]"] : []),
          "-c:v", "libx264", "-preset", "superfast", "-crf", "22", "-pix_fmt", "yuv420p",
          ...(audioSpec ? ["-c:a", "aac", "-b:a", "128k"] : []),
          "-movflags", "+faststart",
          "-progress", "pipe:1", "-nostats",
          "-y", out,
        ],
        {
          deadline,
          onStdout: (c) => {
            pending += c.toString();
            const lines = pending.split("\n");
            pending = lines.pop() ?? "";
            for (const l of lines) {
              const m = /^out_time_us=(\d+)/.exec(l);
              if (m && plan.outputDurationSec > 0) {
                progress(0.05 + 0.9 * (Number(m[1]) / 1e6 / plan.outputDurationSec));
              }
            }
          },
        },
      );
      if (!render.ok) {
        console.error(`[video-retouch] rendu en échec (${body.id}) : ${render.stderr.slice(-600)}`);
        return { type: "error" };
      }
      progress(0.95);

      // 4. ENVOI dans le storage Convex, puis résultat posé sur la mission.
      const uploadUrl = await fetchMutation(
        api.videoRetouch.retouchUploadUrl,
        { projectId: body.projectId },
        { token },
      );
      const up = await fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": "video/mp4" },
        body: await readFile(out),
      });
      if (!up.ok) return { type: "error" };
      const { storageId } = (await up.json()) as { storageId: Id<"_storage"> };
      await fetchMutation(
        api.videoRetouch.finishVideoRetouch,
        {
          ...ref,
          storageId,
          sourceSec: plan.sourceDurationSec,
          outputSec: plan.outputDurationSec,
          blanksRemoved: plan.blanksRemoved,
        },
        { token },
      );
      return { type: "done" };
    } catch (e) {
      console.error(`[video-retouch] échec (${body.id}) :`, e);
      return { type: "error" };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      void work().then(async (end) => {
        if (end.type !== "done") {
          await fetchMutation(
            api.videoRetouch.failVideoRetouch,
            { ...ref, noBlanks: end.type === "nothing" },
            { token },
          ).catch(() => {});
        }
        send(end);
        try {
          c.close();
        } catch {
          // déjà fermé côté écran
        }
      });
    },
    cancel() {
      controller = null;
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
