"use client";

import { BarChart3, CircleAlert, Info, Lock, Server } from "lucide-react";
import { useState } from "react";
import { EmptyState, ErrorState, QueryView } from "@/components/states";
import { DataTable, Pagination, type Column } from "@/components/table";
import { Badge, Card, CardHeader, CopyValue, Notice, cx } from "@/components/ui";
import { api } from "@/lib/api";
import type { DmarcReportItem, DmarcSource, DmarcSummary, Domain, ReportDays, TlsSummary } from "@/lib/api";
import { formatCount, formatDate, formatDateTime, relativeTime } from "@/lib/format";
import { useQuery } from "@/lib/hooks";
import { percent, tlsResultLabel } from "@/lib/mail-ops";

const DAY_CHOICES: ReportDays[] = [7, 30, 90];

function DaySwitch({ value, onChange }: { value: ReportDays; onChange: (days: ReportDays) => void }) {
  return (
    <div role="radiogroup" aria-label="Period" className="inline-flex rounded-full border border-line-strong bg-surface p-0.5">
      {DAY_CHOICES.map((days) => (
        <button
          key={days}
          type="button"
          role="radio"
          aria-checked={value === days}
          onClick={() => onChange(days)}
          className={cx(
            "rounded-full px-3 py-1.5 text-sm font-semibold transition-colors",
            value === days ? "bg-ink text-bg" : "text-muted hover:text-ink",
          )}
        >
          {days} days
        </button>
      ))}
    </div>
  );
}

function Stat({ label, value, detail, tone }: { label: string; value: string; detail?: string; tone?: "pass" | "danger" }) {
  return (
    <div className="min-w-0 rounded-2xl border border-line p-4">
      <p className="label text-[0.6875rem] text-muted">{label}</p>
      <p className={cx("nums mt-1 text-xl font-semibold", tone === "pass" && "text-pass", tone === "danger" && "text-danger")}>{value}</p>
      {detail ? <p className="mt-0.5 text-xs text-muted">{detail}</p> : null}
    </div>
  );
}

/** One bar per day: the passing share in green, the failing share in red. */
function DailyBars({ daily }: { daily: DmarcSummary["daily"] }) {
  const max = Math.max(1, ...daily.map((day) => day.messages));
  return (
    <ul className="flex flex-col gap-1.5" aria-label="Messages per day">
      {daily.map((day) => (
        <li key={day.date} className="grid grid-cols-[5.5rem_1fr_4.5rem] items-center gap-3 text-[0.8125rem]">
          <span className="text-muted">{formatDate(`${day.date}T12:00:00Z`)}</span>
          <span className="flex h-2.5 overflow-hidden rounded-full bg-blush" style={{ width: `${Math.max(2, (day.messages / max) * 100)}%` }}>
            <span className="h-full bg-pass" style={{ width: `${percent(day.passed, day.messages)}%` }} />
            <span className="h-full flex-1 bg-danger" />
          </span>
          <span className="nums text-right">
            {formatCount(day.messages)}
            <span className="sr-only">
              {" "}
              messages, {formatCount(day.passed)} passed, {formatCount(day.failed)} failed
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const SOURCE_COLUMNS: Column<DmarcSource>[] = [
  {
    id: "source",
    header: "Sending address",
    cell: (source) => (
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2">
          <span className="break-all font-mono text-[0.8125rem]">{source.sourceIp}</span>
          {source.thisServer ? (
            <Badge tone="brand" icon={Server}>
              This server
            </Badge>
          ) : null}
        </p>
        {source.headerFrom.length > 0 ? <p className="mt-0.5 break-all text-xs text-muted">From {source.headerFrom.join(", ")}</p> : null}
        <p className="mt-0.5 text-xs text-muted md:hidden">
          {formatCount(source.messages)} messages, {percent(source.passed, source.messages)}% passed
        </p>
      </div>
    ),
  },
  { id: "messages", header: "Messages", align: "right", hideBelow: "md", cell: (source) => <span className="nums">{formatCount(source.messages)}</span> },
  {
    id: "passed",
    header: "Passed",
    align: "right",
    hideBelow: "md",
    cell: (source) => (
      <span className={cx("nums", source.failed > 0 && source.passed === 0 && "text-danger")}>{percent(source.passed, source.messages)}%</span>
    ),
  },
  { id: "dkim", header: "DKIM aligned", align: "right", hideBelow: "lg", cell: (source) => <span className="nums">{percent(source.dkimAligned, source.messages)}%</span> },
  { id: "spf", header: "SPF aligned", align: "right", hideBelow: "lg", cell: (source) => <span className="nums">{percent(source.spfAligned, source.messages)}%</span> },
  { id: "reporters", header: "Reported by", hideBelow: "lg", cell: (source) => <span className="text-[0.8125rem] text-muted">{source.reporters.join(", ")}</span> },
];

const REPORT_COLUMNS: Column<DmarcReportItem>[] = [
  {
    id: "reporter",
    header: "From",
    cell: (report) => (
      <div className="min-w-0">
        <p className="font-semibold">{report.reporter}</p>
        <p className="text-xs text-muted">
          {formatDate(report.rangeBegin)} to {formatDate(report.rangeEnd)}
        </p>
      </div>
    ),
  },
  { id: "messages", header: "Messages", align: "right", cell: (report) => <span className="nums">{formatCount(report.messages)}</span> },
  {
    id: "failed",
    header: "Failed",
    align: "right",
    hideBelow: "sm",
    cell: (report) => <span className={cx("nums", report.failed > 0 && "text-danger")}>{formatCount(report.failed)}</span>,
  },
  { id: "policy", header: "Policy", hideBelow: "md", cell: (report) => <span className="font-mono text-[0.8125rem]">p={report.policy || "?"}</span> },
  {
    id: "received",
    header: "Received",
    hideBelow: "md",
    cell: (report) => (
      <span className="whitespace-nowrap text-muted" title={formatDateTime(report.receivedAt)}>
        {relativeTime(report.receivedAt)}
      </span>
    ),
  },
];

function DmarcRecordHelp({ summary }: { summary: DmarcSummary }) {
  return (
    <div className="grid gap-3">
      <CopyValue label="Reports address" value={summary.reportAddress} copyLabel="Copy the DMARC reports address" />
      <CopyValue label="Suggested DMARC record (TXT)" value={summary.suggestedRecord} copyLabel="Copy the suggested DMARC record" />
    </div>
  );
}

function DmarcReportList({ domainId }: { domainId: string }) {
  const [page, setPage] = useState(1);
  const list = useQuery(`dmarc-reports:${domainId}:${page}`, () => api.domainMailOps.dmarcReports(domainId, { page, pageSize: 10 }));
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} compact />;
  if (!list.data) return <p className="px-5 py-6 text-sm text-muted">Loading reports…</p>;
  if (list.data.total === 0) return <p className="px-5 py-6 text-sm text-muted">No reports received yet.</p>;
  return (
    <>
      <DataTable columns={REPORT_COLUMNS} rows={list.data.items} rowKey={(r) => r.id} caption="DMARC reports received" dim={list.refreshing} />
      <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} disabled={list.refreshing} />
    </>
  );
}

function DmarcView({ summary, domainId }: { summary: DmarcSummary; domainId: string }) {
  const { totals } = summary;
  if (totals.messages === 0) {
    return (
      <Card>
        <CardHeader title="DMARC reports" />
        <EmptyState icon={BarChart3} title="No DMARC reports in this period" compact>
          Other mail providers send a daily summary of the mail they saw claiming to be from this domain. To receive them here, put the
          address below in the rua= part of the domain&apos;s DMARC record. The first reports usually arrive within two days.
        </EmptyState>
        <div className="border-t border-line p-5">
          <DmarcRecordHelp summary={summary} />
        </div>
      </Card>
    );
  }
  return (
    <>
      <Card>
        <CardHeader
          title="DMARC results"
          description={`From ${summary.reporters.length} provider${summary.reporters.length === 1 ? "" : "s"}. Last report ${relativeTime(summary.lastReportAt)}.`}
        />
        <div className="grid grid-cols-2 gap-3 p-5 lg:grid-cols-4">
          <Stat label="Messages" value={formatCount(totals.messages)} />
          <Stat label="Passed" value={`${percent(totals.passed, totals.messages)}%`} detail={formatCount(totals.passed)} tone="pass" />
          <Stat
            label="Failed"
            value={`${percent(totals.failed, totals.messages)}%`}
            detail={formatCount(totals.failed)}
            tone={totals.failed > 0 ? "danger" : undefined}
          />
          <Stat
            label="Aligned"
            value={`DKIM ${percent(totals.dkimAligned, totals.messages)}%`}
            detail={`SPF ${percent(totals.spfAligned, totals.messages)}%`}
          />
        </div>
        {summary.daily.length > 0 ? (
          <div className="border-t border-line p-5">
            <p className="label mb-3 text-[0.6875rem] text-muted">Messages per day (green passed, red failed)</p>
            <DailyBars daily={summary.daily} />
          </div>
        ) : null}
      </Card>

      {summary.unknownSenders.length > 0 ? (
        <Notice tone="warn" icon={CircleAlert} title={`${summary.unknownSenders.length} unknown sender${summary.unknownSenders.length === 1 ? "" : "s"}`}>
          These addresses sent mail claiming to be from this domain and failed both DKIM and SPF:{" "}
          <span className="break-all font-mono text-xs">{summary.unknownSenders.map((s) => s.sourceIp).join(", ")}</span>. If you use an outside
          service to send mail (a newsletter or shop system), add it to your SPF record and set up DKIM there. Otherwise this may be someone
          pretending to be you; a stricter DMARC policy (p=quarantine) tells receivers to reject it.
        </Notice>
      ) : null}

      <Card className="overflow-hidden">
        <CardHeader title="Where mail came from" description="Every address that sent mail as this domain, most messages first." />
        <DataTable columns={SOURCE_COLUMNS} rows={summary.sources} rowKey={(s) => s.sourceIp} caption="Sending addresses" />
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Reports received" />
        <DmarcReportList domainId={domainId} />
      </Card>

      <Card>
        <CardHeader title="Where reports are sent" />
        <div className="p-5">
          <DmarcRecordHelp summary={summary} />
        </div>
      </Card>
    </>
  );
}

function TlsView({ summary, domainName }: { summary: TlsSummary; domainName: string }) {
  const record = (
    <div className="grid gap-3">
      <CopyValue label="TXT record name" value={`_smtp._tls.${domainName}`} copyLabel="Copy the TLS reports record name" />
      <CopyValue label="Value" value={summary.suggestedRecord} copyLabel="Copy the TLS reports record value" />
    </div>
  );
  if (summary.totals.sessions === 0 && summary.reports.length === 0) {
    return (
      <Card>
        <CardHeader title="TLS reports" />
        <EmptyState icon={Lock} title="No TLS reports in this period" compact>
          Providers that support TLS reporting send a daily summary of how many of their connections to this server were secure, and what
          went wrong. Add the record below to receive them here.
        </EmptyState>
        <div className="border-t border-line p-5">{record}</div>
      </Card>
    );
  }
  const { totals } = summary;
  return (
    <Card className="overflow-hidden">
      <CardHeader title="TLS reports" description={`Secure connections to this server. Last report ${relativeTime(summary.lastReportAt)}.`} />
      <div className="grid grid-cols-2 gap-3 p-5 lg:grid-cols-3">
        <Stat label="Connections" value={formatCount(totals.sessions)} />
        <Stat label="Secure" value={`${percent(totals.success, totals.sessions)}%`} detail={formatCount(totals.success)} tone="pass" />
        <Stat
          label="Failed"
          value={formatCount(totals.failure)}
          detail={`${percent(totals.failure, totals.sessions)}%`}
          tone={totals.failure > 0 ? "danger" : undefined}
        />
      </div>
      {summary.failures.length > 0 ? (
        <div className="border-t border-line p-5">
          <p className="label mb-2 text-[0.6875rem] text-muted">What failed</p>
          <ul className="flex flex-col gap-2">
            {summary.failures.map((failure) => (
              <li key={`${failure.resultType} ${failure.receivingMx}`} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span className="min-w-0">
                  {tlsResultLabel(failure.resultType)}
                  {failure.receivingMx ? <span className="ml-1 break-all font-mono text-xs text-muted">at {failure.receivingMx}</span> : null}
                  <span className="block text-xs text-muted">Reported by {failure.reporters.join(", ")}</span>
                </span>
                <span className="nums text-danger">{formatCount(failure.sessions)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {summary.reports.length > 0 ? (
        <div className="border-t border-line p-5">
          <p className="label mb-2 text-[0.6875rem] text-muted">Recent reports</p>
          <ul className="flex flex-col gap-1.5 text-sm">
            {summary.reports.map((report) => (
              <li key={report.id} className="flex flex-wrap justify-between gap-2">
                <span>
                  {report.reporter} <span className="text-xs text-muted">{formatDate(report.rangeStart)}</span>
                </span>
                <span className="nums text-muted">
                  {formatCount(report.success)} secure, <span className={cx(report.failure > 0 && "text-danger")}>{formatCount(report.failure)} failed</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="border-t border-line p-5">{record}</div>
    </Card>
  );
}

/** The domain's Reports tab: DMARC results and TLS reports, over 7, 30 or 90 days. */
export function ReportsPanel({ domain }: { domain: Domain }) {
  const [days, setDays] = useState<ReportDays>(30);
  const dmarc = useQuery(`dmarc:${domain.id}:${days}`, () => api.domainMailOps.dmarc(domain.id, days));
  const tls = useQuery(`tls-reports:${domain.id}:${days}`, () => api.domainMailOps.tlsReports(domain.id, days));
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
          What other mail providers report about mail sent as {domain.displayName}, and about their connections to this server.
        </p>
        <DaySwitch value={days} onChange={setDays} />
      </div>
      <QueryView query={dmarc}>{(summary) => <DmarcView summary={summary} domainId={domain.id} />}</QueryView>
      <QueryView query={tls}>{(summary) => <TlsView summary={summary} domainName={domain.name} />}</QueryView>
      <Notice tone="neutral" icon={Info}>
        Reports are kept for 180 days. Figures come from the providers that send reports, so they do not cover every message.
      </Notice>
    </div>
  );
}
