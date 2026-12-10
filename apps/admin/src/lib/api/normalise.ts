/**
 * Tolerant readers for the parts of the API the contract leaves loose.
 * Each one accepts the likely variants and returns the single shape the
 * screens use, so a small difference in the real API is a one-line fix here.
 */

import type {
  Admin,
  ApiToken,
  AuditEvent,
  CreatedApiToken,
  DnsReport,
  Domain,
  Me,
  MfaEnrollment,
  Paged,
  QueueItem,
  Role,
  RoleGrant,
  ServiceStatus,
} from "./types";

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : fallback;
}
function strOrNull(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}
function num(value: unknown, fallback = 0): number {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : fallback;
}

const ROLES: Role[] = ["owner", "org_admin", "domain_admin"];

export function normaliseRole(raw: unknown): RoleGrant | null {
  if (typeof raw === "string") {
    return ROLES.includes(raw as Role) ? { role: raw as Role, organizationId: null, domainIds: [] } : null;
  }
  if (!isRecord(raw)) return null;
  const role = str(raw.role ?? raw.name);
  if (!ROLES.includes(role as Role)) return null;
  const domainIds = Array.isArray(raw.domainIds)
    ? raw.domainIds.map((id) => str(id)).filter(Boolean)
    : raw.domainId
      ? [str(raw.domainId)]
      : [];
  return { role: role as Role, organizationId: strOrNull(raw.organizationId), domainIds };
}

/** Merges one-row-per-domain grants into one grant per role and organisation. */
export function normaliseRoles(raw: unknown): RoleGrant[] {
  if (!Array.isArray(raw)) return [];
  const merged = new Map<string, RoleGrant>();
  for (const entry of raw) {
    const grant = normaliseRole(entry);
    if (!grant) continue;
    const key = `${grant.role}:${grant.organizationId ?? ""}`;
    const existing = merged.get(key);
    if (existing) existing.domainIds = [...new Set([...existing.domainIds, ...grant.domainIds])];
    else merged.set(key, { ...grant });
  }
  return [...merged.values()];
}

export function normaliseAdmin(raw: unknown): Admin {
  const a = isRecord(raw) ? raw : {};
  return {
    id: str(a.id),
    name: str(a.name),
    email: str(a.email),
    mfaEnabled: Boolean(a.mfaEnabled ?? a.totpEnabled ?? a.mfa ?? false),
    createdAt: strOrNull(a.createdAt),
    roles: normaliseRoles(a.roles),
  };
}

export function normaliseMe(raw: unknown): Me {
  const body = isRecord(raw) ? raw : {};
  const admin = normaliseAdmin(body.admin);
  // `roles` sits beside `admin` in the contract; fall back to the admin's own.
  const roles = Array.isArray(body.roles) ? normaliseRoles(body.roles) : admin.roles;
  return { admin: { ...admin, roles }, roles };
}

export function normaliseEnrollment(raw: unknown): MfaEnrollment {
  const body = isRecord(raw) ? raw : {};
  return {
    otpauthUrl: str(body.otpauthUrl ?? body.otpauth_url ?? body.otpauthUri ?? body.url ?? body.uri),
    secret: str(body.secret),
  };
}

export function normaliseDomain(raw: unknown): Domain {
  const d = isRecord(raw) ? raw : {};
  const counts = isRecord(d.counts) ? d.counts : {};
  const status = str(d.status);
  return {
    id: str(d.id),
    organizationId: str(d.organizationId),
    name: str(d.name),
    status: status === "verified" || status === "suspended" ? status : "pending",
    verificationToken: str(d.verificationToken),
    defaultQuotaMb: num(d.defaultQuotaMb),
    createdAt: str(d.createdAt),
    counts: { mailboxes: num(counts.mailboxes), aliases: num(counts.aliases) },
  };
}

export function normaliseDns(raw: unknown): DnsReport {
  const body = isRecord(raw) ? raw : {};
  const records = Array.isArray(body.records) ? body.records.filter(isRecord) : [];
  return {
    checkedAt: strOrNull(body.checkedAt),
    records: records.map((r) => {
      const status = str(r.status);
      return {
        type: str(r.type).toUpperCase(),
        name: str(r.name),
        expected: str(r.expected),
        found: Array.isArray(r.found) ? r.found.map((f) => str(f)) : r.found ? [str(r.found)] : [],
        // Anything the panel does not recognise is shown as a problem, never as success.
        status: status === "ok" ? "ok" : status === "mismatch" ? "mismatch" : "missing",
        help: str(r.help),
      };
    }),
  };
}

/** Accepts the standard list envelope or a bare array. */
export function normalisePaged<T>(raw: unknown, map: (item: unknown) => T): Paged<T> {
  if (Array.isArray(raw)) {
    return { items: raw.map(map), total: raw.length, page: 1, pageSize: Math.max(raw.length, 1) };
  }
  const body = isRecord(raw) ? raw : {};
  const items = Array.isArray(body.items) ? body.items.map(map) : [];
  return {
    items,
    total: num(body.total, items.length),
    page: Math.max(1, num(body.page, 1)),
    pageSize: Math.max(1, num(body.pageSize, items.length || 1)),
  };
}

function toIso(value: unknown): string | null {
  if (typeof value === "string" && value) {
    // postqueue prints epoch seconds; some JSON encoders stringify them.
    return /^\d+$/.test(value) ? toIso(Number(value)) : value;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  return null;
}

export function normaliseQueueItem(raw: unknown): QueueItem {
  const m = isRecord(raw) ? raw : {};
  const recipients = Array.isArray(m.recipients) ? m.recipients : [];
  const size = m.message_size ?? m.messageSize ?? m.sizeBytes ?? m.size;
  return {
    id: str(m.queue_id ?? m.queueId ?? m.id),
    queueName: str(m.queue_name ?? m.queueName ?? m.queue),
    sender: str(m.sender),
    recipients: recipients.map((r) =>
      isRecord(r)
        ? { address: str(r.address), reason: str(r.delay_reason ?? r.delayReason ?? r.reason) }
        : { address: str(r), reason: "" },
    ),
    arrivedAt: toIso(m.arrival_time ?? m.arrivalTime ?? m.arrivedAt),
    sizeBytes: size === undefined || size === null ? null : num(size),
  };
}

/**
 * The queue agent returns the whole queue as an array. If the API passes
 * that through, search and paging happen here; if it returns the standard
 * list envelope, the envelope is used as it is.
 */
export function normaliseQueue(raw: unknown, params: { page?: number; pageSize?: number; q?: string }): Paged<QueueItem> {
  if (!Array.isArray(raw)) return normalisePaged(raw, normaliseQueueItem);
  const q = (params.q ?? "").trim().toLowerCase();
  const all = raw.map(normaliseQueueItem).filter((item) => {
    if (!q) return true;
    return (
      item.id.toLowerCase().includes(q) ||
      item.sender.toLowerCase().includes(q) ||
      item.recipients.some((r) => r.address.toLowerCase().includes(q))
    );
  });
  const pageSize = Math.max(1, params.pageSize ?? 25);
  const page = Math.max(1, params.page ?? 1);
  return { items: all.slice((page - 1) * pageSize, page * pageSize), total: all.length, page, pageSize };
}

export function normaliseServices(raw: unknown): ServiceStatus[] {
  const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.items) ? raw.items : [];
  return list.filter(isRecord).map((s) => ({
    name: str(s.name),
    // Only an explicit "up" counts as up.
    status: s.status === "up" ? "up" : "down",
    detail: str(s.detail),
    checkedAt: strOrNull(s.checkedAt),
  }));
}

function label(value: unknown): string {
  if (isRecord(value)) return str(value.email ?? value.name ?? value.address ?? value.label ?? value.id);
  return str(value);
}

export function normaliseAuditEvent(raw: unknown): AuditEvent {
  const e = isRecord(raw) ? raw : {};
  return {
    id: str(e.id),
    at: str(e.at),
    actor: label(e.actor),
    action: str(e.action),
    target: label(e.target),
    ip: str(e.ip),
  };
}

export function normaliseApiToken(raw: unknown): ApiToken {
  const t = isRecord(raw) ? raw : {};
  return {
    id: str(t.id),
    name: str(t.name),
    createdAt: strOrNull(t.createdAt),
    lastUsedAt: strOrNull(t.lastUsedAt),
    expiresAt: strOrNull(t.expiresAt),
  };
}

export function normaliseCreatedToken(raw: unknown): CreatedApiToken {
  const body = isRecord(raw) ? raw : {};
  // Either { ...token, token: "secret" } or { apiToken: {...}, token: "secret" }.
  const meta = isRecord(body.apiToken) ? body.apiToken : isRecord(body.token) ? body.token : body;
  const value = typeof body.token === "string" ? body.token : str(body.value ?? body.secret);
  return { token: normaliseApiToken(meta), value };
}
