"use client";

import { Check, Copy, Filter, Monitor, Moon, PenLine, Plane, Smartphone, Sun } from "lucide-react";
import { useState } from "react";
import { api, ApiError } from "@/lib/client/api";
import { useSignatureBook } from "@/lib/client/signatures";
import { DEFAULT_UNDO_SEND_DELAY, UNDO_SEND_DELAYS, type Density, type SessionInfo, type Settings, type Theme, type UndoSendDelay } from "@/lib/shared/types";
import { AppPasswordsSection } from "./identity/app-passwords";
import { PasskeysSection } from "./identity/passkeys";
import type { MailRulesTab } from "./mail-rules/mail-rules-dialog";
import { MoveMailCard } from "./migration/move-mail";
import { MailPrefsSections } from "./settings-mail";
import { Button, cx, Field, InlineError, inputClass, Modal } from "./ui";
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

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const saved = await api<Settings>("/mailapi/settings", { method: "PUT", body: form });
      onSaved(saved);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title="Settings"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="settings-form" busy={busy}>
            Save settings
          </Button>
        </>
      }
    >
      <form id="settings-form" onSubmit={submit} className="grid gap-7">
        <section className="grid gap-4" aria-labelledby="settings-you">
          <h3 id="settings-you" className="text-sm font-semibold">
            Your messages
          </h3>
          <Field label="Your name" hint={`Shown to people you write to, next to ${session.address}.`} error={error?.fields.displayName}>
            {(p) => <input {...p} value={form.displayName} maxLength={100} autoComplete="name" onChange={(e) => set({ displayName: e.target.value })} className={inputClass} />}
          </Field>
          <SignaturesCard onOpen={onOpenSignatures} />
          <Field
            label="Undo send"
            hint="How long a message waits before it goes, so you can still stop it and make changes. It is sent even if you close the page."
            error={error?.fields.undoSendSeconds}
          >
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
        </section>

        <section className="grid gap-4" aria-labelledby="settings-look">
          <h3 id="settings-look" className="text-sm font-semibold">
            Appearance
          </h3>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 text-sm font-semibold">Theme</legend>
            <div className="grid gap-2 sm:grid-cols-3">
              {THEMES.map((t) => (
                <label key={t.value} className={cx("flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand", form.theme === t.value ? "border-brand bg-brand-tint font-semibold" : "border-line-strong hover:bg-blush")}>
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
                <label key={d.value} className={cx("grid cursor-pointer gap-0.5 rounded-xl border px-3 py-2.5 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand", form.density === d.value ? "border-brand bg-brand-tint" : "border-line-strong hover:bg-blush")}>
                  <input type="radio" name="density" value={d.value} checked={form.density === d.value} onChange={() => set({ density: d.value })} className="sr-only" />
                  <span className="font-semibold">{d.label}</span>
                  <span className="text-xs text-muted">{d.hint}</span>
                </label>
              ))}
            </div>
            <InlineError>{error?.fields.density}</InlineError>
          </fieldset>
        </section>

        {allowed && (allowed.opens || allowed.clicks) && (
          <fieldset className="grid gap-2">
            <legend className="mb-1.5 text-sm font-semibold">Tracking for new messages</legend>
            <p className="-mt-1 text-xs text-muted">Off unless you tick it here or in each message. Recipients are not told, and many mail apps block or fake opens.</p>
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
        )}

        {error && Object.keys(error.fields).length === 0 && <InlineError>{error.message}</InlineError>}

        {onOpenMailRules && (
          <section className="grid gap-3" aria-labelledby="settings-rules">
            <h3 id="settings-rules" className="text-sm font-semibold">
              Filters and automatic reply
            </h3>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => onOpenMailRules("vacation")}>
                <Plane className="size-4" aria-hidden /> Automatic reply
              </Button>
              <Button onClick={() => onOpenMailRules("filters")}>
                <Filter className="size-4" aria-hidden /> Filters
              </Button>
            </div>
          </section>
        )}

        <MailAppCard session={session} />
        <SyncCard session={session} />

        {/* migration-backup-release: shown only when the organisation allows it. */}
        <MoveMailCard />
      </form>

      {/* Outside the form: each change here is saved on its own, straight away, and must not submit the settings. */}
      <div className="mt-7 grid gap-7 border-t border-line pt-6">
        <MailPrefsSections
          trusted={trusted}
          aiAvailable={aiAvailable}
          onTrustedChanged={(list) => {
            setTrusted(list);
            onTrustedChanged?.(list);
          }}
        />
        <DelegationSection address={session.address} />
        <AppPasswordsSection />
        <PasskeysSection />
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
function MailAppCard({ session }: { session: SessionInfo }) {
  const { host, imapPort, smtpPort, smtpStartTlsPort } = session.mailApp;
  return (
    <section aria-labelledby="settings-mail-app" className="rounded-2xl border border-line bg-blush/60 p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-sky-tint text-sky">
          <Smartphone className="size-5" aria-hidden />
        </span>
        <div>
          <h3 id="settings-mail-app" className="heading text-base">
            Set up a mail app
          </h3>
          <p className="prose-body mt-0.5 text-sm text-muted">
            To read this mailbox on your phone or in an app like Thunderbird, Apple Mail or Outlook, add an account there with these details.
          </p>
        </div>
      </div>
      {!host ? (
        <p className="mt-3 text-sm text-muted">The server&apos;s public name is not set, so the details cannot be shown here. Ask your administrator for them.</p>
      ) : (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-line bg-surface px-3 py-2">
            <p className="label pb-1 pt-0.5 text-[0.65rem] text-muted">Incoming mail (IMAP)</p>
            <dl className="divide-y divide-line">
              <CopyValue label="Server" value={host} />
              <CopyValue label="Port" value={String(imapPort)} />
              <CopyValue label="Security" value="SSL/TLS" />
            </dl>
          </div>
          <div className="rounded-xl border border-line bg-surface px-3 py-2">
            <p className="label pb-1 pt-0.5 text-[0.65rem] text-muted">Outgoing mail (SMTP)</p>
            <dl className="divide-y divide-line">
              <CopyValue label="Server" value={host} />
              <CopyValue label="Port" value={String(smtpPort)} />
              <CopyValue label="Security" value="SSL/TLS" />
            </dl>
          </div>
          <div className="rounded-xl border border-line bg-surface px-3 py-2 sm:col-span-2">
            <p className="label pb-1 pt-0.5 text-[0.65rem] text-muted">Sign-in, for both</p>
            <dl className="divide-y divide-line">
              <CopyValue label="Username" value={session.address} />
              <div className="flex items-center gap-2 py-1.5">
                <dt className="w-24 shrink-0 text-xs text-muted">Password</dt>
                <dd className="text-sm">An app password from below, or your own password if your organisation allows it</dd>
              </div>
            </dl>
          </div>
          <p className="prose-body text-xs text-muted sm:col-span-2">
            If the app cannot use port {smtpPort} for outgoing mail, use port {smtpStartTlsPort} with STARTTLS instead.
          </p>
        </div>
      )}
    </section>
  );
}
