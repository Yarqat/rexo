import { IsBoolean } from 'class-validator';

/** A DNS record to add or change at the DNS provider (A, AAAA) or the server provider (PTR). */
export class SetupRecordDto {
  type!: 'A' | 'AAAA' | 'PTR';
  /** The name the record is for: the host name, or the address for reverse DNS. */
  name!: string;
  /** What it should point to. */
  value!: string;
}

/** One fact behind an item, such as "A record: 203.0.113.10". */
export class SetupFactDto {
  label!: string;
  value!: string;
  /** True when this part is right, false when it is not, null when it is only information. */
  ok!: boolean | null;
}

export class SetupItemDto {
  /**
   * hostname, reverse_dns, firewall, port25_out, certificate, domain,
   * mailbox and test_email are the eight steps; time_sync and memory are
   * notes that never block.
   */
  id!: 'hostname' | 'reverse_dns' | 'firewall' | 'port25_out' | 'certificate' | 'domain' | 'mailbox' | 'test_email' | 'time_sync' | 'memory';
  /** ok: done. warn: needs attention. todo: not started. unknown: could not be checked. */
  status!: 'ok' | 'warn' | 'todo' | 'unknown';
  title!: string;
  /** What was found, in a sentence or two. */
  detail!: string;
  /** What to do about it, or null when nothing is needed. */
  fix!: string | null;
  facts!: SetupFactDto[];
  records!: SetupRecordDto[];
  /** Ports to open (firewall). */
  ports!: number[];
  /** Commands to copy and run on the server. */
  commands!: string[];
  /** live: checked by the API just now. report: from the installer's report. server: from what Rexo stores. none: nothing to go on. */
  source!: 'live' | 'report' | 'server' | 'none';
  /** True while a live check for this item is still running and the status shown is the report's (or none). */
  checking!: boolean;
}

/** The domain the checklist follows: the first with every record right, or else the first added. */
export class SetupDomainDto {
  id!: string;
  name!: string;
  displayName!: string;
  verified!: boolean;
  /** Every record except reverse DNS (an item of its own) is right. Null until checked. */
  dnsOk!: boolean | null;
  /** The record types still wrong, e.g. ["MX", "SPF"]. */
  failing!: string[];
  dnsCheckedAt!: Date | null;
}

export class SetupMailboxDto {
  id!: string;
  address!: string;
}

export class SetupTestEmailDto {
  /** trace: seen in the message trace. owner: the owner said they sent one. Null: no sign of one yet. */
  source!: 'trace' | 'owner' | null;
  at!: Date | null;
  from!: string | null;
  to!: string | null;
  /** sent, deferred, bounced or expired (trace only). */
  status!: string | null;
  /** What the receiving server said (trace only). */
  detail!: string | null;
}

export class SetupReportDto {
  /** ok: read. missing: no report (installed before it existed). invalid: present but not readable; see `problem`. */
  state!: 'ok' | 'missing' | 'invalid';
  problem!: string | null;
  generatedAt!: string | null;
  rexoVersion!: string | null;
}

export class SetupChecklistDto {
  hostname!: string;
  /** This server's public addresses, from the install report or REXO_PUBLIC_IP. */
  ipv4!: string | null;
  ipv6!: string | null;
  report!: SetupReportDto;
  /** The eight steps, in order. */
  items!: SetupItemDto[];
  /** Time sync, memory and swap: worth knowing, never blocking. */
  notes!: SetupItemDto[];
  done!: number;
  total!: number;
  /** When the live checks last ran, or null before the first run. */
  checkedAt!: Date | null;
  /** True while the live checks are running. Ask again in a moment. */
  checking!: boolean;
  /** When Re-check can be used again. */
  recheckAfter!: Date | null;
  hidden!: boolean;
  hiddenAt!: Date | null;
  domain!: SetupDomainDto | null;
  mailbox!: SetupMailboxDto | null;
  testEmail!: SetupTestEmailDto;
}

export class SetupChecklistHiddenDto {
  /** Hide the checklist from the dashboard. It stays at Finish setting up. */
  @IsBoolean()
  hidden!: boolean;
}
