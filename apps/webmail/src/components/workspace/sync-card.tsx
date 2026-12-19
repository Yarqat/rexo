"use client";

import { CalendarSync, Check, ChevronDown, Copy } from "lucide-react";
import { useState } from "react";
import type { SessionInfo } from "@/lib/shared/types";
import { cx } from "../ui";

function CopyRow({ label, value }: { label: string; value: string }) {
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

function Steps({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <details className="group rounded-xl border border-line bg-surface px-3 py-2">
      <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
        <span className="flex-1">{title}</span>
        <ChevronDown className="size-4 text-muted transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <ol className="prose-body mt-2 grid list-decimal gap-1 pl-5 text-sm text-muted">{children}</ol>
    </details>
  );
}

/**
 * What a phone or desktop app needs to sync this mailbox's calendars and
 * contacts, with short steps for the common apps.
 */
export function SyncCard({ session, plain = false }: { session: SessionInfo; plain?: boolean }) {
  const host = session.mailApp.host;
  const url = `https://${host}/dav/`;
  const b = (text: string) => <strong className="font-semibold text-ink">{text}</strong>;
  return (
    <section aria-labelledby="settings-sync" className={cx(!plain && "rounded-2xl border border-line bg-blush/60 p-4")}>
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-mint-tint text-mint">
          <CalendarSync className="size-5" aria-hidden />
        </span>
        <div>
          <h3 id="settings-sync" className="heading text-base">
            Sync with your phone
          </h3>
          <p className="prose-body mt-0.5 text-sm text-muted">Keep your calendar and contacts up to date on your phone, tablet and computer. Changes made anywhere show up everywhere.</p>
        </div>
      </div>
      {!host ? (
        <p className="mt-3 text-sm text-muted">The server&apos;s public name is not set, so the details cannot be shown here. Ask your administrator for them.</p>
      ) : (
        <div className="mt-3 grid gap-3">
          <div className="rounded-xl border border-line bg-surface px-3 py-2">
            <dl className="divide-y divide-line">
              <CopyRow label="Server" value={url} />
              <CopyRow label="Username" value={session.address} />
              <div className="flex items-center gap-2 py-1.5">
                <dt className="w-24 shrink-0 text-xs text-muted">Password</dt>
                <dd className="text-sm">The same password you use here</dd>
              </div>
            </dl>
          </div>
          <Steps title="iPhone and iPad">
            <li>Open {b("Settings")}, then {b("Apps")}, {b("Calendar")}, {b("Calendar Accounts")} (on older versions: {b("Calendar")}, {b("Accounts")}).</li>
            <li>Tap {b("Add Account")}, {b("Other")}, {b("Add CalDAV Account")}.</li>
            <li>
              Server: {b(host)}. Username and password as above. Tap {b("Next")}.
            </li>
            <li>For contacts, do the same under {b("Contacts")} with {b("Add CardDAV Account")}.</li>
          </Steps>
          <Steps title="Mac">
            <li>Open {b("System Settings")}, {b("Internet Accounts")}, {b("Add Other Account")}.</li>
            <li>
              Choose {b("CalDAV account")}, set Account Type to {b("Manual")}, and enter your username, password and the server {b(host)}.
            </li>
            <li>For contacts, add a {b("CardDAV account")} the same way.</li>
          </Steps>
          <Steps title="Android">
            <li>Install {b("DAVx5")} (free on Google Play and F-Droid).</li>
            <li>
              Tap {b("+")}, choose {b("Login with URL and user name")}, and enter the server {b(url)} with your username and password.
            </li>
            <li>Choose the calendars and address books to sync. They appear in your phone&apos;s own calendar and contacts apps.</li>
          </Steps>
          <Steps title="Thunderbird">
            <li>
              Calendar: {b("New Calendar")}, {b("On the Network")}, then your username and the location {b(url)}. Thunderbird finds your calendars.
            </li>
            <li>
              Contacts: in the address book, {b("New Address Book")}, {b("Add CardDAV Address Book")}, with the same username and location.
            </li>
          </Steps>
          <p className="text-xs text-muted">Menu names can differ slightly between versions. After several wrong passwords, sign-ins are slowed down for a while.</p>
        </div>
      )}
    </section>
  );
}
