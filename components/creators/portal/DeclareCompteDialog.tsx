"use client";

import { useId, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ChevronDownIcon, Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { useConvexError } from "@/lib/use-convex-error";
import { urlSaisie } from "@/lib/url-saisie";
import { useTranslations } from "next-intl";
import { countryFlag, countryName, type CountryCode } from "@/lib/countries";
import { useIntlLocale } from "@/lib/use-intl-locale";
import { cn } from "@/lib/utils";
import { AudienceCountryPicker } from "./AudienceCountryPicker";
import { PlatformLabel } from "@/components/PlatformLogo";
import {
  PLATEFORMES,
  PLATEFORME_KEY,
  type Plateforme,
  type PlateformeKey,
} from "@/convex/platforms";


/**
 * P5 — déclaration d'un compte par le créateur. Hors ProjectProvider (portail
 * /app) : projectId passé explicitement à la creatorMutation. Le compte naît en
 * warmup (warmupStartedAt = now, targetDays au défaut plateforme, côté serveur).
 *
 * « Pays de ton audience » (2026-12-10) : il donne au compte sa liste de
 * mots-clés de warmup dès la déclaration. Pré-rempli avec le pays de son autre
 * compte le plus récent ; pour un premier compte il reste vide et OBLIGATOIRE
 * — jamais deviné d'après la langue ou le fuseau. Choisi une fois : ensuite,
 * seule l'équipe le corrige.
 */
const NETWORK_KEY = PLATEFORME_KEY;

export function DeclareCompteDialog({
  open,
  onOpenChange,
  projectId,
  expectedHandles,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  projectId: Id<"projects">;
  /** @ attendu par réseau (consigne admin) — rappel pour guider la correspondance. */
  expectedHandles?: Partial<Record<PlateformeKey, string>> | null;
}) {
  const showError = useConvexError();
  const td = useTranslations("portal.declare");
  const declareCompte = useMutation(api.comptes.declareCompte);
  const pays = useQuery(api.comptes.paysPourDeclarer, open ? { projectId } : "skip");
  const loc = useIntlLocale();
  const paysId = useId();
  const [plateforme, setPlateforme] = useState<Plateforme>("TikTok");
  const [handle, setHandle] = useState("");
  const [url, setUrl] = useState("");
  // Choix du créateur ; tant qu'il n'a rien choisi, le pays pré-rempli (celui
  // de son autre compte), qui arrive avec la requête.
  const [choisi, setChoisi] = useState<string | null>(null);
  const country = choisi ?? pays?.prerempli ?? null;
  const [paysManquant, setPaysManquant] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // @ attendu pour la plateforme sélectionnée (si l'admin l'a renseigné).
  const expected = expectedHandles?.[NETWORK_KEY[plateforme]];

  function reset() {
    setPlateforme("TikTok");
    setHandle("");
    setUrl("");
    setChoisi(null);
    setPaysManquant(false);
    setSubmitting(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!country) {
      setPaysManquant(true);
      return;
    }
    setSubmitting(true);
    try {
      await declareCompte({
        projectId,
        plateforme,
        handle: handle.trim(),
        url: urlSaisie(url),
        targetCountry: country as CountryCode,
      });
      toast.success(td("declared"));
      reset();
      onOpenChange(false);
    } catch (err) {
      toast.error(showError(err, td("error")));
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) reset();
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{td("title")}</DialogTitle>
          <DialogDescription>{td("subtitle")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label>{td("platform")}</Label>
            <Select
              value={plateforme}
              onValueChange={(v) => v && setPlateforme(v as Plateforme)}
            >
              <SelectTrigger aria-label={td("platform")}>
                <SelectValue>
                  <PlatformLabel plateforme={plateforme} />
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {/* i18n-exempt: le texte EST la valeur d'enum envoyée au serveur (plateforme, v.literal côté Convex) — et une marque ne se traduit pas. */}
                {PLATEFORMES.map((p) => (
                  <SelectItem key={p} value={p}>
                    <PlatformLabel plateforme={p} />
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="declare-handle">{td("handle")}</Label>
            <Input
              id="declare-handle"
              placeholder={td("handlePlaceholder")}
              required
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              autoFocus
            />
            {expected && (
              <p className="text-xs text-slate-500">
                {td("expectedHandle")}{" "}
                <span className="font-mono font-medium text-slate-700">
                  {expected}
                </span>
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={paysId}>{td("country")}</Label>
            <AudienceCountryPicker
              value={country}
              onChange={(c) => {
                setChoisi(c);
                setPaysManquant(false);
              }}
              plusChoisis={pays?.plusChoisis ?? []}
              trigger={
                <button
                  type="button"
                  id={paysId}
                  data-testid="declare-country"
                  aria-describedby={paysManquant ? `${paysId}-err` : undefined}
                  className={cn(
                    "flex h-11 w-full items-center gap-2.5 rounded-[10px] border bg-white px-3 text-left text-[15px] text-slate-900 outline-none focus-visible:border-slate-900 focus-visible:ring-[3px] focus-visible:ring-slate-900/10 aria-expanded:border-slate-900 aria-expanded:ring-[3px] aria-expanded:ring-slate-900/10",
                    paysManquant ? "border-red-500" : "border-slate-200",
                  )}
                >
                  {country ? (
                    <>
                      <span aria-hidden className="text-[19px] leading-none">{countryFlag(country)}</span>
                      <span className="truncate">{countryName(country, loc)}</span>
                    </>
                  ) : (
                    <span className="text-slate-400">{td("countryPlaceholder")}</span>
                  )}
                  <ChevronDownIcon className="ml-auto size-4 shrink-0 text-slate-400" aria-hidden />
                </button>
              }
            />
            {paysManquant && (
              <p id={`${paysId}-err`} role="alert" className="text-[13px] text-red-600">
                {td("countryRequired")}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="declare-url">{td("url")}</Label>
            {/* Pas de type="url" : il refuse `www.tiktok.com/@…` sans schéma et
                bloque l'envoi (cf lib/url-saisie). inputMode garde le clavier
                d'adresse sur mobile. */}
            <Input
              id="declare-url"
              type="text"
              inputMode="url"
              // i18n-exempt: valeurs d'attributs HTML (clavier mobile), jamais affichées.
              autoCapitalize="none" autoCorrect="off"
              spellCheck={false}
              placeholder="https://…"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={submitting}
            >{td("cancel")}</Button>
            <Button type="submit" disabled={submitting}>
              {submitting && <Loader2Icon className="mr-2 size-4 animate-spin" />}
              {td("submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
