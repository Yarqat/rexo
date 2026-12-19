"use client";

import { CircleAlert, CircleCheck, CircleX, Info, Send, Trash2 } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, FormDialog } from "@/components/dialog";
import { useToast } from "@/components/toast";
import { Badge, Button, FormError, Notice, PasswordField, SelectField, Switch, TextField } from "@/components/ui";
import type { Relay, RelayInput, RelayTestInput, RelayTestResult } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { helpUrl } from "@/lib/help";
import { useAction } from "@/lib/hooks";
import { HowToFix } from "@/components/help-link";
import { relayFormFrom, relayFormProblems, relayInputFrom, TEST_STAGE_LABEL, TLS_MODE_LABEL, type RelayForm } from "@/lib/mail-ops";
import { checkEmail, collect } from "@/lib/validate";

/** The note every relay screen carries: a relay is for sending only. */
export function RelaySendingOnlyNote() {
  return (
    <Notice tone="neutral" icon={Info} title="A relay only changes how mail leaves this server">
      Receiving mail is not affected: other servers still deliver straight to this one, so port 25 must stay open to the internet and the
      domain&apos;s MX record must keep pointing here. Use a relay you are allowed to send through, for example when your hosting provider
      blocks outgoing port 25. <HowToFix href={helpUrl("port-25")} label="If port 25 is blocked" />
    </Notice>
  );
}

export function RelayTestBadge({ relay }: { relay: Relay }) {
  if (!relay.lastTest) return <Badge tone="neutral">Not tested yet</Badge>;
  return relay.lastTest.ok ? (
    <Badge tone="pass" icon={CircleCheck}>
      Test passed {relativeTime(relay.lastTest.at)}
    </Badge>
  ) : (
    <Badge tone="danger" icon={CircleX}>
      Test failed {relativeTime(relay.lastTest.at)}
    </Badge>
  );
}

/**
 * The form for one relay (server-wide or one domain's), with remove and
 * "send a test message". `onSave`, `onRemove` and `onTest` call the API.
 */
export function RelayEditor({
  relay,
  canEdit,
  defaultFrom,
  onSave,
  onRemove,
  onTest,
  onChanged,
  what,
}: {
  relay: Relay | null;
  canEdit: boolean;
  /** Shown as the sender the test uses when none is given. */
  defaultFrom: string;
  onSave: (input: RelayInput) => Promise<Relay>;
  onRemove: () => Promise<unknown>;
  onTest: (input: RelayTestInput) => Promise<RelayTestResult>;
  onChanged: () => void;
  /** "the server-wide relay" or "this domain's relay", for messages. */
  what: string;
}) {
  const toast = useToast();
  const [form, setForm] = useState<RelayForm>(() => relayFormFrom(relay));
  const [errors, setErrors] = useState<Partial<Record<keyof RelayForm, string>>>({});
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [testFrom, setTestFrom] = useState("");
  const [testErrors, setTestErrors] = useState<Partial<Record<"to" | "from", string>>>({});
  const [result, setResult] = useState<RelayTestResult | null>(null);
  const save = useAction(onSave);
  const test = useAction(onTest);

  const set = <K extends keyof RelayForm>(key: K, value: RelayForm[K]) => setForm((current) => ({ ...current, [key]: value }));

  const submit = async () => {
    const problems = relayFormProblems(form, relay);
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    const saved = await save.run(relayInputFrom(form, relay));
    if (saved.ok) {
      toast(relay ? "Relay settings saved." : "Relay added. Send a test message to check it works.");
      setForm(relayFormFrom(saved.value));
      onChanged();
    }
  };

  const runTest = async () => {
    const checked = collect({
      to: checkEmail(testTo, "the address to send the test to"),
      from: testFrom.trim() ? checkEmail(testFrom, "a sender address") : null,
    });
    setTestErrors(checked.errors);
    if (!checked.ok) return;
    setResult(null);
    const outcome = await test.run({ to: testTo.trim().toLowerCase(), ...(testFrom.trim() ? { from: testFrom.trim().toLowerCase() } : {}) });
    if (outcome.ok) {
      setResult(outcome.value);
      onChanged();
    }
  };

  const fieldError = (key: keyof RelayForm) => errors[key] ?? save.error?.fields[key];

  return (
    <div className="flex flex-col gap-5">
      {relay ? (
        <div className="flex flex-wrap items-center gap-2">
          <RelayTestBadge relay={relay} />
          {!relay.enabled ? <Badge tone="warn">Switched off</Badge> : null}
          {relay.lastTest && !relay.lastTest.ok ? (
            <p className="w-full break-words text-sm text-danger">
              {relay.lastTest.message} <HowToFix href={helpUrl("relay")} />
            </p>
          ) : null}
        </div>
      ) : null}

      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={!canEdit} className="grid gap-4 sm:grid-cols-[1fr_8rem]">
          <TextField
            label="Relay host"
            value={form.host}
            onChange={(value) => set("host", value)}
            placeholder="smtp.example.net"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            error={fieldError("host")}
            hint="The address your relay service gave you."
          />
          <TextField
            label="Port"
            value={form.port}
            onChange={(value) => set("port", value)}
            inputMode="numeric"
            error={fieldError("port")}
            hint="Usually 587 or 465. If your provider blocks those too, many relays also take 2525 (with STARTTLS)."
          />
          <div className="sm:col-span-2">
            <SelectField
              label="Secure connection"
              value={form.tlsMode}
              onChange={(value) => {
                const tlsMode = value === "tls" ? "tls" : "starttls";
                setForm((current) => ({
                  ...current,
                  tlsMode,
                  // Move the port along with the usual pairing, unless it was changed by hand.
                  port: current.port === "587" && tlsMode === "tls" ? "465" : current.port === "465" && tlsMode === "starttls" ? "587" : current.port,
                }));
              }}
              options={[
                { value: "starttls", label: TLS_MODE_LABEL.starttls },
                { value: "tls", label: TLS_MODE_LABEL.tls },
              ]}
              hint="Ask your relay service which one it uses. The relay's certificate must be valid; the password is never sent otherwise."
            />
          </div>
          {form.clearCredentials ? null : (
            <>
              <TextField
                label="User name"
                optional
                value={form.username}
                onChange={(value) => set("username", value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                error={fieldError("username")}
              />
              <div className="sm:col-span-2">
                <PasswordField
                  label="Password or API key"
                  value={form.password}
                  onChange={(value) => set("password", value)}
                  autoComplete="new-password"
                  error={fieldError("password")}
                  hint={
                    relay?.passwordSet
                      ? `A password is saved${relay.passwordHint ? `, ending in ${relay.passwordHint}` : ""}. Leave this empty to keep it.`
                      : "Leave both empty if the relay does not need a sign-in."
                  }
                />
              </div>
            </>
          )}
          {relay?.passwordSet || relay?.username ? (
            <div className="sm:col-span-2">
              <Switch
                label="Remove the saved user name and password"
                description="For a relay that accepts mail from this server without signing in."
                checked={form.clearCredentials}
                onChange={(value) => set("clearCredentials", value)}
                disabled={!canEdit}
              />
            </div>
          ) : null}
          <div className="sm:col-span-2">
            <Switch
              label="Use this relay"
              description="Switch it off to send directly again without losing these settings."
              checked={form.enabled}
              onChange={(value) => set("enabled", value)}
              disabled={!canEdit}
            />
          </div>
        </fieldset>
        <FormError error={save.error} known={["host", "port", "username", "password"]} />
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button type="submit" busy={save.busy}>
              {relay ? "Save relay" : "Add relay"}
            </Button>
            {relay ? (
              <>
                <Button variant="outline" icon={Send} onClick={() => setTestOpen(true)}>
                  Send a test message
                </Button>
                <Button variant="danger-outline" icon={Trash2} onClick={() => setConfirmRemove(true)}>
                  Remove relay
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
      </form>

      <FormDialog
        open={testOpen}
        onClose={() => {
          setTestOpen(false);
          setResult(null);
          test.reset();
        }}
        onSubmit={() => void runTest()}
        title="Send a test message"
        description={`Connects to ${relay?.host ?? "the relay"} now, signs in and sends one message. This can take up to a minute.`}
        submitLabel="Send test"
        busy={test.busy}
      >
        <TextField
          label="Send it to"
          value={testTo}
          onChange={setTestTo}
          type="email"
          autoComplete="email"
          error={testErrors.to ?? test.error?.fields.to}
          hint="An address you can check, ideally at another provider."
        />
        <TextField
          label="Send it from"
          optional
          value={testFrom}
          onChange={setTestFrom}
          type="email"
          error={testErrors.from ?? test.error?.fields.from}
          hint={`Leave empty to use ${defaultFrom}. Many relays only accept senders you have set up with them.`}
        />
        <FormError error={test.error} known={["to", "from"]} />
        {result ? (
          result.ok ? (
            <Notice tone="pass" icon={CircleCheck} title="The relay accepted the test message">
              {result.message} Check that it arrives.
            </Notice>
          ) : (
            <Notice tone="danger" icon={CircleAlert} title={`The test stopped at: ${TEST_STAGE_LABEL[result.stage] ?? result.stage}`}>
              {result.message} <HowToFix href={helpUrl("relay")} />
            </Notice>
          )
        ) : null}
      </FormDialog>

      <ConfirmDialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        title={`Remove ${what}?`}
        confirmLabel="Remove relay"
        onConfirm={async () => {
          await onRemove();
          toast("Relay removed.");
          setForm(relayFormFrom(null));
          onChanged();
        }}
      >
        Mail will no longer go through <strong>{relay?.host}</strong>. The saved user name and password are deleted.
      </ConfirmDialog>
    </div>
  );
}
