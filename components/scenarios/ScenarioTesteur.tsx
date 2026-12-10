"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { DicesIcon, DownloadIcon, FlaskConicalIcon, Loader2Icon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { nomExportValide, type Bible } from "@/convex/scenarioBible";
import { genererConversation, statsConversation, statsTexte } from "@/convex/scenarioEngine";
import { parisDayKey } from "@/convex/viewsDaily";
import { blobTexte, blobZip, enregistrer } from "@/components/scenarios/telechargement";

/** Les deux fichiers d'un test, tels que les boutons les enregistrent. */
function telecharger(r: Resultat, quoi: "txt" | "zip") {
  if (quoi === "txt") enregistrer(blobTexte(r.texte), r.nomFichier);
  else enregistrer(blobZip(r.texte), r.nomZip);
}

type Resultat = {
  stats: string;
  texte: string;
  nomFichier: string;
  nomZip: string;
  decalageJours: number;
  messages: number;
};

/**
 * « TESTER » un scénario : un prénom → la conv générée, ses stats et l'export
 * WhatsApp à télécharger (.txt, ou le zip d'iPhone). Tout tourne dans le
 * navigateur (moteur pur) : rien n'est écrit, et on peut tester une bible pas
 * encore enregistrée.
 *
 * Par défaut la conv FINIT AUJOURD'HUI (option A : BLUSH compare les messages
 * au jour de l'import) ; « dates de la bible » rend la conv telle qu'écrite, ce
 * qui permet de la comparer au moteur Python.
 *
 * `auto` : un lien de l'outil MCP `tester_scenario` — les réglages sont repris,
 * la conv se génère à l'ouverture et, s'il le demande, le fichier s'enregistre
 * aussitôt ; `onAutoFait` retire alors le paramètre (un rechargement ne
 * retélécharge pas).
 */
export type TestAuto = {
  prenom: string;
  graine: number;
  datesBible: boolean;
  telecharger: "txt" | "zip" | null;
};

export function ScenarioTesteur({
  bible,
  auto = null,
  onAutoFait,
}: {
  bible: Bible | null;
  auto?: TestAuto | null;
  onAutoFait?: () => void;
}) {
  const tr = useTranslations("admin.scripts.ScenarioTesteur");
  const [prenom, setPrenom] = useState(auto?.prenom ?? "Kelly");
  const [graine, setGraine] = useState(auto?.graine ?? 7);
  const [aujourdhui, setAujourdhui] = useState(!(auto?.datesBible ?? false));
  const [busy, setBusy] = useState(false);
  const [resultat, setResultat] = useState<Resultat | null>(null);
  const [echec, setEchec] = useState(false);

  const prenomOk = nomExportValide(prenom);

  async function generer(
    b: Bible,
    reglages: { prenom: string; graine: number; aujourdhui: boolean },
  ): Promise<Resultat | null> {
    setBusy(true);
    setEchec(false);
    try {
      const gen = genererConversation(b, {
        prenom: reglages.prenom.trim(),
        graine: reglages.graine,
        ...(reglages.aujourdhui ? { finLe: parisDayKey(Date.now()) } : {}),
      });
      const stats = statsConversation(gen, [b.mot_a_vous.mot]);
      const r = {
        stats: statsTexte(b, gen, stats),
        texte: gen.texte,
        nomFichier: gen.nomFichier,
        nomZip: gen.nomZip,
        decalageJours: gen.decalageJours,
        messages: stats.messages,
      };
      setResultat(r);
      return r;
    } catch {
      setEchec(true);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function tester() {
    if (!bible || !prenomOk) return;
    await generer(bible, { prenom, graine, aujourdhui });
  }

  // Lien de `tester_scenario` : une seule fois, dès que la bible est lue. La
  // dernière version des fonctions est gardée dans une ref (cf AutoExport de
  // components/admin/insta-conv/ConvStudio.tsx).
  const autoRef = useRef({ generer, onAutoFait });
  useEffect(() => {
    autoRef.current = { generer, onAutoFait };
  });
  const autoFait = useRef(false);
  useEffect(() => {
    if (!auto || !bible || autoFait.current || !nomExportValide(auto.prenom)) return;
    autoFait.current = true;
    window.setTimeout(async () => {
      const r = await autoRef.current.generer(bible, {
        prenom: auto.prenom,
        graine: auto.graine,
        aujourdhui: !auto.datesBible,
      });
      if (r && auto.telecharger) telecharger(r, auto.telecharger);
      autoRef.current.onAutoFait?.();
    }, 300);
  }, [auto, bible]);

  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">
          <FlaskConicalIcon className="size-5 text-[var(--jv-tx2)]" aria-hidden />
          {tr("titre")}
        </h2>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="jv-contenu-field">
          <Label htmlFor="testeur-prenom" className="jv-contenu-lbl">
            {tr("prenom")}
          </Label>
          <Input
            id="testeur-prenom"
            value={prenom}
            onChange={(e) => setPrenom(e.target.value)}
            aria-invalid={!prenomOk}
            className="h-11 rounded-full px-4"
          />
        </div>
        <div className="jv-contenu-field">
          <Label htmlFor="testeur-graine" className="jv-contenu-lbl">
            {tr("graine")}
          </Label>
          <div className="flex gap-2">
            <Input
              id="testeur-graine"
              type="number"
              inputMode="numeric"
              value={graine}
              onChange={(e) => setGraine(Math.trunc(Number(e.target.value) || 0))}
              className="h-11 rounded-full px-4"
            />
            <button
              type="button"
              className="ib jv-contenu-b"
              onClick={() => setGraine(Math.floor(Math.random() * 1_000_000))}
              title={tr("autreConv")}
              aria-label={tr("autreConv")}
            >
              <DicesIcon className="size-[18px]" aria-hidden />
            </button>
          </div>
        </div>
      </div>
      <fieldset className="jv-contenu-field">
        <legend className="jv-contenu-lbl mb-2">{tr("dates")}</legend>
        <div className="chips">
          {[true, false].map((v) => (
            <button
              key={String(v)}
              type="button"
              aria-pressed={aujourdhui === v}
              onClick={() => setAujourdhui(v)}
              className={cn("fc h-9 px-3.5 text-[13.5px]", aujourdhui === v && "on")}
            >
              {v ? tr("finirAujourdhui") : tr("datesBible")}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className="wp pp jv-contenu-b jv-contenu-h"
          onClick={tester}
          disabled={!bible || !prenomOk || busy}
          data-testid="scenario-tester"
        >
          {busy && <Loader2Icon className="size-4 animate-spin" aria-hidden />}
          {tr("tester")}
        </button>
        {!bible && <p className="jv-contenu-hint">{tr("bibleInvalide")}</p>}
        {echec && (
          <p className="neg text-sm font-medium" role="alert">
            {tr("echec")}
          </p>
        )}
      </div>

      {resultat && (
        <div className="flex flex-col gap-3 border-t border-[var(--jv-line)] pt-4" data-testid="scenario-resultat">
          <p className="jv-contenu-hint">
            {resultat.decalageJours === 0
              ? tr("datesTellesQuelles")
              : tr("decalage", { jours: resultat.decalageJours })}
          </p>
          <pre className="jv-contenu-pre" data-testid="scenario-stats">
            {resultat.stats}
          </pre>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="ol jv-contenu-b"
              onClick={() => telecharger(resultat, "txt")}
              data-testid="telecharger-txt"
            >
              <DownloadIcon className="size-4" aria-hidden />
              {tr("telechargerTxt")}
            </button>
            <button
              type="button"
              className="ol jv-contenu-b"
              onClick={() => telecharger(resultat, "zip")}
              data-testid="telecharger-zip"
            >
              <DownloadIcon className="size-4" aria-hidden />
              {tr("telechargerZip")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
