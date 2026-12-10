"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  DownloadIcon,
  ImageUpIcon,
  MessagesSquareIcon,
  PlusIcon,
  ScissorsIcon,
  Trash2Icon,
} from "lucide-react";
import { domToPng } from "modern-screenshot";
import { zipSync } from "fflate";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectMutation, useProjectQuery } from "@/components/project/use-project-convex";
import { useConvexError } from "@/lib/use-convex-error";
import { convexErrorCode } from "@/lib/convex-error";
import { ERR } from "@/convex/errorCodes";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  SCREEN,
  THEME_IDS,
  VISIBLE_HEIGHT,
  autoCuts,
  conversationDeData,
  slideEnds,
  defaultBlushConversation,
  defaultConversation,
  imagesDeConversation,
  REGLAGES_BLUSH_DEFAUT,
  newItemId,
  PARAM_EXPORT,
  VERSION_FORME,
  versionDeData,
  type Conversation,
  type ConvItem,
  type ConvMedia,
  type ConvMessage,
  type ConvLocale,
  type Side,
  type ThemeId,
} from "@/lib/insta-conv";
import { visibleHeight as blushVisibleHeight } from "@/lib/blush-conv";
import { InstaScreen, type InstaScreenHandle } from "./InstaScreen";
import type { ConvImages } from "./InstaMedia";
import { BlushScreen } from "./BlushScreen";
import { BlushMessageOptions, BlushReglagesFields } from "./BlushEditeur";
import { cssPolicesEmbarquees } from "./blush-polices";
import { Choice, Field, ImagePick, type Tr } from "./champs";

const PREVIEW_SCALE = 0.75;
const THUMB_SCALE = 0.17;
const AVATAR_PX = 192;
/** Délai d'enregistrement après la dernière frappe. */
const SAVE_DELAY_MS = 600;

/** Photo recadrée au carré et réduite (~20 Ko) : elle voyage dans la conversation. */
async function toAvatarDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_PX;
  canvas.height = AVATAR_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.drawImage(
    bitmap,
    (bitmap.width - side) / 2,
    (bitmap.height - side) / 2,
    side,
    side,
    0,
    0,
    AVATAR_PX,
    AVATAR_PX,
  );
  return canvas.toDataURL("image/jpeg", 0.9);
}

/** Plus grand côté d'une image déposée : de quoi rester nette à l'export ×2 (story 170×306 pt). */
const IMAGE_PX = 1600;

/** Image réduite et réencodée en JPEG (sans ses métadonnées) avant d'aller dans le storage. */
async function toUploadJpeg(file: File): Promise<{ blob: Blob; w: number; h: number }> {
  const bitmap = await createImageBitmap(file);
  const k = Math.min(1, IMAGE_PX / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * k);
  const h = Math.round(bitmap.height * k);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.drawImage(bitmap, 0, 0, w, h);
  const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.9));
  if (!blob) throw new Error("jpeg");
  return { blob, w, h };
}

const baseDe = (titre: string) =>
  titre
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "conversation";
const fichierDe = (titre: string) => `${baseDe(titre)}.png`;

/** Attend que les images de l'écran soient chargées (ou en échec) : rastérisées trop tôt, elles manqueraient. */
async function attendreImages(node: HTMLElement): Promise<void> {
  await Promise.all(
    Array.from(node.querySelectorAll("img"))
      .filter((img) => !img.complete)
      .map((img) => new Promise<void>((ok) => {
        img.addEventListener("load", () => ok(), { once: true });
        img.addEventListener("error", () => ok(), { once: true });
      })),
  );
}

/**
 * Rastérise un écran (414×896 pt) en PNG ×2. Instagram : polices système
 * seulement, rien à embarquer. BLUSH : Nunito et Figtree, embarquées en data URL
 * (l'image SVG que rastérise modern-screenshot ne charge aucun fichier).
 */
const versPng = async (node: HTMLElement) => {
  await attendreImages(node);
  const blush = node.dataset.ecran === "blush";
  if (blush) await document.fonts.ready;
  return domToPng(node, {
    width: SCREEN.width,
    height: SCREEN.height,
    scale: SCREEN.exportScale,
    font: blush ? { cssText: await cssPolicesEmbarquees() } : false,
  });
};


const octetsDe = (dataUrl: string) => Uint8Array.from(atob(dataUrl.split(",")[1] ?? ""), (c) => c.charCodeAt(0));

/**
 * L'ÉCRAN — une bibliothèque de brouillons enregistrés dans Jarvia (bloc
 * `conversations.use`), écrits ici ou par Claude (outils MCP, convex/mcpConversations).
 * `?c=<id>` ouvre un brouillon : c'est le lien que rend Claude.
 *
 * Synchronisation : chaque frappe s'enregistre après un court délai ; une version
 * qui change côté serveur SANS venir de nous (Claude l'a réécrite) est adoptée
 * telle quelle.
 */
export function ConvStudio() {
  const tr = useTranslations("admin.ops.ConvStudio");
  const errorText = useConvexError();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const liste = useProjectQuery(api.instaConversations.listInstaConversations, {});
  const idUrl = params.get("c");
  const exportAuto = params.get(PARAM_EXPORT) === "1";
  const selectedId: Id<"instaConversations"> | null =
    liste?.find((c) => c._id === idUrl)?._id ?? liste?.[0]?._id ?? null;
  const doc = useProjectQuery(api.instaConversations.getInstaConversation, selectedId ? { id: selectedId } : "skip");
  const create = useProjectMutation(api.instaConversations.createInstaConversation);
  const save = useProjectMutation(api.instaConversations.saveInstaConversation);
  const remove = useProjectMutation(api.instaConversations.deleteInstaConversation);
  const uploadUrl = useProjectMutation(api.instaConvImages.generateInstaConvUploadUrl);
  const registerImage = useProjectMutation(api.instaConvImages.registerInstaConvImage);

  const [conv, setConv] = useState<Conversation | null>(null);
  const [titre, setTitre] = useState("");
  // Ce que le serveur porte de NOTRE fait (dernier enregistrement ou dernière adoption).
  const [base, setBase] = useState<{ id: string; data: string; titre: string } | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Le serveur a refusé un enregistrement : cet écran date d'avant une mise à jour.
  const [refusPerime, setRefusPerime] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const measureRef = useRef<InstaScreenHandle>(null);
  // Écrans d'EXPORT : pleine taille, hors champ, un par slide. On ne rastérise ni
  // l'aperçu (réduit à 75 %) ni les vignettes (des boutons réduits à 17 %) : le
  // téléchargement ne doit dépendre d'aucun conteneur.
  const exportRefs = useRef<(InstaScreenHandle | null)[]>([]);
  const [slide, setSlide] = useState(0);
  const [serieProgress, setSerieProgress] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // Images : celles que la conversation cite (résolues par le serveur), plus celles
  // qu'on vient de déposer (visibles avant que la requête ne se rafraîchisse).
  const [deposees, setDeposees] = useState<ConvImages>({});
  const idsImages = conv ? imagesDeConversation(conv) : [];
  const resolues = useProjectQuery(api.instaConvImages.getInstaConvImages, idsImages.length ? { ids: idsImages } : "skip");
  const images: ConvImages = { ...deposees, ...(resolues ?? {}) };

  // Adoption PENDANT le rendu (et non dans un effet) : la version serveur ne
  // remplace la locale que si elle ne vient pas de notre propre enregistrement.
  const docKey = doc ? `${doc._id}:${doc.updatedAt}` : null;
  if (doc && docKey !== seen) {
    setSeen(docKey);
    if (!base || base.id !== doc._id || base.data !== doc.data || base.titre !== doc.titre) {
      setConv(conversationDeData(doc.data));
      setTitre(doc.titre);
      setBase({ id: doc._id, data: doc.data, titre: doc.titre });
      setConfirmDelete(false);
      setError(null);
    }
  }

  const data = conv ? JSON.stringify(conv) : null;
  // Périmé : le serveur l'a dit, ou le brouillon porte une forme plus récente que
  // ce code. L'écran n'enregistre plus rien (il effacerait des champs qu'il ignore)
  // et demande de recharger la page.
  const perime = refusPerime || (base !== null && versionDeData(base.data) > VERSION_FORME);
  useEffect(() => {
    if (perime || !base || data === null || data === base.data) return;
    const id = base.id as Id<"instaConversations">;
    const t = window.setTimeout(() => {
      setSaving(true);
      save({ id, data })
        .then(() => {
          setBase((b) => (b && b.id === id ? { ...b, data } : b));
          setError(null);
        })
        .catch((e) => {
          if (convexErrorCode(e) === ERR.INSTA_CONV_STALE_SCREEN) setRefusPerime(true);
          else setError(errorText(e, tr("echecEnregistrement")));
        })
        .finally(() => setSaving(false));
    }, SAVE_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [perime, data, base, save, errorText, tr]);

  const ouvrir = (id: string | null) => router.replace(id ? `${pathname}?c=${id}` : pathname);

  async function nouvelle(blush = false) {
    const pris = new Set((liste ?? []).map((c) => c.titre));
    const titreDe = (n: number) => (blush ? tr("titreParDefautBlush", { n }) : tr("titreParDefaut", { n }));
    let n = (liste?.length ?? 0) + 1;
    while (pris.has(titreDe(n))) n++;
    try {
      const id = await create({ titre: titreDe(n), data: JSON.stringify(blush ? defaultBlushConversation() : defaultConversation()) });
      ouvrir(id);
    } catch (e) {
      setError(errorText(e, tr("echecEnregistrement")));
    }
  }

  async function renommer() {
    if (!base || titre.trim() === base.titre) return;
    try {
      await save({ id: base.id as Id<"instaConversations">, titre });
      setBase({ ...base, titre: titre.trim() });
      setError(null);
    } catch (e) {
      setError(errorText(e, tr("echecEnregistrement")));
    }
  }

  async function supprimer() {
    if (!base) return;
    try {
      await remove({ id: base.id as Id<"instaConversations"> });
      setConv(null);
      setBase(null);
      ouvrir(null);
    } catch (e) {
      setError(errorText(e, tr("echecEnregistrement")));
    }
  }

  if (liste === undefined) return <Skeleton className="h-[672px] w-full rounded-[28px]" />;

  if (liste.length === 0) {
    return (
      <section className="card">
        <div className="jv-contenu-empty">
          <span className="ic">
            <MessagesSquareIcon className="size-6" aria-hidden />
          </span>
          <b>{tr("aucuneConversation")}</b>
          <p className="max-w-xl text-[14.5px] leading-relaxed">{tr("avecClaude")}</p>
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <button type="button" className="wp pp jv-contenu-b jv-contenu-h" onClick={() => nouvelle()}>
              <PlusIcon className="size-[18px]" aria-hidden />
              {tr("nouvelle")}
            </button>
            <button type="button" className="dd jv-contenu-b" onClick={() => nouvelle(true)}>
              <PlusIcon className="size-[18px]" aria-hidden />
              {tr("nouvelleBlush")}
            </button>
          </div>
          {error && <p className="neg text-sm">{error}</p>}
        </div>
      </section>
    );
  }

  if (!conv || !base) return <Skeleton className="h-[672px] w-full rounded-[28px]" />;

  const patch = (p: Partial<Conversation>) => setConv({ ...conv, ...p });
  const patchItem = (id: string, p: Partial<ConvItem>) =>
    patch({ items: conv.items.map((it) => (it.id === id ? ({ ...it, ...p } as ConvItem) : it)) });
  const move = (index: number, delta: number) => {
    const items = [...conv.items];
    const [it] = items.splice(index, 1);
    items.splice(index + delta, 0, it);
    patch({ items });
  };
  const blush = conv.interface === "blush";
  const Ecran = blush ? BlushScreen : InstaScreen;
  const addMessage = (side: Side, extra: Partial<ConvMessage> = {}) =>
    patch({ items: [...conv.items, { id: newItemId(), kind: "message", side, text: "", ...extra }] });
  const setInterface = (v: "instagram" | "blush") =>
    patch(v === "blush" ? { interface: "blush", blush: conv.blush ?? { ...REGLAGES_BLUSH_DEFAUT, idees: [] } } : { interface: undefined });

  // Série : chaque slide montre le fil jusqu'à sa coupure, la plus récente en bas.
  const ends = slideEnds(conv.items);
  const serie = ends.length > 1;
  const sel = Math.min(slide, ends.length - 1);
  const slideConv = (k: number): Conversation => ({ ...conv, items: conv.items.slice(0, ends[k] + 1), scroll: 0 });
  const apercu = serie ? slideConv(sel) : conv;

  const sansCoupure = (it: ConvItem): ConvItem => {
    const copie = { ...it };
    delete copie.cut;
    return copie;
  };
  const setCoupures = (cuts: ReadonlySet<number>) =>
    patch({ items: conv.items.map((it, i) => (cuts.has(i) ? { ...it, cut: true } : sansCoupure(it))) });

  /** Mesure le fil COMPLET (écran caché, échelle 1) et coupe dès qu'un écran est plein. */
  const decouper = () => {
    const root = measureRef.current?.node;
    if (!root) return;
    const haut = root.getBoundingClientRect().top;
    const spans: { top: number; bottom: number }[] = conv.items.map(() => ({ top: Infinity, bottom: -Infinity }));
    root.querySelectorAll<HTMLElement>("[data-item]").forEach((el) => {
      const i = Number(el.dataset.item);
      const r = el.getBoundingClientRect();
      const s = spans[i];
      if (!s) return;
      s.top = Math.min(s.top, r.top - haut);
      s.bottom = Math.max(s.bottom, r.bottom - haut + parseFloat(getComputedStyle(el).marginBottom || "0"));
    });
    setCoupures(new Set(autoCuts(spans, blush ? blushVisibleHeight(!!conv.blush?.idees.some((q) => q.trim())) : VISIBLE_HEIGHT)));
    setSlide(0);
  };

  async function telecharger(href: string, nom: string) {
    const a = document.createElement("a");
    a.href = href;
    a.download = nom;
    a.click();
  }

  async function onExport() {
    const node = exportRefs.current[serie ? sel : 0]?.node;
    if (!node) return;
    setExporting(true);
    setExportError(false);
    try {
      const nom = serie ? `${baseDe(titre)}-${String(sel + 1).padStart(2, "0")}.png` : fichierDe(titre);
      await telecharger(await versPng(node), nom);
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  }

  async function onExportSerie() {
    setExporting(true);
    setExportError(false);
    try {
      const fichiers: Record<string, Uint8Array> = {};
      for (let k = 0; k < ends.length; k++) {
        setSerieProgress(tr("exportSerieEnCours", { n: k + 1, total: ends.length }));
        const node = exportRefs.current[k]?.node;
        if (!node) throw new Error("slide"); // i18n-exempt: erreur interne, jamais affichée (message générique à l'écran)
        fichiers[`${baseDe(titre)}-${String(k + 1).padStart(2, "0")}.png`] = octetsDe(await versPng(node));
      }
      // Niveau 0 : un PNG est déjà compressé.
      const zip = zipSync(fichiers, { level: 0 });
      const url = URL.createObjectURL(new Blob([zip], { type: "application/zip" }));
      await telecharger(url, `${baseDe(titre)}.zip`);
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setExportError(true);
    } finally {
      setSerieProgress(null);
      setExporting(false);
    }
  }

  /** Lien `&exporter=1` : la série en ZIP, sinon la capture ; puis le paramètre part (un rechargement ne retélécharge pas). */
  async function exporterAuto() {
    await (serie ? onExportSerie() : onExport());
    router.replace(`${pathname}?c=${base!.id}`);
  }

  async function deposerImage(file: File): Promise<string | null> {
    try {
      const { blob, w, h } = await toUploadJpeg(file);
      const res = await fetch(await uploadUrl({}), { method: "POST", headers: { "Content-Type": blob.type }, body: blob });
      if (!res.ok) throw new Error(`upload ${res.status}`); // i18n-exempt: erreur interne, message générique à l'écran
      const { storageId } = (await res.json()) as { storageId: Id<"_storage"> };
      const img = await registerImage({ storageId, w, h });
      if (img.url) setDeposees((d) => ({ ...d, [img.id]: { url: img.url!, w: img.w, h: img.h } }));
      setError(null);
      return img.id;
    } catch (e) {
      setError(errorText(e, tr("echecImage")));
      return null;
    }
  }

  async function onAvatar(file: File | undefined) {
    if (!file) return;
    try {
      const avatar = await toAvatarDataUrl(file);
      setConv((c) => (c ? { ...c, contact: { ...c.contact, avatar } } : c));
    } catch {
      // image illisible : on garde la précédente
    }
  }

  // Champ posé dans un sous-bloc gris (un message du fil) : fond de carte pour
  // qu'il s'en détache dans les deux thèmes (le fond des champs de l'admin est
  // posé hors couche, d'où le `!`).
  const champSub = "bg-[var(--jv-card-solid)]!";

  return (
    <div className="flex flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
      <div className="flex min-w-0 flex-col gap-4">
        {perime && (
          <div role="alert" className="ban">
            <span className="bic" aria-hidden>
              !
            </span>
            <p>{tr("ecranPerime")}</p>
            <button type="button" className="bcta jv-contenu-b" onClick={() => window.location.reload()}>
              {tr("recharger")}
            </button>
          </div>
        )}

        {/* La bibliothèque : chaque brouillon enregistré, le titre de celui qui est ouvert. */}
        <section className="card">
          <div className="ch">
            <h2 className="cti">{tr("bibliotheque")}</h2>
            <span className="gp m-0">{liste.length}</span>
            <div className="ca flex-wrap">
              <button type="button" className="sp jv-contenu-b" onClick={() => nouvelle()}>
                <PlusIcon aria-hidden />
                {tr("nouvelle")}
              </button>
              <button type="button" className="sp jv-contenu-b" onClick={() => nouvelle(true)}>
                <PlusIcon aria-hidden />
                {tr("nouvelleBlush")}
              </button>
            </div>
          </div>
          <div className="jv-contenu-lib" role="list" aria-label={tr("bibliotheque")}>
            {liste.map((c) => (
              <button
                key={c._id}
                type="button"
                role="listitem"
                aria-current={c._id === base.id ? "true" : undefined}
                onClick={() => ouvrir(c._id)}
                className={cn("fc", c._id === base.id && "on")}
              >
                <span>{c.titre}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-3 border-t border-[var(--jv-line)] pt-5 sm:flex-row sm:items-end">
            <div className="min-w-0 flex-1">
              <Field label={tr("titreConversation")} htmlFor="conv-titre">
                <Input
                  id="conv-titre"
                  value={titre}
                  maxLength={80}
                  onChange={(e) => setTitre(e.target.value)}
                  onBlur={renommer}
                  onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
                  className="h-11 rounded-full px-4"
                />
              </Field>
            </div>
            {confirmDelete ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" className="ol jv-contenu-b neg h-11" onClick={supprimer}>
                  {tr("confirmerSuppression")}
                </button>
                <button type="button" className="ol jv-contenu-b h-11" onClick={() => setConfirmDelete(false)}>
                  {tr("annuler")}
                </button>
              </div>
            ) : (
              <button type="button" className="ol jv-contenu-b neg h-11" onClick={() => setConfirmDelete(true)}>
                <Trash2Icon className="size-4" aria-hidden />
                {tr("supprimerConversation")}
              </button>
            )}
          </div>
          {!perime && (
            <p className="flex items-center gap-2 text-[13.5px] text-[var(--jv-tx2)]" aria-live="polite">
              {error ? (
                <span className="neg">{error}</span>
              ) : (
                <>
                  <i
                    className={cn("block size-[7px] rounded-full", saving ? "bg-[var(--jv-warn)]" : "bg-[var(--jv-pos)]")}
                    aria-hidden
                  />
                  {saving ? tr("enregistrement") : tr("enregistre")}
                </>
              )}
            </p>
          )}
          <p className="jv-contenu-hint -mt-2">{tr("avecClaude")}</p>
        </section>

        {/* L'écran : interface, thème, barre d'état, défilement. */}
        <section className="card">
          <div className="ch">
            <h2 className="cti">{tr("ecran")}</h2>
          </div>
          <div className="flex flex-wrap gap-x-8 gap-y-5">
            <Field label={tr("interface")}>
              <Choice
                value={blush ? "blush" : "instagram"}
                options={(["instagram", "blush"] as const).map((v) => [v, tr(`interfaces.${v}`)] as const)}
                onChange={setInterface}
              />
            </Field>
            {!blush && (
              <>
                <Field label={tr("theme")}>
                  <Choice
                    value={conv.themeId}
                    options={THEME_IDS.map((id) => [id, tr(`themes.${id}`)] as const)}
                    onChange={(themeId: ThemeId) => patch({ themeId })}
                  />
                </Field>
                <Field label={tr("langue")}>
                  <Choice
                    value={conv.locale}
                    options={(["fr", "en"] as const).map((l) => [l, tr(`langues.${l}`)] as const)}
                    onChange={(locale: ConvLocale) => patch({ locale })}
                  />
                </Field>
              </>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={tr("heure")} htmlFor="conv-time">
              <Input
                id="conv-time"
                value={conv.status.time}
                onChange={(e) => patch({ status: { ...conv.status, time: e.target.value } })}
                className="h-11 rounded-full px-4"
              />
            </Field>
            <Field label={tr("batterie")} htmlFor="conv-battery">
              <Input
                id="conv-battery"
                type="number"
                min={0}
                max={100}
                value={conv.status.battery}
                onChange={(e) =>
                  patch({
                    status: {
                      ...conv.status,
                      battery: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                    },
                  })
                }
                className="h-11 rounded-full px-4"
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-end gap-x-8 gap-y-4">
            <div className="flex flex-col gap-3 pb-1">
              <label className="jv-contenu-sw">
                <Switch
                  checked={conv.status.lowPower}
                  onCheckedChange={(lowPower) => patch({ status: { ...conv.status, lowPower } })}
                />
                {tr("economie")}
              </label>
              {!blush && (
                <label className="jv-contenu-sw" title={tr("debutDuFilAide")}>
                  <Switch
                    checked={!!conv.threadStart}
                    onCheckedChange={(on) => patch({ threadStart: on || undefined })}
                  />
                  {tr("debutDuFil")}
                </label>
              )}
            </div>
            <Field label={tr("reseau")}>
              <Choice
                value={String(conv.status.signal)}
                options={["0", "1", "2", "3", "4"].map((n) => [n, n] as const)}
                onChange={(n: string) => patch({ status: { ...conv.status, signal: Number(n) } })}
              />
            </Field>
          </div>
          <Field label={tr("defilement")} htmlFor="conv-scroll" hint={tr("defilementAide")}>
            <input
              id="conv-scroll"
              type="range"
              min={-200}
              max={1200}
              step={1}
              value={conv.scroll}
              onChange={(e) => patch({ scroll: Number(e.target.value) })}
              className="jv-contenu-range"
            />
          </Field>
        </section>

        {/* Le contact (Instagram) ou l'en-tête et la saisie (BLUSH). */}
        <section className="card">
          <div className="ch">
            <h2 className="cti">{blush ? tr("blush.entete") : tr("contact")}</h2>
          </div>
          {blush ? (
            <BlushReglagesFields conversation={conv} tr={tr} onChange={patch} />
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label={tr("nom")} htmlFor="conv-name">
                  <Input
                    id="conv-name"
                    value={conv.contact.name}
                    onChange={(e) => patch({ contact: { ...conv.contact, name: e.target.value } })}
                    className="h-11 rounded-full px-4"
                  />
                </Field>
                <Field label={tr("pseudo")} htmlFor="conv-username">
                  <Input
                    id="conv-username"
                    value={conv.contact.username}
                    onChange={(e) => patch({ contact: { ...conv.contact, username: e.target.value } })}
                    className="h-11 rounded-full px-4"
                  />
                </Field>
              </div>
              <Field label={tr("photo")}>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      void onAvatar(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                  <button type="button" className="sp jv-contenu-b" onClick={() => fileRef.current?.click()}>
                    <ImageUpIcon aria-hidden />
                    {tr("choisirPhoto")}
                  </button>
                  {conv.contact.avatar && (
                    <button
                      type="button"
                      className="sp jv-contenu-b neg"
                      onClick={() => patch({ contact: { ...conv.contact, avatar: null } })}
                    >
                      {tr("retirerPhoto")}
                    </button>
                  )}
                </div>
              </Field>
            </>
          )}
        </section>

        {/* Le fil : un sous-bloc par message (violet pour ceux qu'on envoie), les coupures de slide entre eux. */}
        <section className="card">
          <div className="ch">
            <h2 className="cti">{tr("messages")}</h2>
            <span className="gp m-0">{tr("slides", { count: ends.length })}</span>
            <div className="ca flex-wrap">
              {serie && (
                <button type="button" className="sp jv-contenu-b" onClick={() => setCoupures(new Set())}>
                  {tr("retirerCoupures")}
                </button>
              )}
              <button type="button" className="sp jv-contenu-b" onClick={decouper} disabled={conv.items.length < 2}>
                <ScissorsIcon aria-hidden />
                {tr("decoupageAuto")}
              </button>
            </div>
          </div>
          {conv.items.length === 0 && <p className="jv-contenu-dash">{tr("aucunMessage")}</p>}
          {conv.items.map((it, i) => (
            <div key={it.id} className="flex flex-col gap-3">
              <div
                data-testid="conv-item"
                className={cn("jv-contenu-sub", it.kind === "message" && it.side === "out" && "out")}
              >
                <div className="flex flex-wrap items-center gap-2">
                  {it.kind === "message" ? (
                    <Choice
                      value={it.side}
                      options={[
                        ["in", blush ? tr("blush.cotes.blush") : tr("recu")],
                        ["out", blush ? tr("blush.cotes.elle") : tr("envoye")],
                      ]}
                      onChange={(side: Side) => patchItem(it.id, { side })}
                    />
                  ) : (
                    <span className="pl-1 text-[12px] font-medium tracking-[.07em] text-[var(--jv-tx3)] uppercase">
                      {tr("separateur")}
                    </span>
                  )}
                  <div className="ml-auto flex items-center gap-0.5">
                    <button
                      type="button"
                      className="jv-contenu-ib"
                      aria-label={tr("monter")}
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUpIcon aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="jv-contenu-ib"
                      aria-label={tr("descendre")}
                      disabled={i === conv.items.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDownIcon aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="jv-contenu-ib"
                      aria-label={tr("finDeSlide")}
                      aria-pressed={!!it.cut}
                      disabled={i === conv.items.length - 1}
                      onClick={() => patchItem(it.id, it.cut ? { cut: undefined } : { cut: true })}
                    >
                      <ScissorsIcon aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="jv-contenu-ib neg"
                      aria-label={tr("supprimer")}
                      onClick={() => patch({ items: conv.items.filter((x) => x.id !== it.id) })}
                    >
                      <Trash2Icon aria-hidden />
                    </button>
                  </div>
                </div>
                {it.kind === "message" && blush ? (
                  <BlushMessageOptions item={it} tr={tr} onUpload={deposerImage} onChange={(p) => patchItem(it.id, p)} />
                ) : it.kind === "message" ? (
                  <>
                    {/* Un média (vocal, photo, reel…) n'a pas de texte. */}
                    {!it.media && (
                      <Textarea
                        aria-label={tr("texte")}
                        rows={2}
                        value={it.text}
                        onChange={(e) => patchItem(it.id, { text: e.target.value })}
                        className={cn("rounded-[14px]", champSub)}
                      />
                    )}
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                      <label className="jv-contenu-sw">
                        <Switch
                          checked={!!it.edited}
                          onCheckedChange={(edited) => patchItem(it.id, { edited })}
                        />
                        {tr("modifie")}
                      </label>
                      <label className="jv-contenu-inl">
                        {tr("reaction")}
                        <Input
                          className={cn("h-9 w-20 rounded-full px-3", champSub)}
                          maxLength={8}
                          placeholder={tr("reactionExemple")}
                          value={it.reaction ?? ""}
                          onChange={(e) => patchItem(it.id, { reaction: e.target.value || undefined })}
                        />
                      </label>
                    </div>
                    <MessageOptions
                      item={it}
                      tr={tr}
                      onUpload={deposerImage}
                      onChange={(p) => patchItem(it.id, p)}
                      onLongPress={(on) =>
                        patch({
                          items: conv.items.map((x) =>
                            x.kind !== "message" ? x : x.id === it.id ? { ...x, longPress: on || undefined } : { ...x, longPress: undefined },
                          ),
                        })
                      }
                    />
                  </>
                ) : (
                  <Input
                    aria-label={tr("texteSeparateur")}
                    value={it.text}
                    onChange={(e) => patchItem(it.id, { text: e.target.value })}
                    className={cn("h-10 rounded-full px-4", champSub)}
                  />
                )}
              </div>
              {/* Le texte incrusté de la slide que termine cet élément (coupure, ou le dernier) : replié, les captures sortent nues par défaut. */}
              {(it.cut || i === conv.items.length - 1) && (
                <Incruste
                  n={ends.indexOf(i) + 1}
                  value={it.overlay ?? ""}
                  tr={tr}
                  onChange={(overlay) => patchItem(it.id, { overlay: overlay || undefined })}
                />
              )}
              {it.cut && i < conv.items.length - 1 && (
                <div className="jv-contenu-cut py-1">{tr("slideN", { n: ends.indexOf(i) + 2 })}</div>
              )}
            </div>
          ))}
          <div className="flex flex-wrap gap-2 border-t border-[var(--jv-line)] pt-5">
            <button type="button" className="sp jv-contenu-b" onClick={() => addMessage("in")}>
              {blush ? tr("blush.ajouterBlush") : tr("ajouterRecu")}
            </button>
            <button type="button" className="sp jv-contenu-b" onClick={() => addMessage("out")}>
              {blush ? tr("blush.ajouterElle") : tr("ajouterEnvoye")}
            </button>
            {blush && (
              <button type="button" className="sp jv-contenu-b" onClick={() => addMessage("in", { typing: true })}>
                {tr("blush.ajouterEcrit")}
              </button>
            )}
            <button
              type="button"
              className="sp jv-contenu-b"
              onClick={() =>
                patch({ items: [...conv.items, { id: newItemId(), kind: "date", text: blush ? tr("blush.dateParDefaut") : tr("dateParDefaut") }] })
              }
            >
              {tr("ajouterSeparateur")}
            </button>
          </div>
        </section>
      </div>

      {/* L'aperçu : le téléphone à 75 %, la série en vignettes, l'export. Le
          cadre est restylé ; ce qu'il contient (l'écran dessiné) ne l'est pas. */}
      <aside className="card jv-contenu-preview items-center lg:sticky lg:top-4">
        <div
          className="jv-contenu-phone"
          style={{ width: SCREEN.width * PREVIEW_SCALE, height: SCREEN.height * PREVIEW_SCALE }}
          aria-label={tr("apercu")}
          role="img"
        >
          <div style={{ transform: `scale(${PREVIEW_SCALE})`, transformOrigin: "top left" }}>
            <Ecran conversation={apercu} images={images} />
          </div>
        </div>
        {serie && (
          <div className="flex w-full max-w-[310px] flex-col gap-2">
            <p className="jv-contenu-hint">{tr("serieAide")}</p>
            <div className="jv-contenu-thumbs" role="list" aria-label={tr("slides", { count: ends.length })}>
              {ends.map((_, k) => (
                <button
                  key={k}
                  type="button"
                  role="listitem"
                  aria-label={tr("slideN", { n: k + 1 })}
                  aria-current={k === sel ? "true" : undefined}
                  onClick={() => setSlide(k)}
                  className="jv-contenu-thumb"
                  style={{ width: SCREEN.width * THUMB_SCALE, height: SCREEN.height * THUMB_SCALE }}
                >
                  <div style={{ transform: `scale(${THUMB_SCALE})`, transformOrigin: "top left" }} aria-hidden>
                    <Ecran conversation={slideConv(k)} images={images} />
                  </div>
                  <span className="jv-contenu-num">{k + 1}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="flex w-full max-w-[310px] flex-col gap-2">
          <button type="button" className="wp pp jv-contenu-b w-full" onClick={onExport} disabled={exporting}>
            <DownloadIcon className="size-[18px]" aria-hidden />
            {exporting && !serieProgress ? tr("exportEnCours") : serie ? tr("exporterSlide", { n: sel + 1 }) : tr("exporter")}
          </button>
          {serie && (
            <button type="button" className="ol jv-contenu-b h-11 w-full justify-center" onClick={onExportSerie} disabled={exporting}>
              <DownloadIcon className="size-4" aria-hidden />
              {serieProgress ?? tr("exporterSerie", { count: ends.length })}
            </button>
          )}
          {exportError && <p className="neg text-sm">{tr("exportEchec")}</p>}
        </div>
      </aside>
      {exportAuto && <AutoExport pret={idsImages.length === 0 || resolues !== undefined} lancer={exporterAuto} />}
      {/* Fil complet, hors écran, à l'échelle 1 : sert à mesurer pour la découpe automatique. */}
      <div aria-hidden style={{ position: "fixed", left: -10_000, top: 0, visibility: "hidden", pointerEvents: "none" }}>
        <Ecran ref={measureRef} conversation={{ ...conv, scroll: 0 }} images={images} />
      </div>
      {/* Ce que téléchargent « Exporter » et le lien de Claude : pleine taille, visibles mais hors champ. */}
      <div aria-hidden style={{ position: "fixed", left: -20_000, top: 0, pointerEvents: "none" }}>
        {(serie ? ends.map((_, k) => slideConv(k)) : [conv]).map((c, k) => (
          <Ecran
            key={k}
            ref={(h) => {
              exportRefs.current[k] = h;
            }}
            conversation={c}
            images={images}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Le texte incrusté d'une slide (style TikTok), sous l'élément qui la termine.
 * REPLIÉ par défaut : les captures sortent nues, le texte de la trend se pose
 * sur TikTok. Le champ ne s'ouvre qu'à la demande, ou quand la slide en a déjà un.
 */
function Incruste({ n, value, tr, onChange }: { n: number; value: string; tr: Tr; onChange: (v: string) => void }) {
  const [ouvert, setOuvert] = useState(false);
  if (!value && !ouvert) {
    return (
      <button
        type="button"
        onClick={() => setOuvert(true)}
        className="w-fit pl-1 text-[13px] font-medium text-[var(--jv-tx3)] transition-colors hover:text-[var(--jv-tx)]"
      >
        {tr("ajouterIncrustation", { n })}
      </button>
    );
  }
  return (
    <label className="flex items-center gap-3 rounded-[18px] border border-dashed border-[var(--jv-ol-bd)] py-1.5 pr-1.5 pl-4 text-[13px] text-[var(--jv-tx2)]">
      <span className="shrink-0 font-medium">{tr("incrustation", { n })}</span>
      <Input
        className="h-9 flex-1 rounded-full px-3 text-sm"
        maxLength={160}
        autoFocus={!value}
        placeholder={tr("incrustationExemple")}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/**
 * Export lancé par le lien de Claude, UNE fois, quand les images citées sont
 * résolues ; un court délai laisse la mise en page (largeurs serrées, dégradé)
 * se poser avant la rastérisation.
 */
function AutoExport({ pret, lancer }: { pret: boolean; lancer: () => Promise<void> }) {
  // `lancer` change à chaque rendu (enregistrement, requêtes) : on garde la
  // dernière dans une ref plutôt que de la mettre en dépendance — un nettoyage à
  // chaque rendu annulerait le minuteur, et l'export ne partirait jamais.
  const lancerRef = useRef(lancer);
  useEffect(() => {
    lancerRef.current = lancer;
  });
  const fait = useRef(false);
  useEffect(() => {
    if (!pret || fait.current) return;
    fait.current = true;
    window.setTimeout(() => void lancerRef.current(), 400);
  }, [pret]);
  return null;
}

type Nature = ConvMedia["type"] | "text";

/** La nature choisie → le média, en gardant l'image et le compte déjà posés. */
function mediaPour(v: Nature, prev: ConvMedia | undefined): ConvMedia | undefined {
  const image = prev && "image" in prev && prev.image ? { image: prev.image } : {};
  const compte = prev && "account" in prev ? { account: prev.account, ...(prev.avatar ? { avatar: prev.avatar } : {}), ...(prev.verified ? { verified: true } : {}) } : { account: "" };
  if (v === "text") return undefined;
  if (v === "voice") return { type: "voice", seconds: 3 };
  if (v === "photoOnce" || v === "videoOnce") return { type: v };
  if (v === "photo" || v === "video") return { type: v, ...image };
  if (v === "storyShare") return { type: v, ...image, ...compte };
  return { type: v, ...image, ...compte };
}

/**
 * Options d'un message, repliées par défaut : nature (texte, vocal, éphémère,
 * photo/vidéo, reel, publication, story partagée) et son image, réponse citée,
 * réponse à une story (et sa miniature), appui long, heure.
 */
function MessageOptions({
  item,
  tr,
  onUpload,
  onChange,
  onLongPress,
}: {
  item: ConvMessage;
  tr: Tr;
  onUpload: (file: File) => Promise<string | null>;
  onChange: (p: Partial<ConvMessage>) => void;
  onLongPress: (on: boolean) => void;
}) {
  const md = item.media;
  const nature: Nature = md?.type ?? "text";
  const card = md && (md.type === "reel" || md.type === "post" || md.type === "storyShare") ? md : null;
  const withImage = md && "image" in md ? md : md?.type === "photo" || md?.type === "video" ? md : null;
  const reply = item.reply;
  const actives = [item.media, item.reply, item.story, item.longPress, item.time].filter(Boolean).length;
  return (
    <details
      className="group rounded-[16px] bg-[var(--jv-card-solid)] px-3.5 py-2.5 shadow-[inset_0_0_0_1px_var(--jv-sub-bd)]"
      open={actives > 0 ? true : undefined}
    >
      <summary className="cursor-pointer text-[13.5px] font-medium text-[var(--jv-tx2)] select-none hover:text-[var(--jv-tx)]">
        {tr("options")}
        {actives > 0 && <span className="ml-1.5 text-[var(--jv-tx3)]">({actives})</span>}
      </summary>
      <div className="mt-3 flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Choice<Nature>
            value={nature}
            options={[
              ["text", tr("natures.texte")],
              ["voice", tr("natures.vocal")],
              ["photoOnce", tr("natures.photo")],
              ["videoOnce", tr("natures.video")],
              ["photo", tr("natures.photoEnvoyee")],
              ["video", tr("natures.videoEnvoyee")],
              ["reel", tr("natures.reel")],
              ["post", tr("natures.post")],
              ["storyShare", tr("natures.storyPartagee")],
            ]}
            onChange={(v) => onChange({ media: mediaPour(v, md) })}
          />
          {withImage && (
            <ImagePick
              label={tr("image")}
              value={withImage.image}
              tr={tr}
              onUpload={onUpload}
              onChange={(image) => onChange({ media: { ...withImage, image } })}
            />
          )}
          {item.media?.type === "voice" && (
            <label className="jv-contenu-inl">
              {tr("duree")}
              <Input
                className="h-9 w-20 rounded-full px-3"
                type="number"
                min={1}
                max={600}
                value={item.media.seconds}
                onChange={(e) => onChange({ media: { type: "voice", seconds: Math.max(1, Math.min(600, Number(e.target.value) || 1)) } })}
              />
            </label>
          )}
        </div>
        {card && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="jv-contenu-inl">
              {tr("compte")}
              <Input
                className="h-9 w-40 rounded-full px-3"
                placeholder={tr("compteExemple")}
                value={card.account}
                onChange={(e) => onChange({ media: { ...card, account: e.target.value.replace(/^@+/, "") } })}
              />
            </label>
            <label className="jv-contenu-sw">
              <Switch checked={!!card.verified} onCheckedChange={(on) => onChange({ media: { ...card, verified: on || undefined } })} />
              {tr("certifie")}
            </label>
            <ImagePick
              label={tr("photoCompte")}
              value={card.avatar}
              tr={tr}
              onUpload={onUpload}
              onChange={(avatar) => onChange({ media: { ...card, avatar } })}
            />
            {card.type !== "storyShare" && (
              <Textarea
                className="min-h-0 rounded-[14px]"
                rows={2}
                aria-label={tr("legende")}
                placeholder={tr("legende")}
                value={card.caption ?? ""}
                onChange={(e) => onChange({ media: { ...card, caption: e.target.value || undefined } })}
              />
            )}
          </div>
        )}
        <div className="space-y-2">
          <label className="jv-contenu-sw">
            <Switch
              checked={!!reply}
              onCheckedChange={(on) => onChange({ reply: on ? { side: item.side === "in" ? "out" : "in", text: "" } : undefined })}
            />
            {tr("repondA")}
          </label>
          {reply && (
            <div className="flex flex-wrap items-center gap-2 pl-1">
              <Choice
                value={reply.side}
                options={[
                  ["in", tr("citationRecu")],
                  ["out", tr("citationEnvoye")],
                ]}
                onChange={(side) => onChange({ reply: { ...reply, side } })}
              />
              <Choice
                value={reply.kind ?? "text"}
                options={[
                  ["text", tr("natures.texte")],
                  ["photo", tr("natures.photo")],
                  ["video", tr("natures.video")],
                  ["voice", tr("natures.vocal")],
                ]}
                onChange={(k) =>
                  onChange({
                    reply: { side: reply.side, text: reply.text, ...(k === "text" ? {} : { kind: k }), ...(k === "voice" ? { seconds: reply.seconds ?? 3 } : {}) },
                  })
                }
              />
              {!reply.kind && (
                <Input
                  className="h-9 min-w-48 flex-1 rounded-full px-3"
                  aria-label={tr("texteCite")}
                  placeholder={tr("texteCite")}
                  value={reply.text}
                  onChange={(e) => onChange({ reply: { ...reply, text: e.target.value } })}
                />
              )}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <label className="jv-contenu-sw">
            <Switch checked={!!item.story} onCheckedChange={(on) => onChange({ story: on ? {} : undefined })} />
            {tr("story")}
          </label>
          {item.story && item.side === "in" && (
            <label className="jv-contenu-sw">
              <Switch
                checked={!!item.story.closeFriends}
                onCheckedChange={(on) => onChange({ story: { ...item.story, closeFriends: on || undefined } })}
              />
              {tr("amisProches")}
            </label>
          )}
          {item.story && (
            <label className="jv-contenu-sw">
              <Switch
                checked={!!item.story.unavailable}
                onCheckedChange={(on) => onChange({ story: { ...item.story, unavailable: on || undefined } })}
              />
              {tr("storyIndisponible")}
            </label>
          )}
          {item.story && !item.story.unavailable && (
            <ImagePick
              label={tr("miniatureStory")}
              value={item.story.image}
              tr={tr}
              onUpload={onUpload}
              onChange={(image) => onChange({ story: { ...item.story, image } })}
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <label className="jv-contenu-sw">
            <Switch checked={!!item.longPress} onCheckedChange={onLongPress} />
            {tr("appuiLong")}
          </label>
          <label className="jv-contenu-inl">
            {tr("heureMessage")}
            <Input
              className="h-9 w-24 rounded-full px-3"
              placeholder={tr("heureExemple")}
              value={item.time ?? ""}
              onChange={(e) => onChange({ time: e.target.value || undefined })}
            />
          </label>
        </div>
      </div>
    </details>
  );
}
