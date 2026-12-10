"use client";

import { Ban, CircleAlert, CircleCheck, CircleX, Clock, Info, RotateCw } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { DnsRecord, DnsStatus, Domain, DomainStatus, Organization } from "@/lib/api/types";
import { relativeTime } from "@/lib/format";
import { useAction, useInterval, useQuery } from "@/lib/hooks";
import { checkDomainName, checkQuotaMb, collect, normaliseDomainName } from "@/lib/validate";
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
      organizationId: organizationId ? null : "Choose the organisation this domain belongs to.",
      name: checkDomainName(name),
      defaultQuotaMb: checkQuotaMb(quota),
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await create.run({ organizationId, name: normaliseDomainName(name), defaultQuotaMb: Number(quota) });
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

export function verificationRecord(domain: Pick<Domain, "name" | "verificationToken">) {
  // Fixed by the contract: TXT at _rexo-verify.<domain> with value rexo-verify=<token>.
  return { type: "TXT", name: `_rexo-verify.${domain.name}`, value: `rexo-verify=${domain.verificationToken}` };
}

export function VerifyPanel({ domain, onVerified }: { domain: Domain; onVerified: (domain: Domain) => void }) {
  const record = verificationRecord(domain);
  const [notFound, setNotFound] = useState(false);
  const check = useAction(async () => {
    setNotFound(false);
    try {
      await api.domains.verify(domain.id);
    } catch (caught) {
      // Some APIs answer "not found yet" with an error status. Fall through and
      // look at the domain itself; rethrow only if that also fails.
      const fresh = await api.domains.get(domain.id).catch(() => null);
      if (!fresh || fresh.status !== "verified") throw caught;
      return fresh;
    }
    return api.domains.get(domain.id);
  });

  const run = async () => {
    const result = await check.run();
    if (!result.ok) return;
    if (result.value.status === "verified") onVerified(result.value);
    else setNotFound(true);
  };

  return (
    <div className="flex flex-col gap-5">
      <p className="prose-body text-[0.95rem] text-ink/85">
        Sign in to the company where you manage <strong className="font-semibold text-ink">{domain.name}</strong> (your domain registrar or DNS
        provider) and add one new record with the values below. It proves the domain is yours. It does not change how your mail or website
        work.
      </p>
      <div className="grid gap-4">
        <CopyValue label="Type" value={record.type} copyLabel="Copy record type" />
        <CopyValue label="Name (or host)" value={record.name} copyLabel="Copy record name" />
        <CopyValue label="Value" value={record.value} copyLabel="Copy record value" />
      </div>
      <Notice tone="neutral" icon={Info}>
        Some providers add the domain for you. If the name ends up as <code className="font-mono text-xs">_rexo-verify.{domain.name}.{domain.name}</code>,
        enter only <code className="font-mono text-xs">_rexo-verify</code> as the name.
      </Notice>
      {notFound ? (
        <Notice tone="warn" icon={CircleAlert} title="The record was not found yet">
          New DNS records usually appear within a few minutes, but can take up to an hour. Check that the name and value match exactly, wait a
          little, then check again.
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

const RECORD_INFO: Record<string, { title: string; purpose: string; dnsType: string }> = {
  MX: { title: "MX", purpose: "Tells other mail servers where to deliver mail for this domain.", dnsType: "MX" },
  SPF: { title: "SPF", purpose: "Lists the servers allowed to send mail for this domain.", dnsType: "TXT" },
  DKIM: { title: "DKIM", purpose: "A signature that lets receivers confirm a message really came from you.", dnsType: "TXT" },
  DMARC: { title: "DMARC", purpose: "Tells receivers what to do with mail that fails the SPF and DKIM checks.", dnsType: "TXT" },
  PTR: { title: "Reverse DNS (PTR)", purpose: "Links your server's IP address back to its name. Many receivers reject mail without it.", dnsType: "PTR" },
};

function DnsStatusBadge({ status }: { status: DnsStatus }) {
  if (status === "ok") {
    return (
      <Badge tone="pass" icon={CircleCheck}>
        Correct
      </Badge>
    );
  }
  if (status === "mismatch") {
    return (
      <Badge tone="warn" icon={CircleAlert}>
        Different value found
      </Badge>
    );
  }
  return (
    <Badge tone="danger" icon={CircleX}>
      Missing
    </Badge>
  );
}

function DnsRecordCard({ record }: { record: DnsRecord }) {
  const info = RECORD_INFO[record.type] ?? { title: record.type, purpose: "", dnsType: record.type };
  const isPtr = record.type === "PTR";
  return (
    <Card as="li" className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 className="heading text-base">{info.title}</h3>
          {info.purpose ? <p className="prose-body mt-1 text-sm text-muted">{info.purpose}</p> : null}
        </div>
        <DnsStatusBadge status={record.status} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <CopyValue label={`${info.dnsType} record name`} value={record.name} copyLabel={`Copy the ${info.title} record name`} />
        <CopyValue label="Expected value" value={record.expected} copyLabel={`Copy the expected ${info.title} value`} />
      </div>

      <div className="mt-4">
        <p className="label text-[0.6875rem] text-muted">Found in DNS</p>
        {record.found.length === 0 ? (
          <p className="mt-1 text-sm text-muted">Nothing found.</p>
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

      {record.status !== "ok" ? (
        <Notice tone={record.status === "mismatch" ? "warn" : "danger"} icon={Info} title="How to fix this" className="mt-4">
          {record.help || "Add or correct this record where you manage the domain's DNS, then check again."}
          {isPtr ? " Reverse DNS is set in your server provider's control panel, not in the domain's DNS records." : ""}
        </Notice>
      ) : null}
    </Card>
  );
}

const RECHECK_SECONDS = 30;
const MAX_AUTO_CHECKS = 20;

/** Expected and found DNS records for a domain, with re-checking. */
export function DnsPanel({ domainId, onAllCorrect }: { domainId: string; onAllCorrect?: (ok: boolean) => void }) {
  const [autoChecks, setAutoChecks] = useState(0);
  const dns = useQuery(`dns:${domainId}`, async () => {
    const report = await api.domains.dns(domainId);
    onAllCorrect?.(report.records.length > 0 && report.records.every((record) => record.status === "ok"));
    return report;
  });
  const outstanding = dns.data ? dns.data.records.filter((record) => record.status !== "ok").length : 0;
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
                <DnsRecordCard key={`${record.type}:${record.name}`} record={record} />
              ))}
            </ul>
          </div>
        );
      }}
    </QueryView>
  );
}
