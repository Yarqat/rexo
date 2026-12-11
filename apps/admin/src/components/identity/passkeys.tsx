"use client";

import { KeySquare, Plus, Trash2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { FormDialog } from "@/components/dialog";
import { ErrorState, LoadingState } from "@/components/states";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, CardHeader, CopyButton, FormError, IconButton, Notice, PasswordField, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { ApiError } from "@/lib/api/client";
import { toApiError } from "@/lib/api/client";
import type { Passkey } from "@/lib/api/types";
import { formatDate, relativeTime } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { createPasskey, passkeysSupported } from "@/lib/passkeys";
import { checkSecondFactor, required } from "@/lib/validate";

/** Shown once when the first passkey is the account's first second factor. */
export function OneTimeRecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="flex flex-col gap-4">
      <Notice tone="warn" icon={TriangleAlert} title="Save these recovery codes now">
        They are shown only this once. Each code signs you in one time if you lose your passkey. Keep them somewhere safe that is not
        this computer, such as a password manager or a printed sheet.
      </Notice>
      <div>
        <div className="mb-2 flex items-center justify-between gap-3">
          <p className="label text-[0.6875rem] text-muted">Recovery codes</p>
          <CopyButton value={codes.join("\n")} label="Copy all recovery codes" />
        </div>
        <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 rounded-xl border border-line bg-blush px-4 py-3 font-mono text-[0.9rem] sm:grid-cols-2">
          {codes.map((code) => (
            <li key={code} className="nums">
              {code}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <Button onClick={onDone}>I have saved them</Button>
      </div>
    </div>
  );
}

type ProofField = "currentPassword" | "code";

/** Removing a passkey needs the password or a code, so an unlocked browser alone is not enough. */
function RemovePasskeyDialog({ passkey, onClose, onRemoved }: { passkey: Passkey; onClose: () => void; onRemoved: () => void }) {
  const [method, setMethod] = useState<ProofField>("currentPassword");
  const [currentPassword, setCurrentPassword] = useState("");
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<Partial<Record<ProofField, string>>>({});
  const remove = useAction(api.passkeys.remove);

  const submit = async () => {
    const problem = method === "currentPassword" ? (currentPassword ? null : "Enter your current password.") : checkSecondFactor(code);
    setErrors(problem ? { [method]: problem } : {});
    if (problem) return;
    const result = await remove.run(passkey.id, method === "currentPassword" ? { currentPassword } : { code: code.replace(/\s/g, "") });
    if (result.ok) onRemoved();
  };

  return (
    <FormDialog
      open
      onClose={onClose}
      onSubmit={() => void submit()}
      title="Remove this passkey?"
      submitLabel="Remove passkey"
      busy={remove.busy}
      size="sm"
      description={
        <>
          <strong className="font-semibold text-ink">{passkey.name}</strong> will no longer sign you in. Remove it if the device is lost or
          you no longer use it.
        </>
      }
    >
      {method === "currentPassword" ? (
        <PasswordField
          label="Your current password"
          value={currentPassword}
          onChange={setCurrentPassword}
          autoComplete="current-password"
          error={errors.currentPassword ?? remove.error?.fields.currentPassword}
        />
      ) : (
        <TextField
          label="Code from your authenticator app"
          value={code}
          onChange={setCode}
          autoComplete="one-time-code"
          maxLength={11}
          mono
          error={errors.code ?? remove.error?.fields.code}
          hint="The 6-digit code the app shows now, or one of your recovery codes."
        />
      )}
      <div>
        <Button
          variant="ghost"
          size="sm"
          disabled={remove.busy}
          onClick={() => {
            setMethod(method === "currentPassword" ? "code" : "currentPassword");
            setErrors({});
            remove.reset();
          }}
        >
          {method === "currentPassword" ? "Use a code instead" : "Use your password instead"}
        </Button>
      </div>
      <FormError error={remove.error} known={["currentPassword", "code"]} />
    </FormDialog>
  );
}

function AddPasskey({ onAdded }: { onAdded: (codes: string[] | undefined) => void }) {
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | undefined>();

  const add = async () => {
    const problem = required(name, "a name for this passkey") ?? (name.trim().length > 60 ? "Use 60 characters or fewer." : null);
    setNameError(problem ?? undefined);
    if (problem) return;
    setBusy(true);
    setError(undefined);
    try {
      const options = await api.passkeys.registrationOptions();
      const response = await createPasskey(options);
      const saved = await api.passkeys.register({ name: name.trim(), response });
      setName("");
      onAdded(saved.recoveryCodes);
    } catch (caught) {
      setError(toApiError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <TextField
            label="Name for the new passkey"
            value={name}
            onChange={setName}
            placeholder="Work laptop"
            autoComplete="off"
            maxLength={60}
            error={nameError ?? error?.fields.name}
            hint="So you can tell your passkeys apart later."
          />
        </div>
        <Button type="submit" icon={Plus} busy={busy} className="h-11">
          Add a passkey
        </Button>
      </div>
      <FormError error={error} known={["name"]} />
    </form>
  );
}

/**
 * The signed-in administrator's passkeys: a fingerprint, face or device PIN
 * instead of a code, as a second step after the password or on its own.
 */
export function PasskeysCard({ onChanged }: { onChanged: () => void }) {
  const toast = useToast();
  const list = useQuery("account-passkeys", () => api.passkeys.list());
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [supported] = useState(() => (typeof window === "undefined" ? true : passkeysSupported()));
  const count = list.data?.items.length ?? 0;

  return (
    <Card>
      <CardHeader
        title="Passkeys"
        description="Sign in with your fingerprint, face or device PIN instead of typing a code. A passkey works as the second step after your password, or on its own from the sign-in page."
        actions={
          count > 0 ? (
            <Badge tone="pass" icon={KeySquare}>
              {count} saved
            </Badge>
          ) : null
        }
      />
      <div className="flex flex-col gap-5 p-5">
        {codes ? <OneTimeRecoveryCodes codes={codes} onDone={() => setCodes(null)} /> : null}
        {list.error ? (
          <ErrorState error={list.error} onRetry={list.reload} compact />
        ) : list.loading || !list.data ? (
          <LoadingState label="Loading your passkeys" compact />
        ) : list.data.items.length === 0 ? (
          <p className="prose-body text-sm text-muted">You have no passkeys yet.</p>
        ) : (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {list.data.items.map((passkey) => (
              <li key={passkey.id} className="flex items-center gap-3 px-4 py-3">
                <KeySquare className="size-[18px] shrink-0 text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{passkey.name}</p>
                  <p className="text-[0.8125rem] text-muted">
                    Added {formatDate(passkey.createdAt)} · {passkey.lastUsedAt ? `last used ${relativeTime(passkey.lastUsedAt)}` : "not used yet"}
                    {passkey.deviceType === "multiDevice" ? " · synced between devices" : ""}
                  </p>
                </div>
                <IconButton icon={Trash2} tone="danger" label={`Remove passkey ${passkey.name}`} onClick={() => setRemoving(passkey)} />
              </li>
            ))}
          </ul>
        )}
        {supported ? (
          <AddPasskey
            onAdded={(recovery) => {
              toast("Passkey added. Other browsers signed in to your account have been signed out.");
              if (recovery && recovery.length > 0) setCodes(recovery);
              list.reload();
              onChanged();
            }}
          />
        ) : (
          <Notice tone="neutral" icon={KeySquare}>
            This browser cannot create passkeys. Open the panel in an up-to-date browser to add one.
          </Notice>
        )}
      </div>
      {removing ? (
        <RemovePasskeyDialog
          passkey={removing}
          onClose={() => setRemoving(null)}
          onRemoved={() => {
            toast(`Passkey “${removing.name}” was removed.`);
            setRemoving(null);
            list.reload();
            onChanged();
          }}
        />
      ) : null}
    </Card>
  );
}
