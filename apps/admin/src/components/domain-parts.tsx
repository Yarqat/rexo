"use client";

import { Ban, CircleAlert, CircleCheck, CircleHelp, CircleX, Clock, Info, RotateCw } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { DnsRecord, Domain, DomainStatus, DomainVerifyResult, Organization } from "@/lib/api/types";
import { relativeTime } from "@/lib/format";
import { dnsRecordHelpUrl } from "@/lib/help";
import { useAction, useInterval, useQuery } from "@/lib/hooks";
import { checkDomainName, checkQuotaMb, collect, normaliseDomainName } from "@/lib/validate";
import { HowToFix } from "./help-link";
import { QueryView } from "./states";
import { Badge, Button, Card, CopyValue, FormError, Notice, SelectField, TextField } from "./ui";

export function DomainStatusBadge({ status }: { status: DomainStatus }) {
  if (status === "verified") {
    return (
      <Badge tone="pass" icon={CircleCheck}>
        Verified
      </Badge>
    );
  }
  if (status === "suspended") {
    return (
      <Badge tone="danger" icon={Ban}>
        Suspended
      </Badge>
    );
  }
  return (
    <Badge tone="warn" icon={Clock}>
      Not verified yet
    </Badge>
  );
}

/* Adding a domain */

export function DomainCreateForm({
  organizations,
  defaultOrganizationId,
  onCreated,
  submitLabel = "Add domain",
}: {
  organizations: Organization[];
  defaultOrganizationId?: string;
  onCreated: (domain: Domain) => void;
  submitLabel?: string;
}) {
  const [organizationId, setOrganizationId] = useState(defaultOrganizationId || (organizations.length === 1 ? organizations[0].id : ""));
  const [name, setName] = useState("");
  const [quota, setQuota] = useState("1024");
  const [errors, setErrors] = useState<Partial<Record<"organizationId" | "name" | "defaultQuotaMb", string>>>({});
  const create = useAction(api.domains.create);

  const submit = async () => {
    const checked = collect({
      // With one organisation the API picks it; with several the person must choose.
      organizationId: organizationId || organizations.length <= 1 ? null : "Choose the organisation this domain belongs to.",
      name: checkDomainName(name),
      defaultQuotaMb: checkQuotaMb(quota),
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await create.run({
      ...(organizationId ? { organizationId } : {}),
      name: normaliseDomainName(name),
      defaultQuotaMb: Number(quota),
    });
    if (result.ok) onCreated(result.value);
  };

  const fieldError = (field: "organizationId" | "name" | "defaultQuotaMb") => errors[field] ?? create.error?.fields[field];

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {organizations.length > 1 ? (
        <SelectField
          label="Organisation"
          value={organizationId}
          onChange={setOrganizationId}
          placeholder="Choose an organisation"
          options={organizations.map((org) => ({ value: org.id, label: org.name }))}
          error={fieldError("organizationId")}
          hint="The company or client that owns this domain."
        />
      ) : null}
      <TextField
        label="Domain name"
        value={name}
        onChange={setName}
        placeholder="example.org"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        inputMode="url"
        error={fieldError("name")}
        hint="The part after the @ sign in your email addresses. You must be able to change its DNS records."
      />
      <TextField
        label="Space for each new mailbox"
        value={quota}
        onChange={setQuota}
        inputMode="numeric"
        suffix="MB"
        error={fieldError("defaultQuotaMb")}
        hint="1024 MB is 1 GB. Enter 0 for no limit. You can change this for any single mailbox later."
      />
      <FormError error={create.error} known={["organizationId", "name", "defaultQuotaMb"]} />
      <div>
        <Button type="submit" busy={create.busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

/* Proving ownership */

export function VerifyPanel({ domain, onVerified }: { domain: Domain; onVerified: (domain: Domain) => void }) {
  // The API hands over the exact record to publish; nothing is worked out here.
  const record = domain.verification;
  const [outcome, setOutcome] = useState<DomainVerifyResult | null>(null);
  const check = useAction(api.domains.verify);

  const run = async () => {
    setOutcome(null);
    const result = await check.run(domain.id);
    if (!result.ok) return;
    if (result.value.verified) onVerified(result.value);
    else setOutcome(result.value);
  };

  return (
    <div className="flex flex-col gap-5">
      <p className="prose-body text-[0.95rem] text-ink/85">
        Sign in to the company where you manage <strong className="font-semibold text-ink">{domain.displayName}</strong> (your domain
        registrar or DNS provider) and add one new record with the values below. It proves the domain is yours. It does not change how your
        mail or website work. Its mailboxes can sign in only once the domain is verified. A domain that is not verified within 7 days of
        being added is removed, together with any mailboxes and aliases made for it.
      </p>
      <div className="grid gap-4">
        <CopyValue label="Type" value="TXT" copyLabel="Copy record type" />
        <CopyValue label="Name (or host)" value={record.name} copyLabel="Copy record name" />
        <CopyValue label="Value" value={record.value} copyLabel="Copy record value" />
      </div>
      <Notice tone="neutral" icon={Info}>
        Some providers add the domain for you. If the name ends up as <code className="font-mono text-xs">_rexo-verify.{domain.name}.{domain.name}</code>,
        enter only <code className="font-mono text-xs">_rexo-verify</code> as the name.
      </Notice>
      {outcome ? (
        <Notice tone="warn" icon={CircleAlert} title="Not verified yet">
          {outcome.message}
          {outcome.found.length > 0 ? (
            <div className="mt-2">
              <p className="font-semibold">Found at that name:</p>
              <ul className="mt-1 flex flex-col gap-1">
                {outcome.found.map((value, index) => (
                  <li key={index} className="break-all font-mono text-xs">
                    {value}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Notice>
      ) : null}
      <FormError error={check.error} />
      <div>
        <Button icon={RotateCw} busy={check.busy} onClick={() => void run()}>
          Check now
        </Button>
      </div>
    </div>
  );
}

/* DNS health */

const RECORD_INFO: Record<DnsRecord["type"], { title: string; purpose: string }> = {
  MX: { title: "MX", purpose: "Tells other mail servers where to deliver mail for this domain." },
  SPF: { title: "SPF", purpose: "Lists the servers allowed to send mail for this domain." },
  DKIM: { title: "DKIM", purpose: "A signature that lets receivers confirm a message really came from you." },
  DMARC: { title: "DMARC", purpose: "Tells receivers what to do with mail that fails the SPF and DKIM checks." },
  PTR: { title: "Reverse DNS (PTR)", purpose: "Links your server's IP address back to its name. Many receivers reject mail without it." },
  // mail-ops
  "TLS-RPT": { title: "TLS reports", purpose: "Asks other mail servers to report problems with secure connections to this server." },
  "MTA-STS": { title: "MTA-STS", purpose: "Tells other mail servers that this domain publishes a policy requiring secure delivery." },
  "MTA-STS host": { title: "MTA-STS address", purpose: "The name the MTA-STS policy file is served from. It must point to this server." },
};

function DnsStatusBadge({ record }: { record: DnsRecord }) {
  if (record.lookupFailed) {
    // "Missing" would be a guess: DNS never answered.
    return (
      <Badge tone="neutral" icon={CircleHelp}>
        Could not check
      </Badge>
    );
  }
  if (record.status === "ok") {
    return (
      <Badge tone="pass" icon={CircleCheck}>
        Correct
      </Badge>
    );
  }
  if (record.status === "mismatch") {
    return (
      <Badge tone="warn" icon={CircleAlert}>
        Needs changing
      </Badge>
    );
  }
  return (
    <Badge tone="danger" icon={CircleX}>
      Missing
    </Badge>
  );
}

/** One DNS record with its expected and found values. Also used for campaign sending domains. */
export function DnsRecordCard({ record }: { record: DnsRecord }) {
  const info = RECORD_INFO[record.type] ?? { title: record.type, purpose: "" };
  const ok = record.status === "ok" && !record.lookupFailed;
  return (
    <Card as="li" className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="heading text-base">{info.title}</h3>
          {info.purpose ? <p className="prose-body mt-1 text-sm text-muted">{info.purpose}</p> : null}
        </div>
        <DnsStatusBadge record={record} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <CopyValue label={`${record.recordType} record name`} value={record.name} copyLabel={`Copy the ${info.title} record name`} />
        {record.expected ? (
          <CopyValue label="Expected value" value={record.expected} copyLabel={`Copy the expected ${info.title} value`} />
        ) : null}
      </div>

      <div className="mt-4">
        <p className="label text-[0.6875rem] text-muted">Found in DNS</p>
        {record.found.length === 0 ? (
          <p className="mt-1 text-sm text-muted">{record.lookupFailed ? "DNS did not answer." : "Nothing found."}</p>
        ) : (
          <ul className="mt-1 flex flex-col gap-1">
            {record.found.map((value, index) => (
              <li key={index} className="break-all font-mono text-[0.8125rem] leading-relaxed">
                {value}
              </li>
            ))}
          </ul>
        )}
      </div>

      {record.help ? (
        ok ? (
          <p className="prose-body mt-4 text-sm text-muted">{record.help}</p>
        ) : (
          <Notice
            tone={record.lookupFailed ? "neutral" : record.status === "mismatch" ? "warn" : "danger"}
            icon={Info}
            title={record.lookupFailed ? "This could not be checked" : "How to fix this"}
            className="mt-4"
          >
            {record.help}
            {record.lookupFailed ? null : (
              <>
                {" "}
                <HowToFix href={dnsRecordHelpUrl(record)} label="Step-by-step guide" />
              </>
            )}
          </Notice>
        )
      ) : null}
    </Card>
  );
}

/** A record only counts as correct when DNS answered and the answer matched. */
export function isCorrect(record: DnsRecord): boolean {
  return record.status === "ok" && !record.lookupFailed;
}

const RECHECK_SECONDS = 30;
const MAX_AUTO_CHECKS = 20;

/** Expected and found DNS records for a domain, with re-checking. */
export function DnsPanel({ domainId, onAllCorrect }: { domainId: string; onAllCorrect?: (ok: boolean) => void }) {
  const [autoChecks, setAutoChecks] = useState(0);
  const dns = useQuery(`dns:${domainId}`, async () => {
    const report = await api.domains.dns(domainId);
    onAllCorrect?.(report.records.length > 0 && report.records.every(isCorrect));
    return report;
  });
  const outstanding = dns.data ? dns.data.records.filter((record) => !isCorrect(record)).length : 0;
  const auto = outstanding > 0 && autoChecks < MAX_AUTO_CHECKS && !dns.error;

  useInterval(
    () => {
      setAutoChecks((n) => n + 1);
      dns.reload();
    },
    RECHECK_SECONDS * 1000,
    auto,
  );

  return (
    <QueryView query={dns}>
      {(report) => {
        const total = report.records.length;
        const correct = total - outstanding;
        return (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0" aria-live="polite">
                <p className="text-[0.95rem] font-semibold">
                  {total === 0
                    ? "The server did not list any records for this domain"
                    : outstanding === 0
                      ? `All ${total} records are correct`
                      : `${correct} of ${total} records are correct`}
                </p>
                <p className="mt-0.5 text-sm text-muted">
                  Last checked {relativeTime(report.checkedAt)}.
                  {auto ? ` Checking again every ${RECHECK_SECONDS} seconds.` : ""}
                  {outstanding > 0 && !auto ? " Automatic checking has paused." : ""}
                </p>
              </div>
              <Button
                variant="outline"
                icon={RotateCw}
                busy={dns.refreshing}
                onClick={() => {
                  setAutoChecks(0);
                  dns.reload();
                }}
              >
                Check again
              </Button>
            </div>
            {outstanding > 0 ? (
              <Notice tone="neutral" icon={Info}>
                Add each record below where you manage the domain&apos;s DNS. Changes can take from a few minutes to an hour to be seen. Mail
                may be rejected or marked as spam by other providers until every record is correct.
              </Notice>
            ) : null}
            <ul className="flex flex-col gap-4">
              {report.records.map((record) => (
                <DnsRecordCard key={record.type} record={record} />
              ))}
            </ul>
          </div>
        );
      }}
    </QueryView>
  );
}
