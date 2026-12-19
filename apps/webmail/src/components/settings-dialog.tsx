"use client";

import {
  ArrowDownToLine,
  Bell,
  CalendarSync,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Filter,
  Fingerprint,
  KeyRound,
  LockKeyhole,
  Monitor,
  Moon,
  MousePointerClick,
  Palette,
  PenLine,
  Plane,
  ShieldCheck,
  Smartphone,
  Sun,
  UserRound,
  Users,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher } from "@/lib/client/api";
import { useSignatureBook } from "@/lib/client/signatures";
import { DEFAULT_UNDO_SEND_DELAY, UNDO_SEND_DELAYS, type Density, type SessionInfo, type Settings, type Theme, type UndoSendDelay } from "@/lib/shared/types";
import { EncryptionSection } from "./encryption/encryption-section";
import { PasswordSection } from "./encryption/password-section";
import { AppPasswordsSection } from "./identity/app-passwords";
import { PasskeysSection } from "./identity/passkeys";
import type { MailRulesTab } from "./mail-rules/mail-rules-dialog";
import { MoveMailCard } from "./migration/move-mail";
import { choiceClass, KeyboardPrefs, LayoutPrefs, NotifyPrefs, PrivacyPrefs } from "./settings-mail";
import { Button, cx, Field, InfoTip, InlineError, inputClass, Modal } from "./ui";
import { DelegationSection } from "./sharing/delegation-section";
import { SyncCard } from "./workspace/sync-card";

const THEMES: Array<{ value: Theme; label: string; icon: typeof Sun }> = [
  { value: "system", label: "Match my device", icon: Monitor },
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
];
const DENSITIES: Array<{ value: Density; label: string; hint: string }> = [
  { value: "comfortable", label: "Comfortable", hint: "More space, with a preview line" },
  { value: "compact", label: "Compact", hint: "More messages on screen" },
];

type SectionId = "general" | "signatures" | "appearance" | "notifications" | "tracking" | "rules" | "privacy" | "password" | "delegation" | "app-passwords" | "passkeys" | "mail-apps" | "sync" | "move-mail";

type SectionInfo = { id: SectionId; label: string; icon: typeof Sun };

/**
 * Sections where every change is saved at once, not by "Save settings".
 * (General and Appearance hold a few such preferences too, next to form fields.)
 */
const INSTANT_SECTIONS: ReadonlySet<SectionId> = new Set(["notifications", "privacy", "password", "delegation", "app-passwords", "passkeys"]);

export function SettingsDialog({
  open,
  session,
  onClose,
  onSaved,
  onOpenMailRules,
  aiAvailable = false,
  onTrustedChanged,
  onOpenSignatures,
}: {
  open: boolean;
  session: SessionInfo;
  onClose: () => void;
  onSaved: (settings: Settings) => void;
  onOpenMailRules?: (tab: MailRulesTab) => void;
  aiAvailable?: boolean;
  onTrustedChanged?: (list: string[]) => void;
  onOpenSignatures?: () => void;
}) {
  // Remounting on open resets the form to what is saved, so abandoned edits do not linger.
  return open ? (
    <SettingsForm session={session} onClose={onClose} onSaved={onSaved} onOpenMailRules={onOpenMailRules} aiAvailable={aiAvailable} onTrustedChanged={onTrustedChanged} onOpenSignatures={onOpenSignatures} />
  ) : null;
}

/** signatures: what is set up now, and the way into the signatures editor. */
function SignaturesCard({ onOpen }: { onOpen?: () => void }) {
  const { book } = useSignatureBook();
  const items = book?.items ?? [];
  const forNew = items.find((s) => s.id === book?.defaults.newMessages);
  const forReplies = items.find((s) => s.id === book?.defaults.replies);
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-line px-4 py-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-brand-tint text-brand-text">
        <PenLine className="size-4" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Signatures</p>
        <p className="truncate text-xs text-muted">
          {items.length === 0
            ? "None yet. Design one with your logo, photo and links."
            : `${items.length} saved · New messages: ${forNew?.name ?? "none"} · Replies: ${forReplies?.name ?? "none"}`}
        </p>
      </div>
      {onOpen && (
        <Button onClick={onOpen} className="h-9">
          {items.length === 0 ? "Create a signature" : "Edit signatures"}
        </Button>
      )}
    </div>
  );
}

/** A section's heading and its one-line summary, with any longer note behind an "i". */
function SectionHeader({ id, title, children, info }: { id: string; title: string; children?: React.ReactNode; info?: string }) {
  return (
    <div>
      <h3 id={id} className="heading text-base">
        {title}
      </h3>
      {children && (
        <p className="prose-body mt-0.5 text-sm text-muted">
          {children}
          {info && (
            <>
              {" "}
              <InfoTip label={`More about ${title.toLowerCase()}`}>{info}</InfoTip>
            </>
          )}
        </p>
      )}
    </div>
  );
}

function SettingsForm({
  session,
  onClose,
  onSaved,
  onOpenMailRules,
  aiAvailable,
  onTrustedChanged,
  onOpenSignatures,
}: {
  session: SessionInfo;
  onClose: () => void;
  onSaved: (settings: Settings) => void;
  onOpenMailRules?: (tab: MailRulesTab) => void;
  aiAvailable: boolean;
  onTrustedChanged?: (list: string[]) => void;
  onOpenSignatures?: () => void;
}) {
  const [form, setForm] = useState<Settings>(session.settings);
  const [trusted, setTrusted] = useState<string[]>(session.settings.trustedImageSenders ?? []);
  const allowed = session.trackingAllowed;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const set = (patch: Partial<Settings>) => setForm((f) => ({ ...f, ...patch }));

  // migration-backup-release: "Move my mail here" is listed only when the organisation allows it (the card asks the same).
  const moves = useSWR<{ allowed?: boolean }>("/mailapi/migration", fetcher, { revalidateOnFocus: false });

  const groups: Array<{ label: string; items: SectionInfo[] }> = [
    {
      label: "Mail",
      items: [
        { id: "general", label: "General", icon: UserRound },
        { id: "signatures", label: "Signatures", icon: PenLine },
        { id: "appearance", label: "Appearance", icon: Palette },
        { id: "notifications", label: "Notifications", icon: Bell },
        ...(allowed && (allowed.opens || allowed.clicks) ? [{ id: "tracking" as const, label: "Tracking", icon: MousePointerClick }] : []),
        ...(onOpenMailRules ? [{ id: "rules" as const, label: "Filters and automatic reply", icon: Filter }] : []),
      ],
    },
    {
      label: "Security and sharing",
      items: [
        { id: "privacy", label: "Privacy and blocking", icon: ShieldCheck },
        { id: "password", label: "Password", icon: LockKeyhole },
        { id: "delegation", label: "Delegation", icon: Users },
        { id: "app-passwords", label: "App passwords", icon: KeyRound },
        { id: "passkeys", label: "Passkeys", icon: Fingerprint },
      ],
    },
    {
      label: "Other apps",
      items: [
        { id: "mail-apps", label: "Mail apps", icon: Smartphone },
        { id: "sync", label: "Calendar and contacts", icon: CalendarSync },
        ...(moves.data?.allowed ? [{ id: "move-mail" as const, label: "Move my mail here", icon: ArrowDownToLine }] : []),
      ],
    },
  ];
  const sections = groups.flatMap((g) => g.items);

  const [current, setCurrent] = useState<SectionId>("general");
  // Phones show the list of sections first, then one section with a way back.
  const [phoneView, setPhoneView] = useState<"list" | "section">("list");
  const navRefs = useRef<Partial<Record<SectionId, HTMLButtonElement | null>>>({});
  const baseId = useId();
  const idFor = (id: SectionId, part: "nav" | "panel" | "title") => `${baseId}-${id}-${part}`;

  const saved = session.settings;
  const dirty: Record<SectionId, boolean> = {
    general: form.displayName !== saved.displayName || (form.undoSendSeconds ?? DEFAULT_UNDO_SEND_DELAY) !== (saved.undoSendSeconds ?? DEFAULT_UNDO_SEND_DELAY),
    appearance: form.theme !== saved.theme || form.density !== saved.density,
    tracking: !!form.trackingDefault?.opens !== !!saved.trackingDefault?.opens || !!form.trackingDefault?.clicks !== !!saved.trackingDefault?.clicks,
    signatures: false,
    notifications: false,
    rules: false,
    privacy: false,
    password: false,
    delegation: false,
    "app-passwords": false,
    passkeys: false,
    "mail-apps": false,
    sync: false,
    "move-mail": false,
  };
  const anyDirty = Object.values(dirty).some(Boolean);

  // Below md the list and the section take turns, so focus follows to whichever is shown.
  const phone = () => window.matchMedia("(max-width: 767.98px)").matches;
  const show = (id: SectionId, focus = false) => {
    setCurrent(id);
    setPhoneView("section");
    if (phone()) window.setTimeout(() => document.getElementById(idFor(id, "panel"))?.focus(), 0);
    else if (focus) navRefs.current[id]?.focus();
  };
  const backToList = () => {
    setPhoneView("list");
    window.setTimeout(() => navRefs.current[current]?.focus(), 0);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api<Settings>("/mailapi/settings", { method: "PUT", body: form });
      onSaved(result);
      onClose();
    } catch (err) {
      const problem = err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again.");
      setError(problem);
      // Show the section holding the field the server named, so the message is seen.
      const fields = Object.keys(problem.fields);
      if (fields.some((f) => f === "displayName" || f === "undoSendSeconds")) show("general");
      else if (fields.some((f) => f === "theme" || f === "density")) show("appearance");
      else if (fields.some((f) => f.startsWith("tracking"))) show("tracking");
    } finally {
      setBusy(false);
    }
  }

  const panel = (id: SectionId, children: React.ReactNode) => (
    <section
      key={id}
      id={idFor(id, "panel")}
      aria-labelledby={idFor(id, "title")}
      hidden={current !== id}
      tabIndex={-1}
      className={cx("grid content-start gap-5 px-5 py-5 outline-none sm:px-6", phoneView === "list" && "max-md:hidden")}
    >
      <button type="button" onClick={backToList} className="-ml-2 inline-flex w-fit items-center gap-1 rounded-full px-2 py-1 text-sm font-medium text-muted hover:bg-blush hover:text-ink md:hidden">
        <ChevronLeft className="size-4" aria-hidden /> All settings
      </button>
      {children}
    </section>
  );

  const header = (id: SectionId, title: string, line?: React.ReactNode, info?: string) => (
    <SectionHeader id={idFor(id, "title")} title={title} info={info}>
      {line}
    </SectionHeader>
  );

  const footerNote = error && Object.keys(error.fields).length === 0 ? (
    <InlineError>{error.message}</InlineError>
  ) : anyDirty ? (
    <span role="status" className="inline-flex items-center gap-2 text-sm font-medium text-ink">
      <span className="size-2 rounded-full bg-brand" aria-hidden />
      Unsaved changes
    </span>
  ) : INSTANT_SECTIONS.has(current) ? (
    <span className="text-xs text-muted max-sm:hidden">Changes in this section are saved straight away.</span>
  ) : null;

  return (
    <Modal
      open
      wide="lg"
      fill
      onClose={onClose}
      title="Settings"
      footer={
        <>
          <div className="mr-auto min-w-0">{footerNote}</div>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="settings-form" busy={busy}>
            Save settings
          </Button>
        </>
      }
    >
      <nav
        aria-label="Settings sections"
        className={cx("pane-scroll w-full shrink-0 border-line px-3 py-3 md:w-60 md:border-r", phoneView === "section" && "max-md:hidden")}
        onKeyDown={(event) => {
          const at = sections.findIndex((s) => s.id === current);
          const moves: Record<string, number> = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: sections.length - 1 };
          if (!(event.key in moves)) return;
          event.preventDefault();
          const next = sections[(moves[event.key]! + sections.length) % sections.length]!;
          setCurrent(next.id);
          navRefs.current[next.id]?.focus();
        }}
      >
        {groups.map((group, gi) => (
          <div key={group.label} className={cx(gi > 0 && "mt-3")}>
            <p id={`${baseId}-group-${gi}`} className="label px-3 pb-1 text-[0.65rem] text-muted">
              {group.label}
            </p>
            <ul aria-labelledby={`${baseId}-group-${gi}`} className="grid gap-0.5">
              {group.items.map((s) => {
                const active = s.id === current;
                return (
                  <li key={s.id}>
                    <button
                      ref={(el) => {
                        navRefs.current[s.id] = el;
                      }}
                      type="button"
                      id={idFor(s.id, "nav")}
                      aria-current={active ? "true" : undefined}
                      aria-controls={idFor(s.id, "panel")}
                      tabIndex={active ? 0 : -1}
                      data-autofocus={active ? "" : undefined}
                      onClick={() => show(s.id)}
                      className={cx(
                        "flex w-full items-center gap-2.5 rounded-xl px-3 py-1.5 text-left text-sm leading-5 transition-colors max-md:py-2.5",
                        active ? "bg-brand-tint font-semibold text-brand-text" : "text-ink hover:bg-blush",
                      )}
                    >
                      <s.icon className={cx("size-4 shrink-0", active ? "text-brand-text" : "text-muted")} aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{s.label}</span>
                      {dirty[s.id] && (
                        <span className="size-2 shrink-0 rounded-full bg-brand" title="Unsaved changes">
                          <span className="sr-only">, unsaved changes</span>
                        </span>
                      )}
                      <ChevronRight className="size-4 shrink-0 text-muted md:hidden" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className={cx("pane-scroll min-w-0 flex-1", phoneView === "list" && "max-md:hidden")}>
        {/* The sections that belong to "Save settings". The others sit outside this form: each change there is saved on its own and must not submit it. */}
        <form id="settings-form" onSubmit={submit} className="contents">
          {panel(
            "general",
            <>
              {header("general", "General")}
              <Field label="Your name" hint={`Shown next to ${session.address} when you write.`} error={error?.fields.displayName}>
                {(p) => <input {...p} value={form.displayName} maxLength={100} autoComplete="name" onChange={(e) => set({ displayName: e.target.value })} className={inputClass} />}
              </Field>
              <Field label="Undo send" hint="How long a message waits before it goes." info="You can still stop it and make changes in that time. It is sent even if you close the page." error={error?.fields.undoSendSeconds}>
                {(p) => (
                  <select
                    {...p}
                    value={form.undoSendSeconds ?? DEFAULT_UNDO_SEND_DELAY}
                    onChange={(e) => set({ undoSendSeconds: Number(e.target.value) as UndoSendDelay })}
                    className={cx(inputClass, "sm:w-60")}
                  >
                    {UNDO_SEND_DELAYS.map((d) => (
                      <option key={d} value={d}>
                        {d === 0 ? "Off: send straight away" : `${d} seconds`}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <div className="grid gap-2">
                <p className="text-sm font-semibold">
                  Keyboard and writing <span className="font-normal text-muted">· saved straight away</span>
                </p>
                <KeyboardPrefs aiAvailable={aiAvailable} />
              </div>
            </>,
          )}

          {panel(
            "appearance",
            <>
              {header("appearance", "Appearance")}
              <fieldset className="grid gap-1.5">
                <legend className="mb-1.5 text-sm font-semibold">Theme</legend>
                <div className="grid gap-2 sm:grid-cols-3">
                  {THEMES.map((t) => (
                    <label key={t.value} className={choiceClass(form.theme === t.value)}>
                      <input type="radio" name="theme" value={t.value} checked={form.theme === t.value} onChange={() => set({ theme: t.value })} className="sr-only" />
                      <t.icon className="size-4" aria-hidden />
                      {t.label}
                    </label>
                  ))}
                </div>
                <InlineError>{error?.fields.theme}</InlineError>
              </fieldset>
              <fieldset className="grid gap-1.5">
                <legend className="mb-1.5 text-sm font-semibold">Message list</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {DENSITIES.map((d) => (
                    <label key={d.value} className={cx(choiceClass(form.density === d.value), "grid gap-0.5 font-normal")}>
                      <input type="radio" name="density" value={d.value} checked={form.density === d.value} onChange={() => set({ density: d.value })} className="sr-only" />
                      <span className="font-semibold">{d.label}</span>
                      <span className="text-xs text-muted">{d.hint}</span>
                    </label>
                  ))}
                </div>
                <InlineError>{error?.fields.density}</InlineError>
              </fieldset>
              <LayoutPrefs />
            </>,
          )}

          {allowed &&
            (allowed.opens || allowed.clicks) &&
            panel(
              "tracking",
              <>
                {header("tracking", "Tracking for new messages", "Off unless you tick it here or in each message.", "Recipients are not told, and many mail apps block or fake opens.")}
                <fieldset className="grid gap-2.5">
                  <legend className="sr-only">Track by default</legend>
                  {allowed.opens && (
                    <label className="flex items-center gap-2.5 text-sm">
                      <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={!!form.trackingDefault?.opens} onChange={(e) => set({ trackingDefault: { opens: e.target.checked, clicks: !!form.trackingDefault?.clicks } })} />
                      Track opens
                    </label>
                  )}
                  {allowed.clicks && (
                    <label className="flex items-center gap-2.5 text-sm">
                      <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={!!form.trackingDefault?.clicks} onChange={(e) => set({ trackingDefault: { opens: !!form.trackingDefault?.opens, clicks: e.target.checked } })} />
                      Track link clicks
                    </label>
                  )}
                </fieldset>
              </>,
            )}
        </form>

        {panel(
          "signatures",
          <>
            {header("signatures", "Signatures", "Added to the end of new messages and replies.")}
            <SignaturesCard onOpen={onOpenSignatures} />
          </>,
        )}

        {panel(
          "notifications",
          <>
            {header("notifications", "Notifications", "Shown while Rexo is open in this browser.")}
            <NotifyPrefs />
          </>,
        )}

        {onOpenMailRules &&
          panel(
            "rules",
            <>
              {header("rules", "Filters and automatic reply", "Both open in their own window.")}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid content-start gap-3 rounded-2xl border border-line p-4">
                  <div>
                    <p className="text-sm font-semibold">Automatic reply</p>
                    <p className="text-xs text-muted">Answer mail for you while you are away.</p>
                  </div>
                  <Button onClick={() => onOpenMailRules("vacation")} className="w-fit">
                    <Plane className="size-4" aria-hidden /> Automatic reply
                  </Button>
                </div>
                <div className="grid content-start gap-3 rounded-2xl border border-line p-4">
                  <div>
                    <p className="text-sm font-semibold">Filters</p>
                    <p className="text-xs text-muted">Sort, label or forward mail as it arrives.</p>
                  </div>
                  <Button onClick={() => onOpenMailRules("filters")} className="w-fit">
                    <Filter className="size-4" aria-hidden /> Filters
                  </Button>
                </div>
              </div>
            </>,
          )}

        {panel(
          "privacy",
          <>
            {header("privacy", "Privacy and blocking")}
            {/* encrypted-storage */}
            <EncryptionSection address={session.address} />
            <PrivacyPrefs
              trusted={trusted}
              onTrustedChanged={(list) => {
                setTrusted(list);
                onTrustedChanged?.(list);
              }}
            />
          </>,
        )}

        {panel(
          "password",
          <>
            {header("password", "Password", `Change the password you sign in to ${session.address} with.`)}
            <PasswordSection />
          </>,
        )}

        {panel(
          "delegation",
          <>
            {header(
              "delegation",
              "Delegation",
              <>Let a colleague read {session.address} or send for it.</>,
              "For example while you are away. They use their own password, and you can change or remove their access at any time.",
            )}
            <DelegationSection />
          </>,
        )}

        {panel(
          "app-passwords",
          <>
            {header(
              "app-passwords",
              "App passwords",
              "Give each mail app its own password.",
              "Use one instead of the password you use here. If a device is lost, remove its app password and nothing else changes.",
            )}
            <AppPasswordsSection />
          </>,
        )}

        {panel(
          "passkeys",
          <>
            {header(
              "passkeys",
              "Passkeys",
              "After your password, sign in with your fingerprint, face or device PIN.",
              "A stolen password alone then cannot open your mail here. Add one on each phone or computer you use.",
            )}
            <PasskeysSection />
          </>,
        )}

        {panel(
          "mail-apps",
          <>
            {header("mail-apps", "Set up a mail app", "Add this mailbox to your phone, Thunderbird, Apple Mail or Outlook with these details.")}
            <MailAppDetails session={session} onShowAppPasswords={() => show("app-passwords", true)} />
          </>,
        )}

        {panel(
          "sync",
          <>
            {/* The card brings its own heading. */}
            <span id={idFor("sync", "title")} className="sr-only">
              Calendar and contacts
            </span>
            <SyncCard session={session} plain />
          </>,
        )}

        {moves.data?.allowed &&
          panel(
            "move-mail",
            <>
              <span id={idFor("move-mail", "title")} className="sr-only">
                Move my mail here
              </span>
              <MoveMailCard />
            </>,
          )}
      </div>
    </Modal>
  );
}

function CopyValue({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2 py-1.5">
      <dt className="w-24 shrink-0 text-xs text-muted">{label}</dt>
      <dd className="min-w-0 flex-1 truncate font-mono text-[0.8rem]">{value}</dd>
      <button
        type="button"
        aria-label={`Copy ${label.toLowerCase()}`}
        title={copied ? "Copied" : "Copy"}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          });
        }}
        className="grid size-7 shrink-0 place-items-center rounded-lg text-muted hover:bg-blush hover:text-ink"
      >
        {copied ? <Check className="size-3.5 text-pass" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      </button>
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied" : ""}
      </span>
    </div>
  );
}

/** The settings another mail app (a phone, Thunderbird, Apple Mail, Outlook) needs for this mailbox. */
function MailAppDetails({ session, onShowAppPasswords }: { session: SessionInfo; onShowAppPasswords: () => void }) {
  const { host, imapPort, smtpPort, smtpStartTlsPort } = session.mailApp;
  if (!host) {
    return <p className="text-sm text-muted">The server&apos;s public name is not set, so the details cannot be shown here. Ask your administrator for them.</p>;
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="rounded-xl border border-line bg-blush/60 px-3 py-2">
        <p className="label pb-1 pt-0.5 text-[0.65rem] text-muted">Incoming mail (IMAP)</p>
        <dl className="divide-y divide-line">
          <CopyValue label="Server" value={host} />
          <CopyValue label="Port" value={String(imapPort)} />
          <CopyValue label="Security" value="SSL/TLS" />
        </dl>
      </div>
      <div className="rounded-xl border border-line bg-blush/60 px-3 py-2">
        <p className="label pb-1 pt-0.5 text-[0.65rem] text-muted">Outgoing mail (SMTP)</p>
        <dl className="divide-y divide-line">
          <CopyValue label="Server" value={host} />
          <CopyValue label="Port" value={String(smtpPort)} />
          <CopyValue label="Security" value="SSL/TLS" />
        </dl>
      </div>
      <div className="rounded-xl border border-line bg-blush/60 px-3 py-2 sm:col-span-2">
        <p className="label pb-1 pt-0.5 text-[0.65rem] text-muted">Sign-in, for both</p>
        <dl className="divide-y divide-line">
          <CopyValue label="Username" value={session.address} />
          <div className="flex items-center gap-2 py-1.5">
            <dt className="w-24 shrink-0 text-xs text-muted">Password</dt>
            <dd className="text-sm">
              An{" "}
              <button type="button" onClick={onShowAppPasswords} className="font-semibold text-brand-text underline-offset-2 hover:underline">
                app password
              </button>
              , or your own password if your organisation allows it
            </dd>
          </div>
        </dl>
      </div>
      <p className="prose-body text-xs text-muted sm:col-span-2">
        If the app cannot use port {smtpPort} for outgoing mail, use port {smtpStartTlsPort} with STARTTLS instead.
      </p>
    </div>
  );
}
