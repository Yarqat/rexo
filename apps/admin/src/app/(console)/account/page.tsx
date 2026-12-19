"use client";

import { CircleCheck, KeyRound, LogOut, Mail, RefreshCw, ShieldCheck, ShieldOff, Smartphone, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { useAuth, useMe } from "@/components/auth";
import { FormDialog } from "@/components/dialog";
import { PasskeysCard } from "@/components/identity/passkeys";
import { useScope } from "@/components/shell";
import { useToast } from "@/components/toast";
import {
  Badge,
  Button,
  Card,
  CardHeader,
  CopyButton,
  CopyValue,
  DefinitionList,
  FormError,
  Notice,
  PageHeader,
  PasswordField,
  TextField,
} from "@/components/ui";
import { api } from "@/lib/api";
import type { MfaEnrollment } from "@/lib/api/types";
import { formatDateTime } from "@/lib/format";
import { useAction } from "@/lib/hooks";
import { describeRoles } from "@/lib/permissions";
import { groupSecret, qrMatrix } from "@/lib/qr";
import { checkEmail, checkPassword, checkSecondFactor, checkTotp, collect, required } from "@/lib/validate";

/** Drawn here in the browser: the address holds the secret and must not leave it. */
function QrCode({ value }: { value: string }) {
  const matrix = useMemo(() => {
    try {
      return qrMatrix(value);
    } catch {
      return null;
    }
  }, [value]);
  if (!matrix) return null;
  const quiet = 4;
  const size = matrix.size + quiet * 2;
  return (
    // Always dark on white, whatever the theme, so phone cameras can read it.
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="QR code to scan with your authenticator app"
      shapeRendering="crispEdges"
      className="size-48 shrink-0 rounded-xl border border-line bg-white"
    >
      <path d={matrix.path} transform={`translate(${quiet} ${quiet})`} fill="#0f1626" />
    </svg>
  );
}

function Enrolment({
  enrollment,
  onDone,
  onCancel,
}: {
  enrollment: MfaEnrollment;
  onDone: (recoveryCodes: string[]) => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | undefined>();
  const confirm = useAction(api.auth.mfaConfirm);

  const submit = async () => {
    const problem = checkTotp(code);
    setCodeError(problem ?? undefined);
    if (problem) return;
    const result = await confirm.run(code.replace(/\s/g, ""));
    if (result.ok) onDone(result.value.recoveryCodes);
  };

  return (
    <div className="flex flex-col gap-6 p-5">
      <ol className="flex flex-col gap-6">
        <li className="flex flex-col gap-3">
          <p className="text-[0.95rem] font-semibold">1. Scan this code with an authenticator app</p>
          <p className="prose-body text-sm text-muted">
            Any app that makes 6-digit sign-in codes will work, such as Aegis, 2FAS, Google Authenticator or 1Password.
          </p>
          <div className="flex flex-wrap items-start gap-5">
            <QrCode value={enrollment.otpauthUrl} />
            <div className="min-w-0 flex-1 basis-56">
              <CopyValue
                label="Or type this key into the app"
                value={groupSecret(enrollment.secret)}
                copy={enrollment.secret}
                copyLabel="Copy the setup key"
              />
            </div>
          </div>
        </li>
        <li>
          <form
            noValidate
            className="flex max-w-sm flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <p className="text-[0.95rem] font-semibold">2. Enter the code the app shows</p>
            <TextField
              label="6-digit code"
              value={code}
              onChange={setCode}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              mono
              error={codeError ?? confirm.error?.fields.code}
            />
            <FormError error={confirm.error} known={["code"]} />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" busy={confirm.busy}>
                Turn on two-step sign-in
              </Button>
              <Button variant="ghost" onClick={onCancel} disabled={confirm.busy}>
                Cancel
              </Button>
            </div>
          </form>
        </li>
      </ol>
    </div>
  );
}

/** Shown once, straight after two-step sign-in is turned on. The API never returns these again. */
function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  return (
    <div className="flex flex-col gap-5 p-5">
      <Notice tone="warn" icon={TriangleAlert} title="Save these recovery codes now">
        They are shown only this once. Each code signs you in one time if you lose your phone or the app. Keep them somewhere safe that is
        not this computer, such as a password manager or a printed sheet.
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

function NameForm({ adminId, current, onSaved }: { adminId: string; current: string; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(current);
  const [nameError, setNameError] = useState<string | undefined>();
  const save = useAction(api.admins.update);

  const submit = async () => {
    const problem = required(name, "your name");
    setNameError(problem ?? undefined);
    if (problem) return;
    const result = await save.run(adminId, { name: name.trim() });
    if (result.ok) {
      toast("Your name was saved.");
      onSaved();
    }
  };

  return (
    <form
      noValidate
      className="flex max-w-md flex-col gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField label="Name" value={name} onChange={setName} autoComplete="name" error={nameError ?? save.error?.fields.name} />
      <FormError error={save.error} known={["name"]} />
      <div>
        <Button type="submit" variant="outline" busy={save.busy} disabled={name.trim() === current}>
          Save name
        </Button>
      </div>
    </form>
  );
}

type EmailFieldName = "email" | "currentPassword";

/** The sign-in address. Changing it needs the current password, like changing the password does. */
function EmailForm({ adminId, current, onSaved }: { adminId: string; current: string; onSaved: () => Promise<unknown> }) {
  const toast = useToast();
  const [email, setEmail] = useState(current);
  const [currentPassword, setCurrentPassword] = useState("");
  const [errors, setErrors] = useState<Partial<Record<EmailFieldName, string>>>({});
  const save = useAction(api.admins.update);
  const unchanged = email.trim().toLowerCase() === current;

  const submit = async () => {
    const checked = collect<EmailFieldName>({
      email: checkEmail(email.trim(), "your new email address"),
      currentPassword: currentPassword ? null : "Enter your current password.",
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await save.run(adminId, { email: email.trim(), currentPassword });
    if (result.ok) {
      setCurrentPassword("");
      toast(`You now sign in with ${result.value.email}.`);
      await onSaved();
    }
  };

  return (
    <form
      noValidate
      className="flex max-w-md flex-col gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField
        label="Email address"
        type="email"
        value={email}
        onChange={setEmail}
        autoComplete="email"
        error={errors.email ?? save.error?.fields.email}
      />
      <PasswordField
        label="Current password"
        value={currentPassword}
        onChange={setCurrentPassword}
        autoComplete="current-password"
        error={errors.currentPassword ?? save.error?.fields.currentPassword}
      />
      <FormError error={save.error} known={["email", "currentPassword"]} />
      <div>
        <Button type="submit" variant="outline" icon={Mail} busy={save.busy} disabled={unchanged}>
          Change email address
        </Button>
      </div>
    </form>
  );
}

type PasswordFieldName = "currentPassword" | "password" | "confirm";

function PasswordForm({ adminId }: { adminId: string }) {
  const toast = useToast();
  const [currentPassword, setCurrentPassword] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<Partial<Record<PasswordFieldName, string>>>({});
  const save = useAction(api.admins.update);

  const submit = async () => {
    const checked = collect<PasswordFieldName>({
      currentPassword: currentPassword ? null : "Enter your current password.",
      password: checkPassword(password) ?? (password === currentPassword ? "Choose a password different from the current one." : null),
      confirm: confirm === password ? null : "The two new passwords are not the same.",
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    // Changing your own password needs the current one, so an unlocked browser is not enough to take the account.
    const result = await save.run(adminId, { password, currentPassword });
    if (result.ok) {
      setCurrentPassword("");
      setPassword("");
      setConfirm("");
      toast("Your password was changed. Other browsers signed in to your account have been signed out.");
    }
  };

  const fieldError = (field: PasswordFieldName) => errors[field] ?? (field === "confirm" ? undefined : save.error?.fields[field]);

  return (
    <form
      noValidate
      className="flex max-w-md flex-col gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <PasswordField
        label="Current password"
        value={currentPassword}
        onChange={setCurrentPassword}
        autoComplete="current-password"
        error={fieldError("currentPassword")}
      />
      <PasswordField
        label="New password"
        value={password}
        onChange={setPassword}
        error={fieldError("password")}
        hint="At least 10 characters. A few unrelated words work well."
      />
      <PasswordField label="New password again" value={confirm} onChange={setConfirm} error={fieldError("confirm")} />
      <FormError error={save.error} known={["currentPassword", "password"]} />
      <div>
        <Button type="submit" variant="outline" icon={KeyRound} busy={save.busy}>
          Change password
        </Button>
      </div>
    </form>
  );
}

type RemoveMfaField = "currentPassword" | "code";

/**
 * Turning two-step sign-in off needs proof that the person at the keyboard
 * owns the account: the password, or a code from the authenticator app.
 * An unlocked browser alone is not enough.
 */
function RemoveMfaDialog({ email, onClose, onRemoved }: { email: string; onClose: () => void; onRemoved: () => Promise<void> }) {
  const [method, setMethod] = useState<RemoveMfaField>("currentPassword");
  const [currentPassword, setCurrentPassword] = useState("");
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<Partial<Record<RemoveMfaField, string>>>({});
  const remove = useAction(api.auth.mfaRemove);

  const submit = async () => {
    const problem =
      method === "currentPassword" ? (currentPassword ? null : "Enter your current password.") : checkSecondFactor(code);
    setErrors(problem ? { [method]: problem } : {});
    if (problem) return;
    const result = await remove.run(
      method === "currentPassword" ? { currentPassword } : { code: code.replace(/\s/g, "") },
    );
    if (result.ok) await onRemoved();
  };

  const switchTo = (next: RemoveMfaField) => {
    setMethod(next);
    setErrors({});
    remove.reset();
  };

  return (
    <FormDialog
      open
      onClose={onClose}
      onSubmit={() => void submit()}
      title="Turn off two-step sign-in?"
      submitLabel="Turn off"
      busy={remove.busy}
      size="sm"
      description={
        <>
          Your account <strong className="font-semibold text-ink">{email}</strong> will be protected by its password alone. The code in your
          authenticator app and your recovery codes will stop working, and other browsers signed in to your account will be signed out.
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
          error={errors.code ?? remove.error?.fields.code ?? remove.error?.fields.currentPassword}
          hint="The 6-digit code the app shows now, or one of your recovery codes."
        />
      )}
      <div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => switchTo(method === "currentPassword" ? "code" : "currentPassword")}
          disabled={remove.busy}
        >
          {method === "currentPassword" ? "Use a code from the app instead" : "Use your password instead"}
        </Button>
      </div>
      <FormError error={remove.error} known={["currentPassword", "code"]} />
    </FormDialog>
  );
}

/**
 * New recovery codes replace the old set. Like turning two-step sign-in off,
 * it needs the password or a code from the app; a recovery code is not
 * accepted, so someone holding an old set cannot make a fresh one.
 */
function RegenerateCodesDialog({ onClose, onDone }: { onClose: () => void; onDone: (codes: string[]) => void }) {
  const [method, setMethod] = useState<RemoveMfaField>("currentPassword");
  const [currentPassword, setCurrentPassword] = useState("");
  const [code, setCode] = useState("");
  const [errors, setErrors] = useState<Partial<Record<RemoveMfaField, string>>>({});
  const regenerate = useAction(api.auth.regenerateRecoveryCodes);

  const submit = async () => {
    const problem = method === "currentPassword" ? (currentPassword ? null : "Enter your current password.") : checkTotp(code);
    setErrors(problem ? { [method]: problem } : {});
    if (problem) return;
    const result = await regenerate.run(method === "currentPassword" ? { currentPassword } : { code: code.replace(/\s/g, "") });
    if (result.ok) onDone(result.value.recoveryCodes);
  };

  const switchTo = (next: RemoveMfaField) => {
    setMethod(next);
    setErrors({});
    regenerate.reset();
  };

  return (
    <FormDialog
      open
      onClose={onClose}
      onSubmit={() => void submit()}
      title="Make new recovery codes?"
      submitLabel="Make new codes"
      busy={regenerate.busy}
      size="sm"
      description="Your current recovery codes stop working straight away. The new ones are shown once."
    >
      {method === "currentPassword" ? (
        <PasswordField
          label="Your current password"
          value={currentPassword}
          onChange={setCurrentPassword}
          autoComplete="current-password"
          error={errors.currentPassword ?? regenerate.error?.fields.currentPassword}
        />
      ) : (
        <TextField
          label="Code from your authenticator app"
          value={code}
          onChange={setCode}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          mono
          error={errors.code ?? regenerate.error?.fields.code ?? regenerate.error?.fields.currentPassword}
          hint="The 6-digit code the app shows now."
        />
      )}
      <div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => switchTo(method === "currentPassword" ? "code" : "currentPassword")}
          disabled={regenerate.busy}
        >
          {method === "currentPassword" ? "Use a code from the app instead" : "Use your password instead"}
        </Button>
      </div>
      <FormError error={regenerate.error} known={["currentPassword", "code"]} />
    </FormDialog>
  );
}

export default function AccountPage() {
  const me = useMe();
  const { refresh, signOut } = useAuth();
  const { orgName } = useScope();
  const toast = useToast();
  const [enrollment, setEnrollment] = useState<MfaEnrollment | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);

  const enroll = useAction(api.auth.mfaEnroll);
  const leave = useAction(signOut);

  const start = async () => {
    const result = await enroll.run();
    if (result.ok) setEnrollment(result.value);
  };

  return (
    <>
      <PageHeader icon={ShieldCheck} tone="mint" title="Account security" description="Your own sign-in to this panel." />
      <div className="flex flex-col gap-6">
        <Card className="p-5">
          <DefinitionList
            items={[
              { term: "Email address", value: me.admin.email },
              { term: "Role", value: describeRoles(me.roles, orgName) },
              { term: "Last signed in", value: me.admin.lastLoginAt ? formatDateTime(me.admin.lastLoginAt) : "Not recorded" },
            ]}
          />
        </Card>

        <Card>
          <CardHeader title="Your name" description="Shown in the top bar and in the list of administrators." />
          <NameForm key={me.admin.name} adminId={me.admin.id} current={me.admin.name} onSaved={() => void refresh()} />
        </Card>

        {me.admin.mailboxSignIn ? (
          <Card>
            <CardHeader title="Email address and password" />
            <div className="p-5">
              <Notice tone="neutral" icon={Mail} title="You sign in with your mailbox">
                You use your mailbox address, {me.admin.email}, and its password. They cannot be changed here. Change your password in
                webmail; the new one then works here too.
              </Notice>
            </div>
          </Card>
        ) : (
          <>
            <Card>
              <CardHeader title="Email address" description="The address you sign in with. You stay signed in here after changing it." />
              <EmailForm key={me.admin.email} adminId={me.admin.id} current={me.admin.email} onSaved={refresh} />
            </Card>

            <Card>
              <CardHeader
                title="Password"
                description="Changing it signs out every other browser that is signed in to your account. This one stays signed in."
              />
              <PasswordForm adminId={me.admin.id} />
            </Card>
          </>
        )}

        <Card>
          <CardHeader
            title="Two-step sign-in"
            description="After your password, the panel also asks for a code from an app on your phone. A stolen password alone is then not enough."
            actions={
              me.admin.mfaEnabled ? (
                <Badge tone="pass" icon={ShieldCheck}>
                  On
                </Badge>
              ) : (
                <Badge tone="warn" icon={ShieldOff}>
                  Off
                </Badge>
              )
            }
          />
          {recoveryCodes ? (
            <RecoveryCodes codes={recoveryCodes} onDone={() => setRecoveryCodes(null)} />
          ) : me.admin.mfaEnabled ? (
            <div className="flex flex-wrap items-center justify-between gap-4 p-5">
              <p className="prose-body flex min-w-0 flex-1 basis-64 items-start gap-2.5 text-sm text-muted">
                <CircleCheck className="mt-0.5 size-4 shrink-0 text-pass" aria-hidden />
                Your account asks for a code at every sign-in. To move to a new phone, turn this off and set it up again. If you have used
                or lost your recovery codes, make new ones.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" icon={RefreshCw} onClick={() => setConfirmRegenerate(true)}>
                  New recovery codes
                </Button>
                <Button variant="danger-outline" icon={ShieldOff} onClick={() => setConfirmRemove(true)}>
                  Turn off
                </Button>
              </div>
            </div>
          ) : enrollment ? (
            <Enrolment
              enrollment={enrollment}
              onCancel={() => setEnrollment(null)}
              onDone={(codes) => {
                setEnrollment(null);
                setRecoveryCodes(codes);
                toast("Two-step sign-in is on.");
                void refresh();
              }}
            />
          ) : (
            <div className="flex flex-col gap-4 p-5">
              <Notice tone="neutral" icon={Smartphone}>
                You need a phone with an authenticator app. Setting up takes about a minute.
              </Notice>
              <FormError error={enroll.error} />
              <div>
                <Button icon={ShieldCheck} busy={enroll.busy} onClick={() => void start()}>
                  Set up two-step sign-in
                </Button>
              </div>
            </div>
          )}
        </Card>

        <PasskeysCard onChanged={() => void refresh()} />

        <Card>
          <CardHeader title="Sign out" description="Ends your session in this browser." />
          <div className="flex flex-col gap-4 p-5">
            <FormError error={leave.error} />
            <div>
              <Button variant="outline" icon={LogOut} busy={leave.busy} onClick={() => void leave.run()}>
                Sign out
              </Button>
            </div>
          </div>
        </Card>
      </div>

      {confirmRegenerate ? (
        <RegenerateCodesDialog
          onClose={() => setConfirmRegenerate(false)}
          onDone={(codes) => {
            setConfirmRegenerate(false);
            setRecoveryCodes(codes);
            toast("New recovery codes are ready. The old ones no longer work.");
          }}
        />
      ) : null}

      {confirmRemove ? (
        <RemoveMfaDialog
          email={me.admin.email}
          onClose={() => setConfirmRemove(false)}
          onRemoved={async () => {
            setConfirmRemove(false);
            toast("Two-step sign-in is off.");
            await refresh();
          }}
        />
      ) : null}
    </>
  );
}
