"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { api } from "@/convex/_generated/api";
import { BrandMark } from "@/components/brand/BrandMark";
import {
  APPLICATION_STEPS,
  LIMITS,
  MAX_ACCOUNTS,
  applicationErrors,
  normalizeHandle,
  type AccountPlatform,
  type ApplicationField,
  type ApplicationInput,
  type FirstMonthChoice,
  type ManagedChoice,
} from "@/convex/careersMath";
import { PRIVACY_PATH } from "@/lib/careers-roles";
import type { CareerRole } from "./roles";
import s from "./apply.module.css";

/**
 * LA CANDIDATURE Country Manager, en quatre étapes — maquette validée le
 * 14/12/2026 (planches Form* et FormM*). Une étape = un écran, sur ordinateur
 * (1440 × 900) comme sur téléphone (390 × 844).
 *
 * Deux usages :
 *   - `embedded` : en bas de la page d'offre, ordinateur seulement (#apply) ;
 *   - `page` : `/careers/<poste>/apply` — sous la capsule sur ordinateur, en
 *     parcours plein écran sur téléphone (barre du haut, dock en bas).
 *
 * Les règles d'une candidature valide sont celles de la mutation
 * (convex/careersMath) : l'écran ne fait que les montrer, étape par étape. Un
 * champ fautif n'est signalé qu'après un premier « Continue », puis son
 * message s'efface dès qu'il est corrigé.
 *
 * Envoi par le client HTTP de Convex (pas de fournisseur React sur les pages
 * publiques). Le champ `website` est un piège à robots, invisible pour un
 * humain : la mutation ignore en silence ce qui le remplit.
 */

const STEP_TITLES = ["About you", "Your experience", "Getting started", "Why you"] as const;
const LAST_STEP = STEP_TITLES.length - 1;
/** L'écran « envoyée » vient après la dernière étape. */
const SENT = STEP_TITLES.length;

/** L'indicatif du pays, en exemple dans le champ WhatsApp. */
const DIAL: Record<CareerRole["flag"], string> = { de: "+49", it: "+39", es: "+34", us: "+1" };

const MESSAGES: Record<ApplicationField, string> = {
  role: "This role is no longer open.",
  name: "Please enter your name.",
  email: "This email looks incomplete.",
  whatsapp: "This number looks incomplete.",
  livesInCountry: "Please choose yes or no.",
  accounts: "Add at least one account.",
  managed: "Please choose one.",
  managedFor: "This answer is too long.",
  firstMonth: "Please choose one.",
  exclusive: "Please choose yes or no.",
  exclusiveWith: "Tell us which app.",
  why: "Tell us why, in a few lines.",
  consent: "Please tick the box to send your application.",
};

const MANAGED: { value: ManagedChoice; label: string }[] = [
  { value: "never", label: "Never" },
  { value: "a_few", label: "A few" },
  { value: "whole_team", label: "A whole team" },
];

const FIRST_MONTH: { value: FirstMonthChoice; label: string }[] = [
  { value: "0_4", label: "0 to 4" },
  { value: "5_8", label: "5 to 8" },
  { value: "9_plus", label: "9 or more" },
];

const PLATFORMS: { value: AccountPlatform; label: string; icon: ReactNode }[] = [
  {
    value: "tiktok",
    label: "TikTok",
    icon: <path d="M14 3v11a3.5 3.5 0 1 1-3.5-3.5M14 3c.6 2.6 2.6 4.5 5.2 4.7" />,
  },
  {
    value: "instagram",
    label: "Instagram",
    icon: (
      <path d="M8 3.5h8A4.5 4.5 0 0 1 20.5 8v8a4.5 4.5 0 0 1-4.5 4.5H8A4.5 4.5 0 0 1 3.5 16V8A4.5 4.5 0 0 1 8 3.5zM12 15.6a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2zM16.9 7.1h.01" />
    ),
  },
];

/** Le champ que l'on montre (et où va le focus) pour chaque erreur. */
const FIELD_TARGET: Record<ApplicationField, string> = {
  role: "name",
  name: "name",
  email: "email",
  whatsapp: "wa",
  livesInCountry: "lives-0",
  accounts: "acc-0",
  managed: "managed-0",
  managedFor: "brand",
  firstMonth: "first-0",
  exclusive: "excl-0",
  exclusiveWith: "excl-which",
  why: "why",
  consent: "consent",
};

type AccountRow = { key: number; platform: AccountPlatform; handle: string };
type Draft = Omit<ApplicationInput, "accounts"> & { accounts: AccountRow[] };
type Status = "idle" | "sending" | "busy" | "network";

function emptyDraft(role: string): Draft {
  return {
    role,
    name: "",
    email: "",
    whatsapp: "",
    livesInCountry: null,
    accounts: [{ key: 0, platform: "tiktok", handle: "" }],
    managed: null,
    managedFor: "",
    firstMonth: null,
    exclusive: null,
    exclusiveWith: "",
    why: "",
    consent: false,
  };
}

/** Ce qui part : textes sans espaces autour, pseudos réduits, lignes vides retirées. */
function payload(d: Draft): ApplicationInput {
  return {
    role: d.role,
    name: d.name.trim(),
    email: d.email.trim(),
    whatsapp: d.whatsapp.trim(),
    livesInCountry: d.livesInCountry,
    accounts: d.accounts
      .map((a) => ({ platform: a.platform, handle: normalizeHandle(a.handle) }))
      .filter((a) => a.handle.length > 0),
    managed: d.managed,
    managedFor: d.managedFor.trim(),
    firstMonth: d.firstMonth,
    exclusive: d.exclusive,
    exclusiveWith: d.exclusive === true ? d.exclusiveWith.trim() : "",
    why: d.why.trim(),
    consent: d.consent,
  };
}

function stepOf(field: ApplicationField): number {
  return Math.max(
    0,
    APPLICATION_STEPS.findIndex((fields) => fields.includes(field)),
  );
}

export function ApplyForm({ role, variant }: { role: CareerRole; variant: "embedded" | "page" }) {
  const uid = useId();
  const id = (key: string) => `${uid}-${key}`;
  const offerPath = `/careers/${role.slug}`;

  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Draft>(() => emptyDraft(role.slug));
  const [shown, setShown] = useState<ReadonlySet<ApplicationField>>(() => new Set());
  const [status, setStatus] = useState<Status>("idle");
  const [website, setWebsite] = useState("");
  const nextKey = useRef(1);

  const heading = useRef<HTMLHeadingElement | null>(null);
  const moved = useRef(false);
  const pendingFocus = useRef<string | null>(null);

  const errors = new Set(applicationErrors(payload(draft)));
  const visible = (field: ApplicationField) => shown.has(field) && errors.has(field);
  const sent = step === SENT;
  const stepFields = sent ? [] : APPLICATION_STEPS[step];
  const blocked = stepFields.some(visible);
  const n = Math.min(step + 1, STEP_TITLES.length);
  const done = sent ? STEP_TITLES.length : step + 1;

  const focusById = (key: string) => {
    document.getElementById(id(key))?.focus();
  };

  // Après un changement d'étape : en haut de l'écran, focus sur le titre de
  // l'étape (ou sur le champ à corriger, quand c'est le serveur qui a refusé).
  useEffect(() => {
    if (!moved.current) return;
    if (variant === "page") window.scrollTo({ top: 0 });
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (target !== null) {
      document.getElementById(`${uid}-${target}`)?.focus();
      return;
    }
    heading.current?.focus({ preventScroll: variant === "page" });
  }, [step, variant, uid]);

  // Un compte ajouté : le curseur va dans son champ.
  useEffect(() => {
    if (pendingFocus.current === null || !pendingFocus.current.startsWith("acc-")) return;
    focusById(pendingFocus.current);
    pendingFocus.current = null;
  });

  const go = (next: number, focusKey: string | null = null) => {
    if (next === step) {
      if (focusKey !== null) focusById(focusKey);
      return;
    }
    moved.current = true;
    pendingFocus.current = focusKey;
    setStep(next);
  };

  const reveal = (fields: readonly ApplicationField[]) =>
    setShown((prev) => new Set([...prev, ...fields]));

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  const setAccount = (key: number, patch: Partial<Omit<AccountRow, "key">>) =>
    setDraft((prev) => ({
      ...prev,
      accounts: prev.accounts.map((a) => (a.key === key ? { ...a, ...patch } : a)),
    }));

  const addAccount = () => {
    if (draft.accounts.length >= MAX_ACCOUNTS) return;
    const has = new Set(draft.accounts.map((a) => a.platform));
    const platform: AccountPlatform = has.has("tiktok") && !has.has("instagram") ? "instagram" : "tiktok";
    const key = nextKey.current++;
    pendingFocus.current = `acc-${draft.accounts.length}`;
    setDraft((prev) => ({ ...prev, accounts: [...prev.accounts, { key, platform, handle: "" }] }));
  };

  const removeAccount = (index: number) => {
    const key = draft.accounts[index].key;
    pendingFocus.current = `acc-${Math.max(0, index - 1)}`;
    setDraft((prev) => ({ ...prev, accounts: prev.accounts.filter((a) => a.key !== key) }));
  };

  async function send() {
    const url = process.env.NEXT_PUBLIC_CONVEX_URL;
    if (!url) {
      setStatus("network");
      return;
    }
    setStatus("sending");
    try {
      await new ConvexHttpClient(url).mutation(api.careers.submitApplication, { ...payload(draft), website });
      setStatus("idle");
      go(SENT);
    } catch (error) {
      const data =
        error instanceof ConvexError ? (error.data as { code?: string; fields?: ApplicationField[] }) : null;
      const fields = (data?.fields ?? []).filter((f) => f !== "role");
      if (data?.code === "invalid" && fields.length > 0) {
        setStatus("idle");
        reveal(fields);
        go(stepOf(fields[0]), FIELD_TARGET[fields[0]]);
        return;
      }
      setStatus(data?.code === "busy" ? "busy" : "network");
    }
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (status === "sending" || sent) return;
    const bad = applicationErrors(payload(draft), APPLICATION_STEPS[step]);
    if (bad.length > 0) {
      reveal(bad);
      focusById(FIELD_TARGET[bad[0]]);
      return;
    }
    if (step < LAST_STEP) {
      go(step + 1);
      return;
    }
    // Dernière étape : tout est revérifié avant l'envoi.
    const all = applicationErrors(payload(draft));
    if (all.length > 0) {
      reveal(all);
      go(stepOf(all[0]), FIELD_TARGET[all[0]]);
      return;
    }
    void send();
  };

  const errorProps = (field: ApplicationField, describedBy: string[] = []) => {
    const ids = [...describedBy, ...(visible(field) ? [id(`err-${field}`)] : [])];
    return {
      "aria-invalid": visible(field) || undefined,
      "aria-describedby": ids.length > 0 ? ids.join(" ") : undefined,
    };
  };

  const fieldError = (field: ApplicationField) =>
    visible(field) ? <FieldError id={id(`err-${field}`)}>{MESSAGES[field]}</FieldError> : null;

  const Title = variant === "page" ? "h1" : "h2";
  const StepHeading = variant === "page" ? "h2" : "h3";

  return (
    <section
      id={variant === "embedded" ? "apply" : undefined}
      aria-labelledby={id("title")}
      className={`${s.apply} ${variant === "page" ? s.page : s.embedded}`}
    >
      <span aria-hidden className={s.halo1} />
      <span aria-hidden className={s.halo2} />
      <span aria-hidden className={s.haloM} />

      {/* Téléphone : la barre du parcours plein écran. */}
      <div className={s.top}>
        <div className={s.topRow}>
          {sent ? (
            <Link href={offerPath} prefetch className={s.rnd} aria-label="Close">
              <svg viewBox="0 0 24 24" aria-hidden>
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </Link>
          ) : step === 0 ? (
            <Link href={offerPath} prefetch className={s.rnd} aria-label="Back to the offer">
              <svg viewBox="0 0 24 24" aria-hidden>
                <path d="M15 6l-6 6 6 6" />
              </svg>
            </Link>
          ) : (
            <button type="button" className={s.rnd} aria-label="Back" onClick={() => go(step - 1)}>
              <svg viewBox="0 0 24 24" aria-hidden>
                <path d="M15 6l-6 6 6 6" />
              </svg>
            </button>
          )}
          <span className={s.mono} aria-hidden>
            Step {n} of {STEP_TITLES.length}
          </span>
          <span className={s.topLogo} aria-hidden>
            <BrandMark size={44} className="rounded-[13px] border border-white/10" />
          </span>
        </div>
        <Progress n={n} done={done} />
      </div>

      <div className={s.wrap}>
        {/* Ordinateur : « Apply », le poste, les quatre étapes. */}
        <Title className="sr-only lg:hidden">Apply · Country Manager · {role.countryName}</Title>
        <div className={s.side}>
          <Title id={id("title")} className={`${s.disp} ${s.sideTitle}`}>
            Apply
          </Title>
          <div className={s.chipRow}>
            <span className={s.chip}>
              <span aria-hidden className={s.flag} data-flag={role.flag} />
              Country Manager · {role.countryName}
            </span>
            <span className={s.takes}>Takes 2 minutes.</span>
          </div>
          <ol className={s.stp}>
            {STEP_TITLES.map((title, i) => {
              const state = sent || i < step ? "ok" : i === step ? "on" : undefined;
              return (
                <li key={title} data-state={state} aria-current={state === "on" ? "step" : undefined}>
                  <span className={s.stpC}>
                    {state === "ok" ? (
                      <svg viewBox="0 0 24 24" aria-hidden>
                        <path d="M5 12.5l4.5 4.5L19 7.5" />
                      </svg>
                    ) : (
                      <span aria-hidden>{String(i + 1).padStart(2, "0")}</span>
                    )}
                  </span>
                  {title}
                </li>
              );
            })}
          </ol>
        </div>

        {sent ? (
          <div className={s.sent} role="status">
            <div className={s.orb} aria-hidden>
              <svg viewBox="0 0 24 24">
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
            </div>
            <div className={s.sentText}>
              <StepHeading ref={heading} tabIndex={-1} className={`${s.disp} ${s.sentTitle}`}>
                Got it.
              </StepHeading>
              <p className={s.sentBody}>We read every application and reply within 24 hours.</p>
            </div>
          </div>
        ) : (
          <form className={s.form} noValidate onSubmit={onSubmit}>
            <div className={s.cardHead}>
              <span className={s.mono} aria-hidden>
                Step {n} of {STEP_TITLES.length}
              </span>
              <Progress n={n} done={done} />
            </div>

            {step < LAST_STEP ? (
              <StepHeading ref={heading} tabIndex={-1} className={`${s.disp} ${s.heading}`}>
                {STEP_TITLES[step]}
              </StepHeading>
            ) : null}

            {step === 0 ? (
              <>
                <div className={`${s.chipRow} ${s.chipRowPhone}`}>
                  <span className={s.chip}>
                    <span aria-hidden className={s.flag} data-flag={role.flag} />
                    Country Manager · {role.countryName}
                  </span>
                  <span className={s.takes}>Takes 2 minutes.</span>
                </div>
                <div className={s.fields}>
                  <div className={s.q}>
                    <span className={s.qn} aria-hidden>
                      01
                    </span>
                    <label className={s.ql} htmlFor={id("name")}>
                      Your name
                    </label>
                    <div className={s.qb}>
                      <input
                        id={id("name")}
                        className={s.in}
                        type="text"
                        autoComplete="name"
                        maxLength={LIMITS.name}
                        value={draft.name}
                        onChange={(e) => set("name", e.target.value)}
                        {...errorProps("name")}
                      />
                      {fieldError("name")}
                    </div>
                  </div>

                  <div className={s.q}>
                    <span className={s.qn} aria-hidden>
                      02
                    </span>
                    <span className={s.ql} id={id("q2")}>
                      Email and WhatsApp number.
                    </span>
                    <p className={s.qh} id={id("q2h")}>
                      So we can reach you fast.
                    </p>
                    <div className={s.qb}>
                      <div className={s.pair} role="group" aria-labelledby={id("q2")}>
                        <div>
                          <label className={s.lab} htmlFor={id("email")}>
                            Email
                          </label>
                          <input
                            id={id("email")}
                            className={s.in}
                            type="email"
                            inputMode="email"
                            autoComplete="email"
                            autoCapitalize="none"
                            spellCheck={false}
                            maxLength={LIMITS.email}
                            value={draft.email}
                            onChange={(e) => set("email", e.target.value)}
                            {...errorProps("email", [id("q2h")])}
                          />
                          {fieldError("email")}
                        </div>
                        <div>
                          <label className={s.lab} htmlFor={id("wa")}>
                            WhatsApp
                          </label>
                          <input
                            id={id("wa")}
                            className={s.in}
                            type="tel"
                            inputMode="tel"
                            autoComplete="tel"
                            placeholder={DIAL[role.flag]}
                            maxLength={LIMITS.whatsapp}
                            value={draft.whatsapp}
                            onChange={(e) => set("whatsapp", e.target.value)}
                            {...errorProps("whatsapp", [id("q2h")])}
                          />
                          {fieldError("whatsapp")}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className={s.q}>
                    <span className={s.qn} aria-hidden>
                      03
                    </span>
                    <span className={s.ql} id={id("q3")}>
                      Do you live in {role.countryPhrase}?
                    </span>
                    <div className={s.qb}>
                      <Seg
                        name={id("lives")}
                        idOf={(i) => id(`lives-${i}`)}
                        labelledBy={id("q3")}
                        options={[
                          { value: true, label: "Yes" },
                          { value: false, label: "No" },
                        ]}
                        value={draft.livesInCountry}
                        onChange={(v) => set("livesInCountry", v)}
                        {...errorProps("livesInCountry")}
                      />
                      {fieldError("livesInCountry")}
                    </div>
                  </div>
                </div>
              </>
            ) : null}

            {step === 1 ? (
              <div className={s.fields}>
                <div className={s.q}>
                  <span className={s.qn} aria-hidden>
                    04
                  </span>
                  <span className={s.ql} id={id("q4")}>
                    Accounts where you&apos;ve posted for apps.
                  </span>
                  <p className={s.qh} id={id("q4h")}>
                    Your TikTok and Instagram accounts where you&apos;ve already posted as a creator for an app. At
                    least one.
                  </p>
                  <div className={s.qb} role="group" aria-labelledby={id("q4")}>
                    {draft.accounts.map((account, i) => {
                      const handle = normalizeHandle(account.handle);
                      const invalid =
                        visible("accounts") && (handle.length === 0 || handle.length > LIMITS.handle);
                      return (
                        <div
                          key={account.key}
                          className={`${s.acc} ${draft.accounts.length === 1 ? s.accSolo : ""}`}
                          data-invalid={invalid ? "" : undefined}
                        >
                          <span className={s.pf} role="radiogroup" aria-label="Platform">
                            {PLATFORMS.map((p) => (
                              <label key={p.value} data-on={account.platform === p.value ? "" : undefined} title={p.label}>
                                <input
                                  type="radio"
                                  name={id(`acc-${account.key}-platform`)}
                                  aria-label={p.label}
                                  checked={account.platform === p.value}
                                  onChange={() => setAccount(account.key, { platform: p.value })}
                                />
                                <svg viewBox="0 0 24 24" aria-hidden>
                                  {p.icon}
                                </svg>
                              </label>
                            ))}
                          </span>
                          <input
                            id={id(`acc-${i}`)}
                            className={s.accIn}
                            type="text"
                            aria-label="Account"
                            placeholder="@handle or profile link"
                            autoComplete="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            maxLength={LIMITS.handle + 80}
                            value={account.handle}
                            onChange={(e) => setAccount(account.key, { handle: e.target.value })}
                            aria-invalid={invalid || undefined}
                            aria-describedby={
                              [id("q4h"), ...(visible("accounts") ? [id("err-accounts")] : [])].join(" ")
                            }
                          />
                          {draft.accounts.length > 1 ? (
                            <button
                              type="button"
                              className={s.x}
                              aria-label="Remove this account"
                              onClick={() => removeAccount(i)}
                            >
                              <svg viewBox="0 0 24 24" aria-hidden>
                                <path d="M6 6l12 12M18 6L6 18" />
                              </svg>
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                    {fieldError("accounts")}
                    {draft.accounts.length < MAX_ACCOUNTS ? (
                      <button type="button" className={s.add} onClick={addAccount}>
                        <svg viewBox="0 0 24 24" aria-hidden>
                          <path d="M12 5v14M5 12h14" />
                        </svg>
                        Add an account
                      </button>
                    ) : null}
                  </div>
                </div>

                <div className={s.q}>
                  <span className={s.qn} aria-hidden>
                    05
                  </span>
                  <span className={s.ql} id={id("q5")}>
                    Have you managed creators before?
                  </span>
                  <div className={s.qb}>
                    <Seg
                      name={id("managed")}
                      idOf={(i) => id(`managed-${i}`)}
                      labelledBy={id("q5")}
                      options={MANAGED}
                      value={draft.managed}
                      onChange={(v) => set("managed", v)}
                      {...errorProps("managed")}
                    />
                    {fieldError("managed")}
                    <div className={s.after}>
                      <label className={s.lab} htmlFor={id("brand")}>
                        If yes: for which app or brand?
                      </label>
                      <input
                        id={id("brand")}
                        className={s.in}
                        type="text"
                        maxLength={LIMITS.managedFor}
                        value={draft.managedFor}
                        onChange={(e) => set("managedFor", e.target.value)}
                        {...errorProps("managedFor")}
                      />
                      {fieldError("managedFor")}
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {step === 2 ? (
              <div className={s.fields}>
                <div className={s.q}>
                  <span className={s.qn} aria-hidden>
                    06
                  </span>
                  <span className={s.ql} id={id("q6")}>
                    How many creators could you bring in your first month?
                  </span>
                  <div className={s.qb}>
                    <Seg
                      name={id("first")}
                      idOf={(i) => id(`first-${i}`)}
                      labelledBy={id("q6")}
                      options={FIRST_MONTH}
                      value={draft.firstMonth}
                      onChange={(v) => set("firstMonth", v)}
                      {...errorProps("firstMonth")}
                    />
                    {fieldError("firstMonth")}
                  </div>
                </div>

                <div className={s.q}>
                  <span className={s.qn} aria-hidden>
                    07
                  </span>
                  <span className={s.ql} id={id("q7")}>
                    Are you under an exclusive contract with an app right now?
                  </span>
                  <p className={s.qh} id={id("q7h")}>
                    Some contracts block similar apps. We&apos;d rather know now.
                  </p>
                  <div className={s.qb}>
                    <Seg
                      name={id("excl")}
                      idOf={(i) => id(`excl-${i}`)}
                      labelledBy={id("q7")}
                      describedBy={id("q7h")}
                      options={[
                        { value: false, label: "No" },
                        { value: true, label: "Yes, which one?" },
                      ]}
                      value={draft.exclusive}
                      onChange={(v) => set("exclusive", v)}
                      {...errorProps("exclusive")}
                    />
                    {fieldError("exclusive")}
                    {draft.exclusive === true ? (
                      <div className={s.after}>
                        <input
                          id={id("excl-which")}
                          className={s.in}
                          type="text"
                          aria-label="Yes, which one?"
                          maxLength={LIMITS.exclusiveWith}
                          value={draft.exclusiveWith}
                          onChange={(e) => set("exclusiveWith", e.target.value)}
                          {...errorProps("exclusiveWith")}
                        />
                        {fieldError("exclusiveWith")}
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            {step === LAST_STEP ? (
              <div className={s.stepWhy}>
                <StepHeading ref={heading} tabIndex={-1} className={`${s.disp} ${s.headingWhy}`}>
                  <label htmlFor={id("why")}>Why you, in a few lines</label>
                </StepHeading>
                <div>
                  <textarea
                    id={id("why")}
                    className={`${s.in} ${s.textarea}`}
                    rows={8}
                    maxLength={LIMITS.why}
                    value={draft.why}
                    onChange={(e) => set("why", e.target.value)}
                    {...errorProps("why")}
                  />
                  {fieldError("why")}
                </div>
                <div>
                  <label className={s.consent}>
                    <span
                      className={s.box}
                      data-on={draft.consent ? "" : undefined}
                      data-invalid={visible("consent") ? "" : undefined}
                    >
                      <input
                        id={id("consent")}
                        type="checkbox"
                        checked={draft.consent}
                        onChange={(e) => set("consent", e.target.checked)}
                        {...errorProps("consent")}
                      />
                      <svg viewBox="0 0 24 24" aria-hidden>
                        <path d="M5 12.5l4.5 4.5L19 7.5" />
                      </svg>
                    </span>
                    <span>
                      I agree to Jarvia using my answers to review my application.{" "}
                      {/* Nouvel onglet : la candidature n'est gardée nulle part, la quitter la perdrait. */}
                      <a href={PRIVACY_PATH} target="_blank" rel="noopener" className={s.policy}>
                        Privacy policy
                      </a>
                    </span>
                  </label>
                  {fieldError("consent")}
                </div>
              </div>
            ) : null}

            {/* Piège à robots : hors écran, hors clavier, hors lecteur d'écran. */}
            <div className={s.hp} aria-hidden>
              <label>
                Website
                <input
                  type="text"
                  name="website"
                  tabIndex={-1}
                  autoComplete="off"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                />
              </label>
            </div>

            <div className={s.foot}>
              {status === "busy" || status === "network" ? (
                <p className={s.alert} role="alert">
                  <AlertIcon />
                  {status === "busy"
                    ? "We're getting a lot of applications right now. Please try again in an hour."
                    : "Your application didn't go through. Check your connection and try again."}
                </p>
              ) : null}
              {step > 0 ? (
                <button type="button" className={s.back} onClick={() => go(step - 1)}>
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <path d="M19 12H5M11 6l-6 6 6 6" />
                  </svg>
                  Back
                </button>
              ) : (
                <span aria-hidden className={s.footSpacer} />
              )}
              <button
                type="submit"
                className={`${s.go} ${step === LAST_STEP ? s.goSend : ""}`}
                aria-disabled={blocked || undefined}
                aria-busy={status === "sending" || undefined}
              >
                {step === LAST_STEP ? "Send my application" : "Continue"}
                {status === "sending" ? (
                  <svg viewBox="0 0 24 24" aria-hidden className={s.spin}>
                    <path d="M12 3a9 9 0 1 0 9 9" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" aria-hidden>
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}

/** La barre d'avancement : quatre segments, ceux faits en violet. */
function Progress({ n, done }: { n: number; done: number }) {
  return (
    <div
      className={s.steps}
      role="progressbar"
      aria-label="Progress"
      aria-valuemin={1}
      aria-valuemax={STEP_TITLES.length}
      aria-valuenow={n}
      aria-valuetext={`Step ${n} of ${STEP_TITLES.length}`}
    >
      {STEP_TITLES.map((title, i) => (
        <i key={title} data-done={i < done ? "" : undefined} />
      ))}
    </div>
  );
}

/** Choix exclusifs en capsule segmentée — de vrais boutons radio, masqués. */
function Seg<T extends string | boolean>({
  name,
  idOf,
  labelledBy,
  describedBy,
  options,
  value,
  onChange,
  ...aria
}: {
  name: string;
  idOf: (index: number) => string;
  labelledBy: string;
  describedBy?: string;
  options: { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}) {
  const described = [describedBy, aria["aria-describedby"]].filter(Boolean).join(" ") || undefined;
  return (
    <div
      className={s.seg}
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-describedby={described}
      aria-invalid={aria["aria-invalid"]}
    >
      {options.map((o, i) => (
        <label key={String(o.value)} data-on={value === o.value ? "" : undefined}>
          <input
            id={idOf(i)}
            type="radio"
            name={name}
            checked={value === o.value}
            onChange={() => onChange(o.value)}
          />
          {o.label}
        </label>
      ))}
    </div>
  );
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
  return (
    <p id={id} className={s.err}>
      <AlertIcon />
      {children}
    </p>
  );
}

function AlertIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 8v5M12 16.5h.01" />
    </svg>
  );
}
