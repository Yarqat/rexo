"use client";

import { CircleCheck, LogOut, ShieldCheck, ShieldOff, Smartphone } from "lucide-react";
import { useMemo, useState } from "react";
import { useAuth, useMe } from "@/components/auth";
import { ConfirmDialog } from "@/components/dialog";
import { useScope } from "@/components/shell";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, CardHeader, CopyValue, DefinitionList, FormError, Notice, PageHeader, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { MfaEnrollment } from "@/lib/api/types";
import { useAction } from "@/lib/hooks";
import { describeRoles } from "@/lib/permissions";
import { groupSecret, qrMatrix } from "@/lib/qr";
import { checkTotp } from "@/lib/validate";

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

function Enrolment({ enrollment, onDone, onCancel }: { enrollment: MfaEnrollment; onDone: () => void; onCancel: () => void }) {
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | undefined>();
  const confirm = useAction(api.auth.mfaConfirm);

  const submit = async () => {
    const problem = checkTotp(code);
    setCodeError(problem ?? undefined);
    if (problem) return;
    const result = await confirm.run(code.replace(/\s/g, ""));
    if (result.ok) onDone();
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
            {enrollment.otpauthUrl ? <QrCode value={enrollment.otpauthUrl} /> : null}
            <div className="min-w-0 flex-1 basis-56">
              <CopyValue label="Or type this key into the app" value={groupSecret(enrollment.secret)} copy={enrollment.secret} copyLabel="Copy the setup key" />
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

export default function AccountPage() {
  const me = useMe();
  const { refresh, signOut } = useAuth();
  const { orgName } = useScope();
  const toast = useToast();
  const [enrollment, setEnrollment] = useState<MfaEnrollment | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const enroll = useAction(api.auth.mfaEnroll);
  const leave = useAction(signOut);

  const start = async () => {
    const result = await enroll.run();
    if (result.ok) setEnrollment(result.value);
  };

  return (
    <>
      <PageHeader
        icon={ShieldCheck}
        tone="mint"
        title="Account security"
        description="Your own sign-in to this panel."
      />
      <div className="flex flex-col gap-6">
        <Card className="p-5">
          <DefinitionList
            items={[
              { term: "Name", value: me.admin.name || "Not set" },
              { term: "Email address", value: me.admin.email },
              { term: "Role", value: describeRoles(me.roles, orgName) },
            ]}
          />
        </Card>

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
          {me.admin.mfaEnabled ? (
            <div className="flex flex-wrap items-center justify-between gap-4 p-5">
              <p className="prose-body flex min-w-0 flex-1 basis-64 items-start gap-2.5 text-sm text-muted">
                <CircleCheck className="mt-0.5 size-4 shrink-0 text-pass" aria-hidden />
                Your account asks for a code at every sign-in. To move to a new phone, turn this off and set it up again.
              </p>
              <Button variant="danger-outline" icon={ShieldOff} onClick={() => setConfirmRemove(true)}>
                Turn off
              </Button>
            </div>
          ) : enrollment ? (
            <Enrolment
              enrollment={enrollment}
              onCancel={() => setEnrollment(null)}
              onDone={() => {
                setEnrollment(null);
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

      <ConfirmDialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        title="Turn off two-step sign-in?"
        confirmLabel="Turn off"
        onConfirm={async () => {
          await api.auth.mfaRemove();
          toast("Two-step sign-in is off.");
          await refresh();
        }}
      >
        Your account <strong>{me.admin.email}</strong> will be protected by its password alone. The code in your authenticator app will stop
        working; you can delete that entry from the app.
      </ConfirmDialog>
    </>
  );
}
