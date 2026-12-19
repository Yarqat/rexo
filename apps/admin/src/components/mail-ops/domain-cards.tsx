"use client";

import { CircleAlert, Info, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { QueryView } from "@/components/states";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, CardHeader, CopyValue, FormError, Notice, Switch, TextAreaField, TextField, cx } from "@/components/ui";
import { api } from "@/lib/api";
import type { Domain, MtaSts, MtaStsMode, QuarantinePolicy } from "@/lib/api";
import { useAction, useQuery } from "@/lib/hooks";
import { checkMxList, checkRetentionDays, MTA_STS_MODE_INFO, parseHostList } from "@/lib/mail-ops";
import { RelayEditor, RelaySendingOnlyNote } from "./relay-form";

const MODES: MtaStsMode[] = ["off", "testing", "enforce", "none"];

function ModeChoice({
  value,
  onChange,
  disabled,
}: {
  value: MtaStsMode;
  onChange: (mode: MtaStsMode) => void;
  disabled: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="grid gap-2 sm:grid-cols-2">
      <legend className="label mb-2 text-[0.6875rem] text-muted">Mode</legend>
      {MODES.map((mode) => (
        <label
          key={mode}
          className={cx(
            "flex cursor-pointer gap-3 rounded-2xl border p-3.5 text-sm transition-colors",
            value === mode ? "border-brand bg-brand-tint/40" : "border-line hover:border-line-strong",
            disabled && "cursor-default opacity-80",
          )}
        >
          <input type="radio" name="mta-sts-mode" className="mt-0.5" checked={value === mode} onChange={() => onChange(mode)} />
          <span className="min-w-0">
            <span className="block font-semibold">{MTA_STS_MODE_INFO[mode].label}</span>
            <span className="prose-body block text-muted">{MTA_STS_MODE_INFO[mode].help}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function MtaStsForm({ domain, data, canEdit, onSaved }: { domain: Domain; data: MtaSts; canEdit: boolean; onSaved: (next: MtaSts) => void }) {
  const toast = useToast();
  const [mode, setMode] = useState<MtaStsMode>(data.mode);
  const [extra, setExtra] = useState(data.extraMx.join("\n"));
  const [extraError, setExtraError] = useState<string | undefined>();
  const save = useAction((next: { mode: MtaStsMode; extraMx: string[] }) => api.domainMailOps.saveMtaSts(domain.id, next));
  const changed = mode !== data.mode || parseHostList(extra).join(",") !== data.extraMx.join(",");

  const submit = async () => {
    const problem = checkMxList(extra);
    setExtraError(problem ?? undefined);
    if (problem) return;
    const result = await save.run({ mode, extraMx: parseHostList(extra) });
    if (result.ok) {
      toast(
        result.value.policyId && result.value.policyId !== data.policyId
          ? "MTA-STS saved. Update the _mta-sts record with the new id shown below."
          : "MTA-STS saved.",
      );
      onSaved(result.value);
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <ModeChoice value={mode} onChange={setMode} disabled={!canEdit} />
      {mode !== "off" ? (
        <fieldset disabled={!canEdit}>
        <TextAreaField
          label="Other servers that receive mail for this domain (optional)"
          value={extra}
          onChange={setExtra}
          rows={2}
          error={extraError ?? save.error?.fields.extraMx}
          hint="Only if another server is also listed in the domain's MX records, one per line. This server is always included."
        />
        </fieldset>
      ) : null}
      <FormError error={save.error} known={["extraMx"]} />
      {canEdit ? (
        <div>
          <Button type="submit" busy={save.busy} disabled={!changed}>
            Save MTA-STS
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted">Only an organisation administrator can change this.</p>
      )}
    </form>
  );
}

/** MTA-STS for one domain: mode, extra MX hosts, and the records to publish. */
export function MtaStsCard({ domain, canEdit }: { domain: Domain; canEdit: boolean }) {
  const query = useQuery(`mta-sts:${domain.id}`, () => api.domainMailOps.mtaSts(domain.id));
  const [saved, setSaved] = useState<MtaSts | null>(null);
  return (
    <Card>
      <CardHeader
        title="MTA-STS"
        description="Asks other mail servers to deliver to this domain only over a secure, checked connection, so mail cannot be read or redirected on the way."
      />
      <div className="p-5">
        <QueryView query={query} compact>
          {(loaded) => {
            const data = saved ?? loaded;
            return (
              <div className="flex flex-col gap-5">
                {!data.domainVerified ? (
                  <Notice tone="warn" icon={CircleAlert}>
                    The policy is only published once the domain is verified.
                  </Notice>
                ) : null}
                <MtaStsForm key={data.updatedAt ?? "new"} domain={domain} data={data} canEdit={canEdit} onSaved={setSaved} />
                {data.mode !== "off" ? (
                  <>
                    <div className="flex flex-col gap-3 border-t border-line pt-5">
                      <p className="text-sm font-semibold">Add these records where you manage the domain&apos;s DNS</p>
                      <CopyValue label={`${data.records.host.type} record name`} value={data.records.host.name} copyLabel="Copy the MTA-STS host name" />
                      <CopyValue label="Points to" value={data.records.host.value} copyLabel="Copy the MTA-STS host target" />
                      <CopyValue label={`${data.records.txt.type} record name`} value={data.records.txt.name} copyLabel="Copy the MTA-STS record name" />
                      <CopyValue label="Value" value={data.records.txt.value} copyLabel="Copy the MTA-STS record value" />
                      <CopyValue label={`${data.records.tlsRpt.type} record name`} value={data.records.tlsRpt.name} copyLabel="Copy the TLS reports record name" />
                      <CopyValue label="Value" value={data.records.tlsRpt.value} copyLabel="Copy the TLS reports record value" />
                      <Notice tone="neutral" icon={Info}>
                        The id in the _mta-sts record changes whenever the policy changes. Update the record each time, or other servers
                        keep using the old policy. The DNS records tab checks all three.
                      </Notice>
                    </div>
                    {data.policy ? (
                      <div className="flex flex-col gap-2">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                          Policy file <Badge tone="brand" icon={ShieldCheck}>{MTA_STS_MODE_INFO[data.mode].label}</Badge>
                        </p>
                        <p className="break-all font-mono text-xs text-muted">{data.policyUrl}</p>
                        <pre className="overflow-x-auto rounded-2xl bg-blush p-4 font-mono text-[0.8125rem] leading-relaxed">{data.policy}</pre>
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            );
          }}
        </QueryView>
      </div>
    </Card>
  );
}

function SpamPolicyForm({ domain, data, onSaved }: { domain: Domain; data: QuarantinePolicy; onSaved: (next: QuarantinePolicy) => void }) {
  const toast = useToast();
  const [hold, setHold] = useState(data.mode === "hold");
  const [userRelease, setUserRelease] = useState(data.userRelease);
  const [digest, setDigest] = useState(data.digest);
  const [days, setDays] = useState(String(data.retentionDays));
  const [daysError, setDaysError] = useState<string | undefined>();
  const save = useAction((input: Parameters<typeof api.domainMailOps.saveQuarantinePolicy>[1]) =>
    api.domainMailOps.saveQuarantinePolicy(domain.id, input),
  );

  const submit = async () => {
    const problem = checkRetentionDays(days);
    setDaysError(problem ?? undefined);
    if (problem) return;
    const result = await save.run({ mode: hold ? "hold" : "refuse", userRelease, digest, retentionDays: Number(days.trim()) });
    if (result.ok) {
      toast("Spam handling saved.");
      onSaved(result.value);
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Switch
        label="Hold spam for review instead of refusing it"
        description="Mail with a very high spam score is normally refused while the sender is still connected, so they find out. When this is on it is kept in Held mail instead, where it can be delivered or deleted. Viruses and mail that fails the sender's own DMARC policy are always refused."
        checked={hold}
        onChange={setHold}
      />
      {hold ? (
        <>
          <Switch
            label="Let recipients deliver their own held mail"
            description="The daily summary then has a review link for each message. Without this, only administrators can deliver held mail."
            checked={userRelease}
            onChange={setUserRelease}
          />
          <Switch
            label="Send each recipient a daily summary"
            description="Sent in the morning (around 08:00 UTC) to anyone who had mail held since the last one."
            checked={digest}
            onChange={setDigest}
          />
          <TextField
            label="Keep held mail for"
            value={days}
            onChange={setDays}
            inputMode="numeric"
            suffix="days"
            error={daysError ?? save.error?.fields.retentionDays}
            hint="From 1 to 30 days. After that it is deleted, and the sender is not told."
            className="max-w-xs"
          />
        </>
      ) : null}
      <FormError error={save.error} known={["retentionDays"]} />
      <div>
        <Button type="submit" variant="outline" busy={save.busy}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** What happens to mail that would be refused as spam. Changes: owner and organisation administrators. */
export function SpamPolicyCard({ domain }: { domain: Domain }) {
  const query = useQuery(`quarantine-policy:${domain.id}`, () => api.domainMailOps.quarantinePolicy(domain.id));
  const [saved, setSaved] = useState<QuarantinePolicy | null>(null);
  return (
    <Card>
      <CardHeader title="Spam handling" />
      <div className="p-5">
        <QueryView query={query} compact>
          {(loaded) => {
            const data = saved ?? loaded;
            return <SpamPolicyForm key={data.updatedAt ?? "new"} domain={domain} data={data} onSaved={setSaved} />;
          }}
        </QueryView>
      </div>
    </Card>
  );
}

/** This domain's own outbound relay, falling back to the server-wide one. */
export function DomainRelayCard({ domain, canEdit }: { domain: Domain; canEdit: boolean }) {
  const query = useQuery(`domain-relay:${domain.id}`, () => api.domainMailOps.relay(domain.id));
  return (
    <Card>
      <CardHeader title="Outbound relay" description="Send this domain's outgoing mail through a mail service of its own choosing." />
      <div className="p-5">
        <QueryView query={query} compact>
          {(data) => (
            <div className="flex flex-col gap-5">
              <p className="prose-body text-sm text-muted">
                {data.relay
                  ? `Mail from ${domain.displayName} leaves through ${data.relay.host}${data.relay.enabled ? "" : " (switched off at the moment)"}.`
                  : data.server
                    ? `This domain has no relay of its own, so its mail uses the server-wide relay, ${data.server.host}:${data.server.port}.`
                    : "This domain has no relay of its own and the server has none either, so its mail is delivered directly."}
              </p>
              <RelaySendingOnlyNote />
              <RelayEditor
                relay={data.relay}
                canEdit={canEdit}
                what="this domain's relay"
                defaultFrom={`postmaster@${domain.name}`}
                onSave={(input) => api.domainMailOps.saveRelay(domain.id, input)}
                onRemove={() => api.domainMailOps.removeRelay(domain.id)}
                onTest={(input) => api.domainMailOps.testRelay(domain.id, input)}
                onChanged={query.reload}
              />
            </div>
          )}
        </QueryView>
      </div>
    </Card>
  );
}
