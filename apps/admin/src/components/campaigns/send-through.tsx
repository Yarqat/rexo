"use client";

import { CircleAlert, CircleCheck, Info, KeyRound, RotateCw, Send, Server } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { ProviderInfo, ProviderTestResult, SendingProvider, SendThrough } from "@/lib/api/send-through-types";
import { relativeTime } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import {
  eventLabel,
  formForKind,
  hostFor,
  PROVIDER_TEST_STAGE,
  sendThroughFormFrom,
  sendThroughInput,
  sendThroughProblems,
  webhookCheckText,
  type SendThroughChoice,
  type SendThroughForm,
} from "@/lib/send-through";
import { checkEmail, collect } from "@/lib/validate";
import { ConfirmDialog, FormDialog } from "../dialog";
import { useToast } from "../toast";
import { Badge, Button, Card, CardHeader, CopyValue, FormError, Notice, PasswordField, SelectField, TextAreaField, TextField } from "../ui";

function TestBadge({ provider }: { provider: SendingProvider }) {
  if (!provider.lastTest) return <Badge tone="neutral">No test sent yet</Badge>;
  return provider.lastTest.ok ? (
    <Badge tone="pass" icon={CircleCheck}>
      Test passed {relativeTime(provider.lastTest.at)}
    </Badge>
  ) : (
    <Badge tone="warn" icon={CircleAlert}>
      Test stopped at: {PROVIDER_TEST_STAGE[provider.lastTest.stage]}
    </Badge>
  );
}

function RoutingBadge({ provider }: { provider: SendingProvider }) {
  return provider.routing.applied ? (
    <Badge tone="pass" icon={CircleCheck}>
      Sending through {provider.label}
    </Badge>
  ) : (
    <Badge tone="warn" icon={CircleAlert}>
      Waiting for the mail server
    </Badge>
  );
}

/** The events URL, how it is checked, the provider's steps and the last event. */
function WebhookPanel({ provider, info, manages, onChange, domainId }: { provider: SendingProvider; info: ProviderInfo; manages: boolean; onChange: (s: SendThrough) => void; domainId: string }) {
  const toast = useToast();
  const [rotating, setRotating] = useState(false);
  const w = provider.webhook;
  if (w.auth === "none") {
    return (
      <Notice tone="neutral" icon={Info} title="Bounces and complaints">
        {info.webhookHelp}
      </Notice>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <div>
        <h3 className="text-sm font-semibold">Bounces and complaints from {provider.label}</h3>
        <p className="prose-body mt-1 text-sm text-muted">
          {provider.label} reports bounces, spam complaints and unsubscribes to this address. Rexo adds them to the suppression list, exactly as for mail
          this server sends. {webhookCheckText(w.auth, provider.label)}
        </p>
      </div>
      {w.url ? (
        <>
          <CopyValue label="Events URL" value={w.urlWithPassword ?? w.url} copyLabel="Copy the events URL" />
          {w.urlWithPassword ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <CopyValue label="User name" value={w.username ?? ""} />
              <CopyValue label="Password" value={w.password ?? ""} />
            </div>
          ) : null}
        </>
      ) : (
        <p className="text-sm text-muted">An administrator can see the events URL.</p>
      )}
      <Notice tone="brand" icon={Info} title={`Set it up in ${provider.label}`}>
        {info.webhookHelp}
      </Notice>
      {w.topicArn ? <p className="text-sm text-muted">Confirmed SNS topic: <span className="font-mono text-[0.8125rem]">{w.topicArn}</span></p> : null}
      <p className="text-sm">
        {w.lastEventAt ? (
          <>
            Last event {relativeTime(w.lastEventAt)}: {eventLabel(w.lastEventType)}. {w.eventCount.toLocaleString()} taken so far.
          </>
        ) : (
          <span className="text-muted">No event received yet.</span>
        )}
      </p>
      {w.lastRejectedAt && (!w.lastEventAt || w.lastRejectedAt > w.lastEventAt) ? (
        <Notice tone="warn" icon={CircleAlert} title={`A request was refused ${relativeTime(w.lastRejectedAt)}`}>
          {w.lastRejectedReason}
        </Notice>
      ) : null}
      {manages && w.url ? (
        <div>
          <Button variant="outline" size="sm" icon={RotateCw} onClick={() => setRotating(true)}>
            Make a new events URL
          </Button>
        </div>
      ) : null}
      <ConfirmDialog
        open={rotating}
        onClose={() => setRotating(false)}
        title="Make a new events URL?"
        confirmLabel="Make a new URL"
        onConfirm={async () => {
          const result = await api.campaigns.sendingDomains.sendThrough.rotateWebhook(domainId);
          onChange(result);
          toast(`A new events URL was made. Paste it into ${provider.label}.`);
        }}
      >
        The current URL stops working at once. Paste the new one into {provider.label} straight away, or its reports are lost until you do.
      </ConfirmDialog>
    </div>
  );
}

function ProviderFields({
  form,
  set,
  info,
  saved,
  errors,
}: {
  form: SendThroughForm;
  set: <K extends keyof SendThroughForm>(key: K, value: SendThroughForm[K]) => void;
  info: ProviderInfo;
  saved: SendingProvider | null;
  errors: Partial<Record<keyof SendThroughForm, string>>;
}) {
  const sameKind = saved?.kind === form.kind;
  const portOptions = info.ports.map((p) => ({ value: String(p.port), label: `${p.port} (${p.tlsMode === "tls" ? "TLS" : "STARTTLS"})` }));
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Notice tone="neutral" icon={KeyRound} title={`Where to find these in ${info.label}`}>
          {info.credentialsHelp}
        </Notice>
      </div>
      {info.regions ? (
        <SelectField
          label="Region"
          value={form.region}
          onChange={(v) => set("region", v)}
          options={info.regions.map((r) => ({ value: r.value, label: r.label }))}
          error={errors.region}
          hint={hostFor(form, info) ? `Sends to ${hostFor(form, info)}.` : undefined}
        />
      ) : null}
      {form.kind === "smtp" ? (
        <>
          <TextField label="SMTP host" value={form.host} onChange={(v) => set("host", v)} placeholder="smtp.example.net" autoCapitalize="none" spellCheck={false} error={errors.host} />
          <TextField label="Port" value={form.port} onChange={(v) => set("port", v)} inputMode="numeric" error={errors.port} hint="587 with STARTTLS or 465 with TLS." />
          <SelectField
            label="Secure connection"
            value={form.tlsMode}
            onChange={(v) => set("tlsMode", v === "tls" ? "tls" : "starttls")}
            options={[
              { value: "starttls", label: "STARTTLS" },
              { value: "tls", label: "TLS from the first byte" },
            ]}
          />
          <TextField
            label="SPF include"
            optional
            value={form.spfInclude}
            onChange={(v) => set("spfInclude", v)}
            placeholder="spf.example.net"
            autoCapitalize="none"
            spellCheck={false}
            error={errors.spfInclude}
            hint="The name your provider gives for SPF, used for the DNS check."
          />
        </>
      ) : (
        <SelectField label="Port" value={form.port} onChange={(v) => set("port", v)} options={portOptions} error={errors.port} hint={info.regions ? undefined : `Sends to ${info.host ?? ""}.`} />
      )}
      {info.fixedUsername ? (
        <TextField label={info.usernameLabel} value={info.fixedUsername} onChange={() => undefined} disabled hint={`Always ${info.fixedUsername} for ${info.label}.`} />
      ) : (
        <TextField
          label={info.usernameLabel}
          value={form.username}
          onChange={(v) => set("username", v)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          error={errors.username}
        />
      )}
      <PasswordField
        label={info.passwordLabel}
        value={form.password}
        onChange={(v) => set("password", v)}
        autoComplete="new-password"
        error={errors.password}
        hint={sameKind && saved?.passwordSet ? `Saved${saved.passwordHint ? `, ending in ${saved.passwordHint}` : ""}. Leave this empty to keep it.` : "Stored encrypted and never shown again."}
      />
      {info.webhookAuth === "mailgun" || info.webhookAuth === "mailersend" ? (
        <div className="sm:col-span-2">
          <PasswordField
            label={info.signingKeyLabel ?? "Signing key"}
            optional
            value={form.signingKey}
            onChange={(v) => set("signingKey", v)}
            autoComplete="off"
            error={errors.signingKey}
            hint={
              sameKind && saved?.webhook.signingKeySet
                ? `Saved${saved.webhook.signingKeyHint ? `, ending in ${saved.webhook.signingKeyHint}` : ""}. Leave this empty to keep it.`
                : `Needed to accept bounce and complaint reports from ${info.label}.`
            }
          />
        </div>
      ) : null}
      {info.webhookAuth === "sendgrid" ? (
        <div className="sm:col-span-2">
          <TextAreaField
            label={info.signingKeyLabel ?? "Verification key"}
            value={form.publicKey}
            onChange={(v) => set("publicKey", v)}
            rows={3}
            error={errors.publicKey}
            hint="Shown when you turn on the signed Event Webhook in SendGrid. Needed to accept its reports."
          />
        </div>
      ) : null}
      {form.kind === "postmark" ? (
        <div className="sm:col-span-2">
          <TextField
            label="Broadcast stream ID"
            optional
            value={form.messageStream}
            onChange={(v) => set("messageStream", v)}
            placeholder="broadcast"
            autoCapitalize="none"
            spellCheck={false}
            error={errors.messageStream}
            hint="Campaign mail must go through a Broadcast stream. With that stream's SMTP token this can stay empty; with a server token, give the stream ID and Rexo sets the X-PM-Message-Stream header."
          />
        </div>
      ) : null}
      {form.kind === "ses" ? (
        <div className="sm:col-span-2">
          <TextField
            label="Configuration set"
            optional
            value={form.configurationSet}
            onChange={(v) => set("configurationSet", v)}
            autoCapitalize="none"
            spellCheck={false}
            error={errors.configurationSet}
            hint="Only if you publish SES events through a configuration set."
          />
        </div>
      ) : null}
      {info.note ? (
        <div className="sm:col-span-2">
          <Notice tone="neutral" icon={Info}>
            {info.note}
          </Notice>
        </div>
      ) : null}
    </div>
  );
}

export function SendThroughCard({ domainId, domainName, manages, onSaved }: { domainId: string; domainName: string; manages: boolean; onSaved?: () => void }) {
  const toast = useToast();
  const catalog = useQuery("sending-providers", () => api.campaigns.sendingProviders());
  const loaded = useQuery(`send-through:${domainId}`, () => api.campaigns.sendingDomains.sendThrough.get(domainId));
  const [state, setState] = useState<SendThrough | null>(null);
  const current = state ?? loaded.data ?? null;
  const saved = current?.provider ?? null;
  const [form, setForm] = useState<SendThroughForm | null>(null);
  const shown = form ?? sendThroughFormFrom(saved);
  const [errors, setErrors] = useState<Partial<Record<keyof SendThroughForm, string>>>({});
  const [confirmServer, setConfirmServer] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [testError, setTestError] = useState<string | undefined>();
  const [result, setResult] = useState<ProviderTestResult | null>(null);
  const save = useAction((input: Parameters<typeof api.campaigns.sendingDomains.sendThrough.save>[1]) => api.campaigns.sendingDomains.sendThrough.save(domainId, input));
  const test = useAction((to: string) => api.campaigns.sendingDomains.sendThrough.test(domainId, { to }));
  const providers = catalog.data?.items ?? [];
  const info = providers.find((p) => p.kind === shown.kind);

  const set = <K extends keyof SendThroughForm>(key: K, value: SendThroughForm[K]) => setForm({ ...shown, [key]: value });
  const changed = (next: SendThrough) => {
    setState(next);
    setForm(null);
    onSaved?.();
  };

  const submit = async () => {
    if (shown.kind === "server") {
      if (saved) setConfirmServer(true);
      return;
    }
    if (!info) return;
    const problems = sendThroughProblems(shown, info, saved);
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;
    const outcome = await save.run(sendThroughInput(shown, info));
    if (outcome.ok) {
      changed(outcome.value);
      toast(`${domainName} now sends through ${info.label}. Send a test, then set up the events URL.`);
    }
  };

  const fieldErrors = { ...errors, ...(save.error?.fields ?? {}) } as Partial<Record<keyof SendThroughForm, string>>;

  return (
    <Card>
      <CardHeader
        title="Send through"
        description="How this domain's campaign and workflow mail leaves: from this server, or through an outside provider so bulk mail never touches this server's address. Everyday mail is not affected."
      />
      <div className="flex flex-col gap-5 p-5">
        {loaded.error || catalog.error ? <FormError error={loaded.error ?? catalog.error} /> : null}
        {!loaded.data || !catalog.data ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : (
          <>
            {saved ? (
              <div className="flex flex-wrap items-center gap-2">
                <RoutingBadge provider={saved} />
                <TestBadge provider={saved} />
              </div>
            ) : null}
            {saved && !saved.routing.applied && saved.routing.message ? (
              <Notice tone="warn" icon={CircleAlert} title="Campaigns from this domain are waiting">
                {saved.routing.message}
              </Notice>
            ) : null}
            {saved?.lastTest && !saved.lastTest.ok ? (
              <p className="break-words text-sm text-warn">{saved.lastTest.message}</p>
            ) : null}

            {!manages ? (
              <p className="prose-body text-sm">
                {saved ? (
                  <>
                    Sends through <strong>{saved.label}</strong> ({saved.host}). An administrator can change this.
                  </>
                ) : (
                  "Sent from this server, directly or through the campaign's IP pool. An administrator can choose a provider."
                )}
              </p>
            ) : (
              <form
                noValidate
                className="flex flex-col gap-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                <SelectField
                  label="Send through"
                  value={shown.kind}
                  onChange={(v) => {
                    setErrors({});
                    save.reset();
                    const kind = v as SendThroughChoice;
                    setForm(formForKind(kind, providers.find((p) => p.kind === kind), saved));
                  }}
                  options={[{ value: "server", label: "This server" }, ...providers.map((p) => ({ value: p.kind, label: p.label }))]}
                />
                {shown.kind === "server" ? (
                  <Notice tone="neutral" icon={Server}>
                    Mail leaves from this server, directly or from the addresses in the campaign&apos;s IP pool.
                  </Notice>
                ) : (
                  <>
                    <Notice tone="brand" icon={Info} title="What changes">
                      Only mail from {domainName} goes through the provider, and it wins over any IP pool chosen for a campaign. The daily limit still
                      applies. A warm-up is optional here: the provider&apos;s addresses already have a reputation, though a new domain still benefits from
                      starting slowly. Rexo keeps signing with its own DKIM key.
                    </Notice>
                    {info ? <ProviderFields form={shown} set={set} info={info} saved={saved} errors={fieldErrors} /> : null}
                  </>
                )}
                <FormError error={save.error} known={["kind", "region", "host", "port", "tlsMode", "username", "password", "signingKey", "publicKey", "messageStream", "configurationSet", "spfInclude"]} />
                <div className="flex flex-wrap gap-2">
                  {shown.kind !== "server" || saved ? (
                    <Button type="submit" busy={save.busy}>
                      {shown.kind === "server" ? "Send from this server" : "Save"}
                    </Button>
                  ) : null}
                  {saved && shown.kind === saved.kind ? (
                    <Button variant="outline" icon={Send} onClick={() => setTestOpen(true)}>
                      Send a test
                    </Button>
                  ) : null}
                </div>
              </form>
            )}

            {saved ? (
              <>
                {saved ? (
                  <div className="flex flex-col gap-3 border-t border-line pt-5">
                    <h3 className="text-sm font-semibold">DNS records {saved.label} asks for</h3>
                    <p className="prose-body text-sm text-muted">
                      The DNS check below now looks for {saved.label}&apos;s SPF include instead of this server, and no longer needs this server&apos;s
                      reverse DNS. {saved.label} also shows records of its own to prove the domain is yours; the exact values are on its site.
                    </p>
                    <ul className="flex flex-col gap-3">
                      {saved.dnsHints.map((hint) => (
                        <li key={`${hint.recordType}-${hint.name}`} className="rounded-xl border border-line p-3 text-sm">
                          <p className="font-mono text-[0.8125rem] break-all">
                            {hint.name} {hint.recordType} {hint.value}
                          </p>
                          <p className="mt-1 text-muted">{hint.note}</p>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {providers.find((p) => p.kind === saved.kind) ? (
                  <div className="border-t border-line pt-5">
                    <WebhookPanel provider={saved} info={providers.find((p) => p.kind === saved.kind) as ProviderInfo} manages={manages} onChange={changed} domainId={domainId} />
                  </div>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </div>

      <FormDialog
        open={testOpen}
        onClose={() => {
          setTestOpen(false);
          setResult(null);
          test.reset();
        }}
        onSubmit={async () => {
          const checked = collect({ to: checkEmail(testTo, "the address to send the test to") });
          setTestError(checked.errors.to);
          if (!checked.ok) return;
          setResult(null);
          const outcome = await test.run(testTo.trim().toLowerCase());
          if (outcome.ok) {
            setResult(outcome.value);
            loaded.reload();
            setState(null);
          }
        }}
        title="Send a test"
        description={`Connects to ${saved?.host ?? "the provider"}, starts TLS, signs in and sends one message from postmaster@${domainName}. This can take up to a minute.`}
        submitLabel="Send test"
        busy={test.busy}
      >
        <TextField label="Send it to" value={testTo} onChange={setTestTo} type="email" autoComplete="email" error={testError ?? test.error?.fields.to} hint="An address you can check, ideally at another mail provider." />
        <FormError error={test.error} known={["to"]} />
        {result ? (
          result.ok ? (
            <Notice tone="pass" icon={CircleCheck} title={`${saved?.label ?? "The provider"} accepted the test message`}>
              {result.message} Check that it arrives.
            </Notice>
          ) : (
            <Notice tone="warn" icon={CircleAlert} title={`The test stopped at: ${PROVIDER_TEST_STAGE[result.stage]}`}>
              {result.message}
            </Notice>
          )
        ) : null}
      </FormDialog>

      <ConfirmDialog
        open={confirmServer}
        onClose={() => setConfirmServer(false)}
        title="Send from this server again?"
        confirmLabel="Send from this server"
        onConfirm={async () => {
          const next = await api.campaigns.sendingDomains.sendThrough.remove(domainId);
          changed(next);
          toast(`${domainName} sends from this server again.`);
        }}
      >
        Mail from {domainName} leaves from this server again, directly or through the campaign&apos;s IP pool. The saved {saved?.label} credentials are
        deleted. Put this server back in the domain&apos;s SPF record.
      </ConfirmDialog>
    </Card>
  );
}
