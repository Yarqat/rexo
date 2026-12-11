"use client";

import { ArrowDownToLine, CircleCheck, ExternalLink, TriangleAlert } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher } from "@/lib/client/api";
import { Button, cx, Field, InlineError, inputClass, Modal } from "../ui";

type Status = "ready" | "queued" | "running" | "synced" | "failed" | "cancelled" | "finished";

interface Preset {
  id: string;
  name: string;
  host: string;
  port: number;
  tls: "imaps" | "starttls";
  usernameHint: string;
  notes: string[];
  helpUrl: string | null;
}

interface Move {
  id: string;
  host: string;
  username: string;
  status: Status;
  cancelRequested: boolean;
  passwordSet: boolean;
  copiedMessages: number;
  sourceMessages: number | null;
  totalCopied: number;
  lastError: string | null;
  lastNote: string | null;
  lastFinishedAt: string | null;
}

interface MovesResponse {
  allowed: boolean;
  providers: Preset[];
  items: Move[];
}

interface TestResult {
  ok: boolean;
  message: string | null;
  folders: { name: string; messages: number }[];
}

const STATUS: Record<Status, string> = {
  ready: "Not started",
  queued: "Waiting to start",
  running: "Copying",
  synced: "Copied",
  failed: "Stopped with a problem",
  cancelled: "Stopped",
  finished: "Finished",
};

const n = (value: number) => value.toLocaleString("en-GB");
const active = (status: Status) => status === "queued" || status === "running";

function describe(move: Move): string {
  if (move.status === "running") return move.sourceMessages ? `${n(move.copiedMessages)} of about ${n(move.sourceMessages)} messages copied so far` : `${n(move.copiedMessages)} messages copied so far`;
  if (move.status === "queued") return "Waiting for its turn";
  return `${n(move.totalCopied)} messages copied in total`;
}

/**
 * "Move my mail here" in webmail settings: copy the person's old mailbox
 * from another provider into this one. Shown only when the organisation
 * allows it; the administrator panel has the same feature for everyone.
 */
export function MoveMailCard() {
  const [starting, setStarting] = useState(false);
  const [openCount, setOpenCount] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const moves = useSWR<MovesResponse>("/mailapi/migration", fetcher, {
    refreshInterval: (data) => (data?.items.some((m) => active(m.status)) ? 5000 : 0),
  });
  const data = moves.data;
  if (!data?.allowed) return null;

  const act = async (move: Move, action: "run" | "cancel" | "finish") => {
    setBusy(`${move.id}:${action}`);
    setActionError(null);
    try {
      await api("/mailapi/migration/action", { method: "POST", body: { id: move.id, action } });
      await moves.mutate();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  };

  const open = data.items.filter((m) => m.status !== "finished");

  return (
    <section aria-labelledby="settings-move-mail" className="rounded-2xl border border-line p-4">
      <div className="flex items-start gap-3">
        <ArrowDownToLine className="mt-0.5 size-5 shrink-0 text-brand-text" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 id="settings-move-mail" className="heading text-base">
            Move my mail here
          </h3>
          <p className="prose-body mt-1 text-sm text-muted">
            Copy the mail from your old address (Gmail, Outlook, Yahoo, iCloud, Zoho or another provider) into this mailbox. Your old mailbox is only read: nothing there is changed or deleted.
          </p>
        </div>
      </div>
      {open.length > 0 ? (
        <ul className="mt-4 grid gap-3">
          {open.map((move) => (
            <li key={move.id} className="rounded-xl bg-blush/60 px-3 py-2.5 text-sm">
              <p className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 truncate font-semibold">From {move.username}</span>
                <span className="text-xs text-muted">{move.cancelRequested && active(move.status) ? "Stopping" : STATUS[move.status]}</span>
              </p>
              <p className="mt-0.5 text-xs text-muted">{describe(move)}</p>
              {move.lastError ? <p className="mt-1 text-xs text-[#c62828]">{move.lastError}</p> : move.lastNote ? <p className="mt-1 text-xs text-muted">{move.lastNote}</p> : null}
              <div className="mt-2 flex flex-wrap gap-2">
                {active(move.status) ? (
                  !move.cancelRequested && (
                    <Button className="h-8 px-3 text-xs" busy={busy === `${move.id}:cancel`} onClick={() => void act(move, "cancel")}>
                      Stop
                    </Button>
                  )
                ) : move.passwordSet ? (
                  <>
                    <Button className="h-8 px-3 text-xs" busy={busy === `${move.id}:run`} onClick={() => void act(move, "run")}>
                      Copy new mail again
                    </Button>
                    <Button className="h-8 px-3 text-xs" variant="ghost" busy={busy === `${move.id}:finish`} onClick={() => void act(move, "finish")}>
                      I am done: forget the old password
                    </Button>
                  </>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {actionError ? <InlineError>{actionError}</InlineError> : null}
      {open.length === 0 ? (
        <Button
          className="mt-4"
          onClick={() => {
            setOpenCount((c) => c + 1);
            setStarting(true);
          }}
        >
          Start copying
        </Button>
      ) : null}
      {starting ? (
        <StartMove
          key={openCount}
          providers={data.providers}
          onClose={() => setStarting(false)}
          onStarted={() => {
            setStarting(false);
            void moves.mutate();
          }}
        />
      ) : null}
    </section>
  );
}

function StartMove({ providers, onClose, onStarted }: { providers: Preset[]; onClose: () => void; onStarted: () => void }) {
  const first = providers[0];
  const [providerId, setProviderId] = useState(first?.id ?? "other");
  const preset = providers.find((p) => p.id === providerId) ?? first;
  const [host, setHost] = useState(first?.host ?? "");
  const [port, setPort] = useState(String(first?.port ?? 993));
  const [tls, setTls] = useState<"imaps" | "starttls">(first?.tls ?? "imaps");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"test" | "start" | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [tested, setTested] = useState<TestResult | null>(null);

  const source = { provider: providerId, host: host.trim(), port: Number(port), tls, username: username.trim(), password };
  const missing = !host.trim() || !/^\d+$/.test(port) || !username.trim() || !password;

  const call = async (what: "test" | "start") => {
    setBusy(what);
    setError(null);
    try {
      if (what === "test") {
        setTested(await api<TestResult>("/mailapi/migration/test", { method: "POST", body: { source } }));
      } else {
        await api("/mailapi/migration", { method: "POST", body: { source } });
        onStarted();
      }
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title="Move my mail here"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={missing} busy={busy === "test"} onClick={() => void call("test")}>
            Test the connection
          </Button>
          <Button variant="primary" disabled={missing} busy={busy === "start"} onClick={() => void call("start")}>
            Start copying
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="Where your mail is now">
          {(p) => (
            <select
              {...p}
              value={providerId}
              onChange={(e) => {
                const next = providers.find((x) => x.id === e.target.value);
                setProviderId(e.target.value);
                setTested(null);
                if (next) {
                  setHost(next.host);
                  setPort(String(next.port));
                  setTls(next.tls);
                }
              }}
              className={inputClass}
            >
              {providers.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {preset ? (
          <div className="rounded-xl border border-line bg-blush/60 px-3 py-2.5 text-sm">
            <p className="flex items-center gap-2 font-semibold">
              <TriangleAlert className="size-4" aria-hidden /> Before you start
            </p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-muted">
              {preset.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
            {preset.helpUrl ? (
              <a href={preset.helpUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 font-semibold underline">
                Open your provider&apos;s security settings <ExternalLink className="size-3.5" aria-hidden />
              </a>
            ) : null}
          </div>
        ) : null}
        <div className="grid gap-4 sm:grid-cols-[1fr_6rem]">
          <Field label="Incoming mail server (IMAP)" error={error?.fields["source.host"]}>
            {(p) => <input {...p} value={host} onChange={(e) => setHost(e.target.value)} autoCapitalize="off" spellCheck={false} className={inputClass} />}
          </Field>
          <Field label="Port" error={error?.fields["source.port"]}>
            {(p) => <input {...p} value={port} inputMode="numeric" onChange={(e) => setPort(e.target.value)} className={inputClass} />}
          </Field>
        </div>
        <Field label="Encryption" error={error?.fields["source.tls"]}>
          {(p) => (
            <select {...p} value={tls} onChange={(e) => setTls(e.target.value as "imaps" | "starttls")} className={inputClass}>
              <option value="imaps">SSL/TLS (usually port 993)</option>
              <option value="starttls">STARTTLS (usually port 143)</option>
            </select>
          )}
        </Field>
        <Field label="Your user name there" hint={preset?.usernameHint} error={error?.fields["source.username"]}>
          {(p) => <input {...p} value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="off" spellCheck={false} autoComplete="off" className={inputClass} />}
        </Field>
        <Field label="Password or app password" hint="Kept encrypted only until you are done, then deleted. Never shown again." error={error?.fields["source.password"]}>
          {(p) => <input {...p} type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="off" className={inputClass} />}
        </Field>
        {error && !Object.keys(error.fields).some((f) => f.startsWith("source.")) ? <InlineError>{error.message}</InlineError> : null}
        {tested ? (
          <div className={cx("rounded-xl border px-3 py-2.5 text-sm", tested.ok ? "border-line bg-blush/60" : "border-[#c62828]/40")}>
            {tested.ok ? (
              <p className="flex items-center gap-2 font-semibold">
                <CircleCheck className="size-4" aria-hidden /> Signed in. {tested.folders.length} folders, {n(tested.folders.reduce((sum, f) => sum + f.messages, 0))} messages.
              </p>
            ) : (
              <p className="text-[#c62828]">{tested.message}</p>
            )}
          </div>
        ) : null}
        <p className="prose-body text-xs text-muted">
          The first copy can take a few hours for a large mailbox. You can keep using your mail meanwhile, and copy again later to bring over anything new.
        </p>
      </div>
    </Modal>
  );
}
