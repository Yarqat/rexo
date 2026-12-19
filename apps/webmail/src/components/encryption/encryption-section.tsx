"use client";

import { Lock, LockOpen } from "lucide-react";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import { api, ApiError, fetcher } from "@/lib/client/api";
import { encryptionSummary, type EncryptionStatus } from "@/lib/shared/encryption";
import { Button, cx, ErrorState, Field, InlineError, inputClass, Spinner } from "../ui";
import { ENCRYPTION_KEY } from "./encryption-gate";
import { RecoveryKeyPanel } from "./recovery-key";
import { UnlockPanel } from "./unlock";

const COUNTS_KEY = "/mailapi/encryption?counts=1";

function asApiError(err: unknown): ApiError {
  return err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again.");
}

/** Settings → Privacy: status, the recovery key, and encrypting mail stored before. */
export function EncryptionSection({ address }: { address: string }) {
  const { data, error, isLoading, mutate } = useSWR<EncryptionStatus, ApiError>(COUNTS_KEY, fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    // Follow an "encrypt my existing mail" run while it goes.
    refreshInterval: (latest) => (latest?.existingMail?.state === "running" ? 5_000 : 0),
  });
  const { mutate: mutateKey } = useSWRConfig();
  const [shownKey, setShownKey] = useState<string | null>(null);

  const update = (status: EncryptionStatus) => {
    void mutate({ ...status, unencryptedMessages: status.unencryptedMessages ?? data?.unencryptedMessages ?? null }, { revalidate: true });
    void mutateKey(ENCRYPTION_KEY);
  };

  if (isLoading) return <Spinner label="Loading encrypted storage" />;
  if (error) return <ErrorState message={error.message} onRetry={() => void mutate()} />;
  if (!data) return null;

  const summary = encryptionSummary(data);
  const pending = shownKey ?? data.recoveryKey ?? null;

  return (
    <section aria-labelledby="encrypted-storage-title" className="grid gap-4 rounded-2xl border border-line p-4">
      <div className="flex items-start gap-3">
        <span className={cx("grid size-9 shrink-0 place-items-center rounded-xl", data.state === "on" ? "bg-brand-tint text-brand-text" : "bg-blush text-muted")}>
          {data.state === "on" ? <Lock className="size-4" aria-hidden /> : <LockOpen className="size-4" aria-hidden />}
        </span>
        <div className="min-w-0 flex-1">
          <h4 id="encrypted-storage-title" className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            Encrypted storage
            <span
              className={cx(
                "rounded-full px-2 py-0.5 text-xs font-semibold",
                data.state === "on" ? "bg-brand-tint text-brand-text" : data.state === "locked" || data.state === "waiting" ? "bg-sun-tint text-ink" : "bg-blush text-muted",
              )}
            >
              {summary.title}
            </span>
          </h4>
          <p className="prose-body mt-0.5 text-sm text-muted">{summary.line}</p>
        </div>
      </div>

      {(data.keys || data.enabled) && (
        <p className="prose-body text-xs text-muted">
          It keeps your stored mail unreadable if the server&apos;s disks or backups are copied, and to administrators looking at the stored
          files. It is not end-to-end encryption: mail arrives here readable from other servers, and someone who controls the running server
          could still see messages as they arrive or while you read them.
        </p>
      )}

      {data.locked && !pending && (
        <div className="rounded-xl border border-line p-3">
          <UnlockPanel onUnlocked={update} onNewRecoveryKey={(key) => setShownKey(key)} />
        </div>
      )}

      {pending && (
        <div className="rounded-xl border border-line p-3">
          <RecoveryKeyPanel
            address={address}
            recoveryKey={pending}
            onConfirmed={(status) => {
              setShownKey(null);
              update(status);
            }}
          />
        </div>
      )}

      {data.keys && !data.locked && !pending && <RecoveryKeyRow saved={data.recoveryKeySaved} onNewKey={setShownKey} />}

      {data.state === "on" && <ExistingMailRow status={data} onStarted={update} />}
    </section>
  );
}

function PasswordPrompt({
  label,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  label: string;
  busy: boolean;
  error: ApiError | null;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState("");
  return (
    <div className="grid gap-3 rounded-xl border border-line bg-blush/60 p-3">
      <Field label="Your password" hint="It opens your key for this step. It is not stored." error={error?.fields.password}>
        {(p) => (
          <input
            {...p}
            type="password"
            value={password}
            autoFocus
            autoComplete="current-password"
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && password) {
                e.preventDefault();
                onSubmit(password);
              }
            }}
            className={inputClass}
          />
        )}
      </Field>
      {error && !error.fields.password && <InlineError>{error.message}</InlineError>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button variant="primary" busy={busy} disabled={!password} onClick={() => onSubmit(password)}>
          {label}
        </Button>
      </div>
    </div>
  );
}

function RecoveryKeyRow({ saved, onNewKey }: { saved: boolean; onNewKey: (key: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  async function make(password: string) {
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ recoveryKey: string }>("/mailapi/encryption/recovery-key", { method: "POST", body: { password } });
      setAsking(false);
      onNewKey(result.recoveryKey);
    } catch (err) {
      setError(asApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Recovery key</p>
          <p className="text-xs text-muted">
            {saved
              ? "You confirmed you saved it. It is the only way back to your encrypted mail if your password is ever reset by an administrator."
              : "You have not confirmed saving a recovery key yet. Without one, a password reset by an administrator makes your encrypted mail unreadable."}
          </p>
        </div>
        {!asking && (
          <Button className="h-9" onClick={() => setAsking(true)}>
            Make a new recovery key
          </Button>
        )}
      </div>
      {asking && (
        <>
          <p className="text-xs text-muted">Your current recovery key stops working once the new one is made.</p>
          <PasswordPrompt label="Make a new key" busy={busy} error={error} onSubmit={(p) => void make(p)} onCancel={() => setAsking(false)} />
        </>
      )}
    </div>
  );
}

function ExistingMailRow({ status, onStarted }: { status: EncryptionStatus; onStarted: (status: EncryptionStatus) => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const job = status.existingMail;
  const running = job?.state === "running";
  const left = status.unencryptedMessages;

  async function start(password: string) {
    setBusy(true);
    setError(null);
    try {
      onStarted(await api<EncryptionStatus>("/mailapi/encryption/existing-mail", { method: "POST", body: { password } }));
      setAsking(false);
    } catch (err) {
      setError(asApiError(err));
    } finally {
      setBusy(false);
    }
  }

  let line: string;
  if (running) {
    line = job.total ? `Encrypting your existing mail: ${job.done.toLocaleString()} of ${job.total.toLocaleString()} messages so far.` : "Encrypting your existing mail. This can take a while for a large mailbox.";
  } else if (left === 0) {
    line = "All of your stored mail is encrypted.";
  } else if (left !== null) {
    line = `${left.toLocaleString()} ${left === 1 ? "message was" : "messages were"} stored before encryption was on and ${left === 1 ? "is" : "are"} not encrypted. Only new mail is encrypted on its own.`;
  } else {
    line = "Only new mail is encrypted on its own. Mail stored before can be encrypted too.";
  }

  return (
    <div className="grid gap-2 border-t border-line pt-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Mail stored before</p>
          <p className="text-xs text-muted" role={running ? "status" : undefined}>
            {line}
          </p>
          {job && !running && job.detail && <p className="mt-1 text-xs text-muted">{job.detail}</p>}
        </div>
        {!asking && !running && left !== 0 && (
          <Button className="h-9" onClick={() => setAsking(true)}>
            Encrypt my existing mail
          </Button>
        )}
      </div>
      {asking && (
        <>
          <p className="text-xs text-muted">
            Each message is copied encrypted and the unencrypted copy is removed. Mail apps download those messages again afterwards. The
            mailbox needs room for a second copy of its largest folder while this runs.
          </p>
          <PasswordPrompt label="Encrypt existing mail" busy={busy} error={error} onSubmit={(p) => void start(p)} onCancel={() => setAsking(false)} />
        </>
      )}
    </div>
  );
}
