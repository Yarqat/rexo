"use client";

import Link from "next/link";
import {
  ArrowLeftRight,
  ArrowRight,
  AtSign,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Clock,
  ExternalLink,
  Globe,
  Inbox,
  Info,
  LockKeyhole,
  MailCheck,
  MemoryStick,
  Network,
  Send,
  type LucideIcon,
} from "lucide-react";
import { HowToFix } from "@/components/help-link";
import { Badge, Button, buttonClass, Card, CopyButton, Spinner, cx } from "@/components/ui";
import type { SetupChecklist, SetupItem, SetupItemId } from "@/lib/api/system";
import { allCommands, helpFor, linksFor, pillFor, reverseDnsSteps } from "@/lib/setup-checklist";

const ICONS: Record<SetupItemId, LucideIcon> = {
  hostname: Globe,
  reverse_dns: ArrowLeftRight,
  firewall: Network,
  port25_out: Send,
  certificate: LockKeyhole,
  domain: AtSign,
  mailbox: Inbox,
  test_email: MailCheck,
  time_sync: Clock,
  memory: MemoryStick,
};

export function StatusPill({ item }: { item: Pick<SetupItem, "status" | "checking"> }) {
  const pill = pillFor(item);
  if (pill.label === "Checking") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-brand-tint px-2.5 py-1 text-xs font-semibold text-brand-text">
        <Spinner className="size-3.5" />
        Checking
      </span>
    );
  }
  const icon = item.status === "ok" ? CircleCheck : item.status === "warn" ? CircleAlert : item.status === "todo" ? Circle : CircleDashed;
  return (
    <Badge tone={pill.tone} icon={icon}>
      {pill.label}
    </Badge>
  );
}

function StatusMark({ item, index }: { item: SetupItem; index: number | null }) {
  const base = "grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold";
  if (item.status === "ok") {
    return (
      <span className={cx(base, "bg-pass-tint text-pass")} aria-hidden>
        <CircleCheck className="size-4.5" />
      </span>
    );
  }
  const Icon = ICONS[item.id];
  return (
    <span className={cx(base, item.status === "warn" ? "bg-warn-tint text-warn" : "bg-blush text-muted")} aria-hidden>
      {index !== null ? <span className="nums">{index}</span> : <Icon className="size-4" />}
    </span>
  );
}

/** A value with its own Copy button, on one line where it fits. */
function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-xl border border-line bg-blush px-3 py-2">
      <span className="label w-14 shrink-0 text-[0.6875rem] text-muted">{label}</span>
      <code className="min-w-0 flex-1 break-all font-mono text-[0.8125rem]">{value}</code>
      <CopyButton value={value} label={`Copy ${label.toLowerCase()}: ${value}`} />
    </div>
  );
}

function Records({ item }: { item: SetupItem }) {
  if (item.records.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {item.records.map((record) => (
        <div key={`${record.type}:${record.name}`} className="flex flex-col gap-1.5">
          <p className="text-sm font-semibold">
            {record.type === "PTR" ? "Reverse DNS to set at your server provider" : `${record.type} record to add at your DNS provider`}
          </p>
          <CopyRow label={record.type === "PTR" ? "Address" : "Name"} value={record.name} />
          {record.type !== "PTR" ? <CopyRow label="Type" value={record.type} /> : null}
          <CopyRow label={record.type === "PTR" ? "Set to" : "Value"} value={record.value} />
        </div>
      ))}
    </div>
  );
}

function Facts({ item }: { item: SetupItem }) {
  if (item.facts.length === 0) return null;
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
      {item.facts.map((fact) => (
        <div key={fact.label} className="contents">
          <dt className="text-muted">{fact.label}</dt>
          <dd className="flex min-w-0 items-center gap-1.5 font-medium">
            {fact.ok === true ? <CircleCheck className="size-4 shrink-0 text-pass" aria-label="Right" /> : null}
            {fact.ok === false ? <CircleAlert className="size-4 shrink-0 text-warn" aria-label="Needs attention" /> : null}
            <span className="min-w-0 break-all font-mono text-[0.8125rem]">{fact.value}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function Commands({ item }: { item: SetupItem }) {
  if (item.commands.length === 0 || item.status === "ok") return null;
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <span className="text-sm font-semibold">{item.commands.length === 1 ? "Command to run on the server" : "Commands to run on the server"}</span>
        <CopyButton value={allCommands(item.commands)} label={item.commands.length === 1 ? "Copy the command" : "Copy all commands"} />
      </div>
      <pre className="max-h-60 overflow-auto rounded-xl border border-line bg-blush px-3 py-2.5 font-mono text-[0.8125rem] leading-relaxed">
        {item.commands.join("\n")}
      </pre>
    </div>
  );
}

function Ports({ item }: { item: SetupItem }) {
  if (item.ports.length === 0 || item.status === "ok") return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm font-semibold">TCP ports</span>
      {item.ports.map((port) => (
        <span key={port} className="nums rounded-full border border-line-strong px-2.5 py-0.5 font-mono text-xs">
          {port}
        </span>
      ))}
    </div>
  );
}

function ItemExtras({ item, checklist }: { item: SetupItem; checklist: SetupChecklist }) {
  if (item.id === "reverse_dns" && item.status !== "ok") {
    const ip = item.records[0]?.name ?? checklist.ipv4 ?? "your server's IPv4 address";
    return (
      <details className="group rounded-xl border border-line px-4 py-3 text-sm">
        <summary className="cursor-pointer font-semibold marker:text-muted">Where to find it at common providers</summary>
        <ul className="prose-body mt-2 flex flex-col gap-1.5 text-muted">
          {reverseDnsSteps(ip, checklist.hostname).map((row) => (
            <li key={row.provider}>
              <span className="font-semibold text-ink">{row.provider}:</span> {row.steps}
            </li>
          ))}
          <li>Elsewhere, search your provider&apos;s help for &ldquo;reverse DNS&rdquo; or &ldquo;PTR&rdquo;. Some providers set it only on request.</li>
        </ul>
      </details>
    );
  }
  // The installer's own advice may already say this.
  if (item.id === "firewall" && item.status !== "ok" && !/security group/i.test(item.fix ?? "")) {
    return (
      <p className="prose-body flex gap-2 text-sm text-muted">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        Many providers also have a firewall of their own in their control panel (a cloud firewall or security group). Open the same ports there.
      </p>
    );
  }
  return null;
}

/** After "Open webmail": the owner can tick the test message by hand. */
function TestSentButton({ item, checklist, onTestSent, testBusy }: { item: SetupItem; checklist: SetupChecklist; onTestSent?: () => void; testBusy?: boolean }) {
  if (item.id !== "test_email" || item.status === "ok" || !checklist.mailbox || !onTestSent) return null;
  return (
    <Button variant="outline" size="sm" busy={testBusy} onClick={onTestSent}>
      I sent a test email
    </Button>
  );
}

export function ChecklistItemCard({
  item,
  index,
  checklist,
  onTestSent,
  testBusy,
}: {
  item: SetupItem;
  /** The step number, or null for a note. */
  index: number | null;
  checklist: SetupChecklist;
  onTestSent?: () => void;
  testBusy?: boolean;
}) {
  const help = helpFor(item);
  const links = linksFor(item, checklist);
  const open = item.status !== "ok";
  return (
    <li>
      <Card as="section" className={cx("p-4 sm:p-5", item.status === "warn" && "border-warn/40")}>
        <div className="flex items-start gap-3.5">
          <StatusMark item={item} index={index} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              <h3 className="heading pt-1 text-[1.0625rem]">{item.title}</h3>
              <StatusPill item={item} />
            </div>
            <p className="prose-body mt-1.5 text-[0.95rem] text-muted">{item.detail}</p>
            {open || item.facts.length > 0 ? (
              <div className="mt-4 flex flex-col gap-4">
                <Facts item={item} />
                {open ? <Records item={item} /> : null}
                {open && item.fix ? (
                  <div className="rounded-xl bg-blush px-4 py-3 text-sm">
                    <p className="font-semibold">What to do</p>
                    <p className="prose-body mt-0.5 text-ink/85">{item.fix}</p>
                  </div>
                ) : null}
                <Ports item={item} />
                <Commands item={item} />
                <ItemExtras item={item} checklist={checklist} />
              </div>
            ) : null}
            {links.length > 0 || help ? (
              <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                {links.map((link) =>
                  link.external ? (
                    <a key={link.href} href={link.href} target="_blank" rel="noopener noreferrer" className={buttonClass(link.primary ? "ink" : "outline", "sm")}>
                      {link.label}
                      <ExternalLink className="size-3.5" aria-hidden />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  ) : (
                    <Link key={link.href} href={link.href} className={buttonClass(link.primary ? "ink" : "outline", "sm")}>
                      {link.label}
                      <ArrowRight className="size-3.5" aria-hidden />
                    </Link>
                  ),
                )}
                <TestSentButton item={item} checklist={checklist} onTestSent={onTestSent} testBusy={testBusy} />
                {help ? <HowToFix href={help} /> : null}
              </div>
            ) : null}
            {item.id === "test_email" && item.status !== "ok" && checklist.mailbox ? (
              <p className="prose-body mt-2 text-sm text-muted">It is also ticked on its own once the message trace shows the message reaching another provider.</p>
            ) : null}
          </div>
        </div>
      </Card>
    </li>
  );
}
