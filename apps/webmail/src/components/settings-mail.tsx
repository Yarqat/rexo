"use client";

import { Ban, BellOff, Columns2, ImageIcon, PanelBottom, Rows3, X } from "lucide-react";
import { useId, useState } from "react";
import useSWR from "swr";
import { ApiError, fetcher, messageOf } from "@/lib/client/api";
import { trustImages, unblock, unmute } from "@/lib/client/mail-api";
import type { BlockEntry, MuteEntry } from "@/lib/client/mail-types";
import type { NotifyMode } from "@/lib/client/notify";
import { setPrefs, usePrefs, type ReadingPane } from "@/lib/client/prefs";
import { cx, IconButton, InfoTip, InlineError, inputClass } from "./ui";

/*
 * Preferences kept in this browser. Each change is saved straight away, so
 * none of these are part of the settings form or its "Save settings".
 */

const PANES: Array<{ value: ReadingPane; label: string; icon: typeof Columns2 }> = [
  { value: "right", label: "Beside the list", icon: Columns2 },
  { value: "bottom", label: "Below the list", icon: PanelBottom },
  { value: "off", label: "Full width", icon: Rows3 },
];

export const choiceClass = (on: boolean) =>
  cx(
    "flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2.5 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand",
    on ? "border-brand bg-brand-tint font-semibold" : "border-line-strong hover:bg-blush",
  );

function Toggle({ label, hint, info, checked, onChange }: { label: string; hint?: string; info?: string; checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className="flex items-start gap-3 text-sm">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={hint ? `${id}-hint` : undefined} className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]" />
      <div className="min-w-0">
        <div className="flex items-center gap-1">
          <label htmlFor={id} className="cursor-pointer font-medium">
            {label}
          </label>
          {info && (
            <InfoTip label={`More about ${label.toLowerCase()}`} className="-my-1">
              {info}
            </InfoTip>
          )}
        </div>
        {hint && (
          <p id={`${id}-hint`} className="text-xs text-muted">
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}

/** Where messages open and how dates show. */
export function LayoutPrefs() {
  const prefs = usePrefs();
  return (
    <>
      <fieldset className="grid gap-1.5">
        <legend className="mb-1.5 text-sm font-semibold">Where messages open</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {PANES.map((p) => (
            <label key={p.value} className={choiceClass(prefs.readingPane === p.value)}>
              <input type="radio" name="reading-pane" checked={prefs.readingPane === p.value} onChange={() => setPrefs({ readingPane: p.value })} className="sr-only" />
              <p.icon className="size-4" aria-hidden />
              {p.label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="grid gap-1.5">
        <legend className="mb-1.5 text-sm font-semibold">Dates in the list</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          <label className={choiceClass(prefs.dateFormat === "relative")}>
            <input type="radio" name="date-format" checked={prefs.dateFormat === "relative"} onChange={() => setPrefs({ dateFormat: "relative" })} className="sr-only" />
            Short: 14:02, 3 Dec
          </label>
          <label className={choiceClass(prefs.dateFormat === "absolute")}>
            <input type="radio" name="date-format" checked={prefs.dateFormat === "absolute"} onChange={() => setPrefs({ dateFormat: "absolute" })} className="sr-only" />
            Full date and time
          </label>
        </div>
      </fieldset>
    </>
  );
}

/** Single-key shortcuts and, when the server offers it, the writing assistant. */
export function KeyboardPrefs({ aiAvailable }: { aiAvailable: boolean }) {
  const prefs = usePrefs();
  return (
    <div className="grid gap-3">
      <Toggle
        label="Single-key shortcuts"
        hint="E archives, J and K move, and so on. Ctrl+K always works."
        info="Turn this off if you use speech input or press keys by accident."
        checked={prefs.singleKeyShortcuts}
        onChange={(v) => setPrefs({ singleKeyShortcuts: v })}
      />
      {aiAvailable && (
        <Toggle
          label="Writing assistant in compose"
          hint="Text is sent only when you ask it to write."
          info="Off until you turn it on. It goes to the assistant your administrator chose."
          checked={prefs.aiOn}
          onChange={(v) => setPrefs({ aiOn: v })}
        />
      )}
    </div>
  );
}

/** Browser notifications while webmail is open. */
export function NotifyPrefs() {
  const prefs = usePrefs();
  const [vipText, setVipText] = useState(prefs.notify.vips.join(", "));
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(() => (typeof Notification === "undefined" ? "unsupported" : Notification.permission));
  const notify = (patch: Partial<typeof prefs.notify>) => setPrefs({ notify: { ...prefs.notify, ...patch } });

  return (
    <>
      <fieldset className="grid gap-2 sm:grid-cols-3">
        <legend className="mb-1.5 text-sm font-semibold">Notify me about</legend>
        {(
          [
            ["all", "All new mail"],
            ["vips", "Important people only"],
            ["off", "Off"],
          ] as Array<[NotifyMode, string]>
        ).map(([value, label]) => (
          <label key={value} className={choiceClass(prefs.notify.mode === value)}>
            <input
              type="radio"
              name="notify-mode"
              checked={prefs.notify.mode === value}
              onChange={async () => {
                notify({ mode: value });
                if (value !== "off" && typeof Notification !== "undefined" && Notification.permission === "default") setPermission(await Notification.requestPermission());
              }}
              className="sr-only"
            />
            {label}
          </label>
        ))}
      </fieldset>
      {permission === "denied" && prefs.notify.mode !== "off" && <InlineError>Your browser blocks notifications for this site. Allow them in the browser&apos;s site settings.</InlineError>}
      {permission === "unsupported" && <p className="text-xs text-muted">This browser cannot show notifications.</p>}
      {prefs.notify.mode === "vips" && (
        <label className="grid gap-1.5 text-sm">
          <span className="font-medium">Important people</span>
          <input
            value={vipText}
            onChange={(e) => setVipText(e.target.value)}
            onBlur={() => notify({ vips: vipText.split(/[,\s]+/).map((v) => v.trim()).filter(Boolean) })}
            placeholder="priya@example.com, @example.org"
            className={inputClass}
          />
          <span className="text-xs text-muted">Addresses, or @domain for everyone there. Starred messages always count.</span>
        </label>
      )}
      {prefs.notify.mode !== "off" && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">Quiet hours</span>
          <input type="time" aria-label="Quiet from" value={prefs.notify.quietStart} onChange={(e) => notify({ quietStart: e.target.value })} className={cx(inputClass, "h-9 w-32")} />
          <span className="text-muted">to</span>
          <input type="time" aria-label="Quiet until" value={prefs.notify.quietEnd} onChange={(e) => notify({ quietEnd: e.target.value })} className={cx(inputClass, "h-9 w-32")} />
        </div>
      )}
    </>
  );
}

/** Senders whose images always load, muted conversations and blocked senders. */
export function PrivacyPrefs({ trusted, onTrustedChanged }: { trusted: string[]; onTrustedChanged: (list: string[]) => void }) {
  const mutes = useSWR<{ items: MuteEntry[] }, ApiError>("/mailapi/mute", fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const blocks = useSWR<{ items: BlockEntry[] }, ApiError>("/mailapi/block", fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const [error, setError] = useState("");

  const remove = async (work: () => Promise<unknown>, after: () => void) => {
    setError("");
    try {
      await work();
      after();
    } catch (err) {
      setError(messageOf(err));
    }
  };

  const list = (items: Array<{ key: string; label: string; onRemove: () => void }>, empty: string, removeWord: string) =>
    items.length === 0 ? (
      <p className="text-xs text-muted">{empty}</p>
    ) : (
      <ul className="grid gap-1">
        {items.map((i) => (
          <li key={i.key} className="flex items-center gap-2 rounded-xl bg-blush px-3 py-1.5 text-sm">
            <span className="min-w-0 flex-1 truncate">{i.label}</span>
            <IconButton label={`${removeWord} ${i.label}`} className="!size-7" onClick={i.onRemove}>
              <X className="size-3.5" aria-hidden />
            </IconButton>
          </li>
        ))}
      </ul>
    );

  return (
    <>
      <div className="grid gap-2">
        <p className="flex items-center gap-2 text-sm font-medium">
          <ImageIcon className="size-4 text-muted" aria-hidden /> Always load images from
        </p>
        {list(
          trusted.map((t) => ({
            key: t,
            label: t,
            onRemove: () => void remove(() => trustImages({ remove: t }), () => onTrustedChanged(trusted.filter((x) => x !== t))),
          })),
          "No one yet. Choose “Always for this sender” on a message to add someone.",
          "Stop loading images from",
        )}
      </div>
      <div className="grid gap-2">
        <p className="flex items-center gap-2 text-sm font-medium">
          <BellOff className="size-4 text-muted" aria-hidden /> Muted conversations
        </p>
        {list(
          (mutes.data?.items ?? []).map((m) => ({ key: m.id, label: m.subject || m.messageId || "A conversation", onRemove: () => void remove(() => unmute(m.id), () => void mutes.mutate()) })),
          mutes.error ? "Muting is not available on this server yet." : "None. New replies to a muted conversation go straight to Archive, already read.",
          "Unmute",
        )}
      </div>
      <div className="grid gap-2">
        <p className="flex items-center gap-2 text-sm font-medium">
          <Ban className="size-4 text-muted" aria-hidden /> Blocked senders
        </p>
        {list(
          (blocks.data?.items ?? []).map((b) => ({ key: b.id, label: b.value, onRemove: () => void remove(() => unblock(b.id), () => void blocks.mutate()) })),
          blocks.error ? "Blocking is not available on this server yet." : "None. Mail from a blocked address or domain goes straight to Junk.",
          "Unblock",
        )}
      </div>
      <InlineError>{error}</InlineError>
    </>
  );
}
