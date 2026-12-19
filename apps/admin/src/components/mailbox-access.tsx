"use client";

import { Check, Printer, UserRound } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Mailbox, MailboxUpdateInput } from "@/lib/api/types";
import { useAction } from "@/lib/hooks";
import { ACCESS_PRESETS, type AccessPresetId, type AccessSwitches, accessChangeMessage, currentPreset } from "@/lib/mailbox-access";
import { useToast } from "./toast";
import { cx, FormError, Notice, Switch } from "./ui";

const PRESET_ICONS: Record<AccessPresetId, typeof UserRound> = { full: UserRound, smtpOnly: Printer };

/**
 * The Access tab of a mailbox: a preset for the common cases, then each
 * switch on its own. Every change is saved at once.
 */
export function MailboxAccessPanel({ mailbox, onChanged }: { mailbox: Mailbox; onChanged: (mailbox: Mailbox) => void }) {
  const toast = useToast();
  const update = useAction(api.mailboxes.update);
  const [busy, setBusy] = useState<string | null>(null);
  const preset = currentPreset(mailbox);

  const change = async (key: string, patch: MailboxUpdateInput, message: string) => {
    setBusy(key);
    const result = await update.run(mailbox.id, patch);
    setBusy(null);
    if (result.ok) {
      onChanged(result.value);
      toast(message);
    }
  };

  const toggle = (key: keyof AccessSwitches) => (on: boolean) => void change(key, { [key]: on }, accessChangeMessage(mailbox.address, key, on));

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="access-presets" className="flex flex-col gap-2.5">
        <h3 id="access-presets" className="label text-[0.6875rem] text-muted">
          Quick setup
        </h3>
        <div role="radiogroup" aria-labelledby="access-presets" className="grid gap-2.5 sm:grid-cols-2">
          {ACCESS_PRESETS.map((p) => {
            const Icon = PRESET_ICONS[p.id];
            const selected = preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={busy !== null}
                onClick={() => {
                  if (!selected) void change(`preset:${p.id}`, p.apply(mailbox), `${p.label} is set for ${mailbox.address}.`);
                }}
                className={cx(
                  "flex items-start gap-3 rounded-2xl border p-3.5 text-left transition-colors disabled:cursor-wait",
                  selected ? "border-brand bg-brand-tint" : "border-line-strong hover:border-brand/60 hover:bg-blush",
                )}
              >
                <span className={cx("grid size-9 shrink-0 place-items-center rounded-xl", selected ? "bg-brand text-white" : "bg-blush text-brand-text")}>
                  <Icon className="size-[18px]" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-sm font-semibold">
                    {p.label}
                    {selected ? <Check className="size-4 text-brand-text" aria-hidden /> : null}
                  </span>
                  <span className="mt-0.5 block text-[0.8125rem] text-muted">{p.description}</span>
                </span>
              </button>
            );
          })}
        </div>
        <p className="text-xs text-muted" aria-live="polite">
          {preset === "smtpOnly"
            ? "Only sending from apps is on. Receiving mail is up to you, below."
            : preset === null
              ? "Custom: the switches below are set one by one."
              : "Everything is on."}
        </p>
      </section>

      <section aria-labelledby="access-sign-in" className="flex flex-col gap-4">
        <h3 id="access-sign-in" className="label text-[0.6875rem] text-muted">
          Sign-in
        </h3>
        <Switch
          label="Webmail"
          description="Sign in to webmail in a browser."
          info="Webmail's calendar and contacts follow this switch too, as does campaign access that signs in with this mailbox."
          checked={mailbox.loginWebmail}
          busy={busy === "loginWebmail"}
          disabled={busy !== null}
          onChange={toggle("loginWebmail")}
        />
        <Switch
          label="Mail apps (IMAP)"
          description="Read mail in apps such as Outlook, Apple Mail or Thunderbird."
          info="Also covers filter apps over ManageSieve. Calendar and contacts apps can sign in while webmail or this switch is on."
          checked={mailbox.loginImap}
          busy={busy === "loginImap"}
          disabled={busy !== null}
          onChange={toggle("loginImap")}
        />
        <Switch
          label="Sending from apps (SMTP)"
          description="Send through this server from mail apps, printers and scripts."
          info="Sign-in on ports 465 and 587. Webmail sends on its own, so turning this off does not affect webmail."
          checked={mailbox.loginSmtp}
          busy={busy === "loginSmtp"}
          disabled={busy !== null}
          onChange={toggle("loginSmtp")}
        />
      </section>

      <section aria-labelledby="access-mail" className="flex flex-col gap-4">
        <h3 id="access-mail" className="label text-[0.6875rem] text-muted">
          Mail
        </h3>
        <Switch
          label="Receive mail"
          description="Off refuses incoming mail while the sender is still connected."
          info="Senders get “550 5.2.1 Mailbox is not accepting mail” at once, so nothing is accepted and lost. An alias still delivers to its other destinations, and is refused only when none of them takes mail."
          checked={mailbox.canReceive}
          busy={busy === "canReceive"}
          disabled={busy !== null}
          onChange={toggle("canReceive")}
        />
        <Switch
          label="Can send mail"
          description="Off stops sending, for example after a stolen password."
          info="Receiving still works. Sending is also blocked until the domain is verified."
          checked={mailbox.canSend}
          busy={busy === "canSend"}
          disabled={busy !== null}
          onChange={toggle("canSend")}
        />
      </section>

      {!mailbox.canReceive ? (
        <Notice tone="warn" title="Incoming mail is refused">
          Anyone who writes to {mailbox.address} gets an error back straight away. Mail already in the mailbox stays.
        </Notice>
      ) : null}
      {!mailbox.loginWebmail && !mailbox.loginImap && !mailbox.loginSmtp ? (
        <Notice tone="warn" title="Nobody can sign in">
          {mailbox.canReceive ? "Mail still arrives. " : ""}Turn a sign-in switch on, or choose a preset.
        </Notice>
      ) : null}
      <FormError error={update.error} />
    </div>
  );
}
