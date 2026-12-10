"use client";

import { useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { SearchIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { useProjectQuery } from "@/components/project/use-project-convex";
import { useAdminNav } from "./use-admin-nav";
import { cn } from "@/lib/utils";

const MAX_PER_SECTION = 6;

/** « Élodie » et « elodie » se trouvent l'un l'autre. */
function normalize(s: string) {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

type Result = {
  key: string;
  section: "pages" | "createurs";
  label: string;
  detail?: string;
  href: string;
  icon?: React.ComponentType<{ className?: string; strokeWidth?: number }>;
};

/**
 * Recherche de l'en-tête (`.srch` de la maquette) : les pages de l'app et les
 * créateurs du projet. Aucun raccourci clavier ; les flèches et Entrée
 * servent seulement à choisir un résultat une fois la liste ouverte.
 *
 * La liste des créateurs n'est demandée qu'à l'ouverture, et seulement à qui
 * a le droit de la lire.
 */
export function AdminSearch() {
  const t = useTranslations("admin.common.AdminSearch");
  const router = useRouter();
  const projectPath = useProjectPath();
  const { groups, droits } = useAdminNav();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const creators = useProjectQuery(
    api.creators.listCreators,
    open && droits.has("creators.read") ? {} : "skip",
  );

  const q = normalize(query);
  const results = useMemo<Result[]>(() => {
    if (!q) return [];
    const pages: Result[] = groups
      .flatMap((g) => g.items)
      .filter((it) => normalize(it.label).includes(q))
      .slice(0, MAX_PER_SECTION)
      .map((it) => ({
        key: `p:${it.href}`,
        section: "pages",
        label: it.label,
        href: it.href,
        icon: it.icon,
      }));
    const people: Result[] = (creators ?? [])
      .filter(
        (c) =>
          normalize(c.name ?? "").includes(q) ||
          normalize(c.email ?? "").includes(q),
      )
      .slice(0, MAX_PER_SECTION)
      .map((c) => ({
        key: `c:${c._id}`,
        section: "createurs",
        label: c.name || c.email || "",
        detail: c.name && c.email ? c.email : undefined,
        href: projectPath(`/createurs/${c._id}`),
      }));
    return [...pages, ...people];
  }, [q, groups, creators, projectPath]);

  const active = Math.min(cursor, Math.max(results.length - 1, 0));

  function go(r: Result) {
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
    router.push(r.href);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      setOpen(false);
      inputRef.current?.blur();
      return;
    }
    if (!results.length) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setCursor((active + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setCursor((active - 1 + results.length) % results.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(results[active]);
    }
  }

  const showPanel = open && q.length > 0;
  const loadingPeople =
    creators === undefined && open && droits.has("creators.read");

  return (
    <div className="jv-search">
      <label className="srch">
        <SearchIcon className="size-4 shrink-0" strokeWidth={1.8} />
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder={t("placeholder")}
          aria-label={t("placeholder")}
          role="combobox"
          aria-expanded={showPanel}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          onChange={(e) => {
            setQuery(e.target.value);
            setCursor(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
      </label>
      {showPanel ? (
        <div
          id={listId}
          role="listbox"
          className="jv-search-panel"
          // Un clic dans la liste ne doit pas faire perdre le focus au champ
          // (le `blur` fermerait la liste avant le clic).
          onMouseDown={(e) => e.preventDefault()}
        >
          {(["pages", "createurs"] as const).map((section) => {
            const rows = results.filter((r) => r.section === section);
            if (!rows.length) return null;
            return (
              <div key={section} className="jv-search-sec">
                <span className="jv-search-h">{t(section)}</span>
                {rows.map((r) => {
                  const i = results.indexOf(r);
                  const Icon = r.icon;
                  return (
                    <button
                      key={r.key}
                      type="button"
                      role="option"
                      aria-selected={i === active}
                      className={cn("jv-search-row", i === active && "on")}
                      onMouseEnter={() => setCursor(i)}
                      onClick={() => go(r)}
                    >
                      {Icon ? (
                        <span className="jv-search-ic">
                          <Icon className="size-4" strokeWidth={1.8} />
                        </span>
                      ) : (
                        <span className="jv-search-av">
                          {r.label.charAt(0).toUpperCase()}
                        </span>
                      )}
                      <span className="jv-search-tx">
                        <span>{r.label}</span>
                        {r.detail ? <em>{r.detail}</em> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })}
          {!results.length ? (
            <p className="jv-search-empty">
              {loadingPeople ? t("chargement") : t("aucun")}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
