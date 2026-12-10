"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ImageUpIcon } from "lucide-react";
import { Label } from "@/components/ui/label";

/** Les champs de l'éditeur de conversations (Instagram et BLUSH). */

export type Tr = ReturnType<typeof useTranslations<"admin.ops.ConvStudio">>;

/** Dépôt d'une image : bouton (le champ fichier est caché), remplacer, retirer. */
export function ImagePick({
  label,
  value,
  tr,
  onUpload,
  onChange,
}: {
  label: string;
  value: string | undefined;
  tr: Tr;
  onUpload: (file: File) => Promise<string | null>;
  onChange: (id: string | undefined) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="jv-contenu-inl flex-wrap">
      <span>{label}</span>
      <button type="button" className="sp jv-contenu-b" disabled={busy} onClick={() => ref.current?.click()}>
        <ImageUpIcon aria-hidden />
        {busy ? tr("imageEnCours") : value ? tr("changerImage") : tr("choisirImage")}
      </button>
      {value && (
        <button type="button" className="sp jv-contenu-b neg" onClick={() => onChange(undefined)}>
          {tr("retirerImage")}
        </button>
      )}
      <input
        ref={ref}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        aria-label={label}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          try {
            const id = await onUpload(file);
            if (id) onChange(id);
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}

export function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="jv-contenu-field">
      <Label htmlFor={htmlFor} className="jv-contenu-lbl">
        {label}
      </Label>
      {children}
      {hint && <p className="jv-contenu-hint">{hint}</p>}
    </div>
  );
}

/** Choix exclusif en boutons — plus lisible qu'un menu pour 2 à 5 options. Le contrôle segmenté de la maquette. */
export function Choice<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="jv-contenu-seg w-fit">
      {options.map(([v, label]) => (
        <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}
