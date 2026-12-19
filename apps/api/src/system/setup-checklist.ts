import type { InstallReport, ReportCheck, ReportCheckId, ReportStatus } from './install-report';
import type { SmtpProbe, TlsProbe } from './setup-probes';
import type { SetupFactDto, SetupItemDto, SetupRecordDto } from './setup-checklist.dto';

/**
 * Turns the install report and the API's own live checks into the setup
 * checklist's server items. Kept free of I/O so it can be tested on its
 * own; SetupChecklistService gathers the inputs.
 *
 * A live result wins whenever it is definite. When a live lookup could not
 * be made (DNS timed out, Caddy did not answer), the report's finding is
 * shown instead, and when there is neither the item says it could not be
 * checked.
 */

/** The ports Rexo needs open, as the installer lists them (REXO_PORTS). */
export const REXO_PORTS = [25, 80, 443, 465, 587, 993, 4190];
/** A certificate with less time than this left needs attention (Caddy renews 30 days ahead). */
export const CERT_WARN_DAYS = 14;

export type ItemStatus = SetupItemDto['status'];

export interface DnsAnswer {
  found: string[];
  /** The lookup itself failed, so "found nothing" is not certain. */
  failed: boolean;
}

/** What the API found itself, stored between runs (at most one run every 30 seconds). */
export interface LiveResults {
  checkedAt: string;
  a: DnsAnswer;
  aaaa: DnsAnswer;
  /** Reverse DNS of the IPv4 address that was checked; null when no address was known. */
  ptr4: (DnsAnswer & { ip: string }) | null;
  /** Reverse DNS of the IPv6 address, when the server has one. Information only: mail goes out over IPv4. */
  ptr6: (DnsAnswer & { ip: string }) | null;
  smtp: SmtpProbe & { target: string };
  tls: TlsProbe;
}

export interface ServerFacts {
  hostname: string;
  ipv4: string | null;
  ipv6: string | null;
}

function item(id: SetupItemDto['id'], status: ItemStatus, title: string, detail: string, extra: Partial<SetupItemDto> = {}): SetupItemDto {
  return {
    id,
    status,
    title,
    detail,
    fix: null,
    facts: [],
    records: [],
    ports: [],
    commands: [],
    source: 'live',
    checking: false,
    ...extra,
  };
}

/** The report's status as an item status. "fail" is shown as needing attention too, never as an error colour. */
export function fromReportStatus(status: ReportStatus): ItemStatus {
  return status === 'ok' ? 'ok' : status === 'unknown' ? 'unknown' : 'warn';
}

function reportFacts(check: ReportCheck): SetupFactDto[] {
  const facts: SetupFactDto[] = [];
  if (check.current !== null || check.expected !== null) {
    facts.push({ label: 'Now', value: check.current ?? 'Not set', ok: check.status === 'ok' ? true : check.current === null ? false : null });
  }
  if (check.expected !== null) facts.push({ label: 'Expected', value: check.expected, ok: null });
  return facts;
}

/** An item made from the report alone. */
export function itemFromReport(id: SetupItemDto['id'], check: ReportCheck, title?: string): SetupItemDto {
  return item(id, fromReportStatus(check.status), title ?? check.title, [check.title !== title ? check.title : '', check.detail].filter(Boolean).join(' '), {
    fix: check.status === 'ok' ? null : check.fix || null,
    facts: reportFacts(check),
    ports: check.ports,
    commands: check.commands,
    source: 'report',
  });
}

function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

// --- 1. The server's name points here ---------------------------------------

export function hostnameItem(server: ServerFacts, live: LiveResults | null, report: Map<ReportCheckId, ReportCheck>): SetupItemDto {
  const title = "Your server's name points here";
  const host = server.hostname;
  if (!live || live.a.failed) {
    const fromReport = report.get('dns_a');
    if (fromReport) return { ...itemFromReport('hostname', fromReport, title), records: server.ipv4 ? [{ type: 'A', name: host, value: server.ipv4 }] : [] };
    return item('hostname', 'unknown', title, live ? `DNS did not answer in time, so ${host} could not be checked.` : `${host} has not been checked yet.`, {
      source: 'none',
      fix: live ? 'Wait a minute and check again.' : null,
    });
  }

  const facts: SetupFactDto[] = [];
  const records: SetupRecordDto[] = [];
  const problems: string[] = [];
  const fixes: string[] = [];
  const found = live.a.found;
  if (server.ipv4) {
    const right = found.length > 0 && sameList(found, [server.ipv4]);
    facts.push({ label: 'A record', value: found.length ? found.join(', ') : 'None', ok: right });
    facts.push({ label: 'This server', value: server.ipv4, ok: null });
    if (!right) {
      records.push({ type: 'A', name: host, value: server.ipv4 });
      if (found.length === 0) {
        problems.push(`${host} has no A record yet.`);
        fixes.push(`At your DNS provider, add an A record for ${host} that points to ${server.ipv4}.`);
      } else if (!found.includes(server.ipv4)) {
        problems.push(`${host} points to ${found.join(', ')}, not to this server (${server.ipv4}).`);
        fixes.push(`At your DNS provider, change the A record for ${host} to ${server.ipv4}.`);
      } else {
        problems.push(`${host} points to this server and also to ${found.filter((ip) => ip !== server.ipv4).join(', ')}.`);
        fixes.push(`At your DNS provider, keep only the A record for ${host} that points to ${server.ipv4}.`);
      }
    }
  } else {
    facts.push({ label: 'A record', value: found.length ? found.join(', ') : 'None', ok: found.length > 0 ? null : false });
    if (found.length === 0) {
      problems.push(`${host} has no A record yet.`);
      fixes.push(`At your DNS provider, add an A record for ${host} that points to this server's public IPv4 address.`);
    }
  }

  // Rexo answers on IPv4 only, so an AAAA record sends IPv6 visitors (and
  // Let's Encrypt, which tries IPv6 first) to an address nothing listens on.
  if (!live.aaaa.failed) {
    facts.push({ label: 'AAAA record', value: live.aaaa.found.length ? live.aaaa.found.join(', ') : 'None', ok: live.aaaa.found.length === 0 });
    if (live.aaaa.found.length > 0) {
      problems.push(`${host} also has an AAAA (IPv6) record. Rexo uses IPv4 for mail and the web, so connections over IPv6 fail.`);
      fixes.push(`Remove the AAAA record for ${host}.`);
    }
  }

  if (problems.length === 0) {
    const detail = server.ipv4
      ? `${host} points to ${server.ipv4}, this server's address.`
      : `${host} points to ${found.join(', ')}. Rexo could not tell this server's own public address, so make sure that is it.`;
    return item('hostname', 'ok', title, detail, { facts });
  }
  return item('hostname', 'warn', title, problems.join(' '), { fix: `${fixes.join(' ')} Changes can take up to an hour to be seen everywhere.`, facts, records });
}

// --- 2. Reverse DNS ----------------------------------------------------------

export function reverseDnsItem(server: ServerFacts, live: LiveResults | null, report: Map<ReportCheckId, ReportCheck>): SetupItemDto {
  const title = 'Reverse DNS';
  const host = server.hostname;
  const ptr = live?.ptr4 ?? null;
  if (!ptr || ptr.failed) {
    const fromReport = report.get('reverse_dns');
    const ip = ptr?.ip ?? server.ipv4;
    if (fromReport) return { ...itemFromReport('reverse_dns', fromReport, title), records: ip ? [{ type: 'PTR', name: ip, value: host }] : [] };
    if (live && !ptr) {
      return item('reverse_dns', 'unknown', title, `This server's public IPv4 address is not known, so its reverse DNS could not be checked. Point ${host} here first.`, { source: 'none' });
    }
    return item('reverse_dns', 'unknown', title, live ? 'DNS did not answer in time, so reverse DNS could not be checked.' : 'Reverse DNS has not been checked yet.', {
      source: 'none',
    });
  }
  const right = ptr.found.includes(host);
  const facts: SetupFactDto[] = [
    { label: `Now (${ptr.ip})`, value: ptr.found.length ? ptr.found.join(', ') : 'Not set', ok: right },
    { label: 'Expected', value: host, ok: null },
  ];
  if (live?.ptr6 && !live.ptr6.failed) {
    facts.push({ label: `IPv6 (${live.ptr6.ip})`, value: live.ptr6.found.length ? live.ptr6.found.join(', ') : 'Not set', ok: null });
  }
  if (right) return item('reverse_dns', 'ok', title, `${ptr.ip} points back to ${host}, as other mail servers expect.`, { facts });
  return item(
    'reverse_dns',
    'warn',
    title,
    ptr.found.length === 0
      ? `${ptr.ip} has no reverse DNS. Many mail providers refuse or junk mail from a server without it.`
      : `The reverse DNS of ${ptr.ip} is ${ptr.found.join(', ')}, not ${host}. Many mail providers refuse or junk mail when they do not match.`,
    {
      fix: `Reverse DNS is set at your server provider, not at your DNS provider. In your server provider's control panel, find Reverse DNS or PTR for ${ptr.ip} and set it to ${host}.`,
      facts,
      records: [{ type: 'PTR', name: ptr.ip, value: host }],
    },
  );
}

// --- 3. Firewall (report only) -----------------------------------------------

export function firewallCommandsFallback(): string[] {
  return [
    ...REXO_PORTS.map((port) => `sudo ufw allow ${port}/tcp`),
    `sudo firewall-cmd --permanent ${REXO_PORTS.map((port) => `--add-port=${port}/tcp`).join(' ')} && sudo firewall-cmd --reload`,
  ];
}

export function firewallItem(report: Map<ReportCheckId, ReportCheck>, reportPresent: boolean): SetupItemDto {
  const title = 'Firewall';
  const fromReport = report.get('firewall');
  if (fromReport) {
    const built = itemFromReport('firewall', fromReport, title);
    return { ...built, ports: fromReport.ports.length ? fromReport.ports : REXO_PORTS };
  }
  return item(
    'firewall',
    'unknown',
    title,
    reportPresent
      ? 'The installer did not report on the firewall, so Rexo cannot tell which ports are open.'
      : 'Without the install report, Rexo cannot see this server\'s firewall from inside its containers.',
    {
      fix: `Make sure TCP ports ${REXO_PORTS.join(', ')} are open to the internet. If ufw is active, run the ufw commands below; with firewalld, the firewall-cmd one.`,
      ports: REXO_PORTS,
      commands: firewallCommandsFallback(),
      source: 'none',
    },
  );
}

// --- 4. Outbound port 25 -------------------------------------------------------

export function port25Item(live: LiveResults | null, report: Map<ReportCheckId, ReportCheck>): SetupItemDto {
  const title = 'Outbound port 25';
  const smtp = live?.smtp;
  // A failed name lookup says nothing about port 25 itself.
  if (!smtp || (!smtp.ok && smtp.reason === 'not_found')) {
    const fromReport = report.get('port25_out');
    if (fromReport) return itemFromReport('port25_out', fromReport, title);
    return item('port25_out', 'unknown', title, smtp ? `${smtp.target} could not be looked up, so port 25 could not be tested.` : 'Port 25 has not been tested yet.', {
      source: 'none',
    });
  }
  const host = smtp.target.replace(/:\d+$/, '');
  if (smtp.ok) {
    return item('port25_out', 'ok', title, `This server reached ${host} on port 25 and got its greeting, so it can deliver mail to other providers.`, {
      facts: [{ label: 'Greeting', value: smtp.greeting, ok: true }],
    });
  }
  return item(
    'port25_out',
    'warn',
    title,
    `This server could not reach ${host} on port 25 (${smtp.message.replace(/\.$/, '').toLowerCase()}). Many providers block outgoing port 25 on new servers, and then no mail leaves.`,
    {
      fix: 'Ask your server provider to open outgoing port 25 for this server. Until they do, you can send through another mail service on the Outbound relay page.',
    },
  );
}

// --- 5. Certificate (live only: the installer does not check it) --------------

export function certificateItem(server: ServerFacts, live: LiveResults | null, hostnameOk: boolean, now = Date.now()): SetupItemDto {
  const title = 'Certificate';
  const host = server.hostname;
  const tls = live?.tls;
  const notIssuedHint = [
    hostnameOk ? null : `${host} must point to this server first.`,
    'Port 80 must be open to the internet, because Let\'s Encrypt checks the name over it.',
    'Once both are right, Caddy asks for a certificate again within a few minutes.',
  ]
    .filter(Boolean)
    .join(' ');
  if (!tls) return item('certificate', 'unknown', title, 'The certificate has not been checked yet.', { source: 'none' });
  if (!tls.ok) {
    if (tls.reason === 'handshake') {
      return item('certificate', 'warn', title, `There is no certificate for ${host} yet, so browsers and mail apps cannot connect securely.`, { fix: notIssuedHint });
    }
    return item('certificate', 'unknown', title, `The web server did not answer (${tls.message.replace(/\.$/, '').toLowerCase()}), so the certificate could not be checked.`, {
      fix: 'Wait a minute and check again. If it stays like this, run sudo rexo doctor on the server.',
    });
  }
  const cert = tls.certificate;
  const facts: SetupFactDto[] = [
    { label: 'Issued by', value: cert.issuer ?? 'Unknown', ok: cert.trusted ? true : false },
    { label: 'Valid until', value: cert.validTo ? cert.validTo.slice(0, 10) : 'Unknown', ok: null },
  ];
  if (!cert.trusted || !cert.matchesHost) {
    return item(
      'certificate',
      'warn',
      title,
      !cert.matchesHost
        ? `The certificate offered is not for ${host}${cert.names.length ? ` (it is for ${cert.names.slice(0, 3).join(', ')})` : ''}.`
        : `The certificate for ${host} is not trusted by browsers yet${cert.trustError ? ` (${cert.trustError})` : ''}. Caddy uses a temporary one until Let's Encrypt issues the real one.`,
      { fix: notIssuedHint, facts },
    );
  }
  const left = cert.validTo ? Math.floor((Date.parse(cert.validTo) - now) / 86_400_000) : null;
  if (left !== null && left < CERT_WARN_DAYS) {
    return item('certificate', 'warn', title, left < 0 ? `The certificate for ${host} has expired.` : `The certificate for ${host} runs out in ${left} day${left === 1 ? '' : 's'} and has not been renewed.`, {
      fix: 'Caddy renews certificates on its own, so this usually means port 80 or the DNS record changed. Check both, then run sudo rexo doctor on the server.',
      facts,
    });
  }
  return item('certificate', 'ok', title, `${host} has a trusted certificate${cert.issuer ? ` from ${cert.issuer}` : ''}. Caddy renews it on its own.`, { facts });
}

// --- Notes: time sync, memory -------------------------------------------------

export function noteItem(id: 'time_sync' | 'memory', report: Map<ReportCheckId, ReportCheck>, reportPresent: boolean): SetupItemDto {
  const title = id === 'time_sync' ? 'Time sync' : 'Memory and swap';
  const fromReport = report.get(id);
  if (fromReport) return itemFromReport(id, fromReport, title);
  return item(id, 'unknown', title, reportPresent ? 'The installer did not report on this.' : 'This comes from the install report, which this server does not have.', {
    source: 'none',
  });
}

export function reportChecks(report: InstallReport | null): Map<ReportCheckId, ReportCheck> {
  return new Map((report?.checks ?? []).map((check) => [check.id, check]));
}
