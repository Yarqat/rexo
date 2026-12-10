// MOCK API. FOR TESTS AND LOCAL DEVELOPMENT ONLY.
//
// A small in-memory stand-in for the Rexo API (contract section 7) so the
// admin panel can be exercised without the real server. It is not the real
// API, stores nothing, sends no mail and looks up no DNS: verification and
// DNS results are simulated. It is excluded from the Docker image
// (.dockerignore) and nothing under src/ imports it outside test files.
//
//   pnpm mock            seeded server, sign in as owner@example.org
//   pnpm mock -- --fresh empty server that needs first-run setup
//
// Listens on 127.0.0.1:4010 (override with MOCK_PORT).

import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const MOCK_OWNER = { email: "owner@example.org", password: "correct horse battery staple" };
export const MOCK_SETUP_TOKEN = "mock-setup-token";

/* TOTP (RFC 6238, SHA-1, 6 digits, 30 seconds) so two-step sign-in works with a real authenticator app. */

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buffer) {
  let bits = "";
  for (const byte of buffer) bits += byte.toString(2).padStart(8, "0");
  let out = "";
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, "0"), 2)];
  return out;
}

function base32Decode(text) {
  let bits = "";
  for (const char of text.replace(/=+$/, "").toUpperCase()) {
    const value = B32.indexOf(char);
    if (value >= 0) bits += value.toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

export function totp(secret, at = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const digest = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0xf;
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}

function totpValid(secret, code) {
  const now = Date.now();
  return [-30000, 0, 30000].some((drift) => totp(secret, now + drift) === code);
}

/* State */

function seedState(fresh) {
  const state = {
    needsSetup: fresh,
    organizations: [],
    domains: [],
    mailboxes: [],
    aliases: [],
    admins: [],
    tokens: [],
    audit: [],
    sessions: new Map(),
    queue: [],
    // Simulated DNS: how many checks each domain has had.
    dnsChecks: new Map(),
    verifyAttempts: new Map(),
  };
  if (fresh) return state;

  const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();
  const org1 = { id: randomUUID(), name: "Example Trading Ltd", slug: "example-trading", suspended: false, createdAt: ago(40) };
  const org2 = { id: randomUUID(), name: "Harbour Bakery", slug: "harbour-bakery", suspended: false, createdAt: ago(12) };
  state.organizations.push(org1, org2);

  const d1 = { id: randomUUID(), organizationId: org1.id, name: "example.org", status: "verified", verificationToken: "a1b2c3d4e5f6", defaultQuotaMb: 2048, createdAt: ago(39) };
  const d2 = { id: randomUUID(), organizationId: org1.id, name: "example.com", status: "pending", verificationToken: "f6e5d4c3b2a1", defaultQuotaMb: 1024, createdAt: ago(2) };
  const d3 = { id: randomUUID(), organizationId: org2.id, name: "bakery.example", status: "verified", verificationToken: "0a9b8c7d6e5f", defaultQuotaMb: 1024, createdAt: ago(11) };
  state.domains.push(d1, d2, d3);
  state.dnsChecks.set(d1.id, 99);
  state.dnsChecks.set(d3.id, 2);

  const people = [
    ["hana", "Hana Sato", 2048, 1432],
    ["omar", "Omar Haddad", 2048, 310],
    ["accounts", "Accounts", 4096, 3990],
    ["li.wei", "Li Wei", 2048, 12],
    ["support", "Support desk", 0, 8200],
  ];
  for (const [local, displayName, quotaMb, usedMb] of people) {
    state.mailboxes.push({ id: randomUUID(), domainId: d1.id, address: `${local}@example.org`, displayName, quotaMb, usedMb, canLogin: true, canSend: local !== "li.wei", createdAt: ago(30) });
  }
  for (let i = 1; i <= 32; i += 1) {
    state.mailboxes.push({ id: randomUUID(), domainId: d1.id, address: `staff${String(i).padStart(2, "0")}@example.org`, displayName: `Staff member ${i}`, quotaMb: 2048, usedMb: (i * 53) % 1900, canLogin: i !== 7, canSend: true, createdAt: ago(20) });
  }
  state.mailboxes.push({ id: randomUUID(), domainId: d3.id, address: "orders@bakery.example", displayName: "Orders", quotaMb: 1024, usedMb: 77, canLogin: true, canSend: true, createdAt: ago(10) });

  state.aliases.push(
    { id: randomUUID(), domainId: d1.id, source: "sales@example.org", destinations: ["hana@example.org", "omar@example.org"] },
    { id: randomUUID(), domainId: d1.id, source: "info@example.org", destinations: ["support@example.org"] },
  );

  state.admins.push(
    { id: randomUUID(), name: "Sam Owner", email: MOCK_OWNER.email, password: MOCK_OWNER.password, mfaSecret: null, pendingMfaSecret: null, createdAt: ago(40), roles: [{ role: "owner", organizationId: null, domainIds: [] }] },
    { id: randomUUID(), name: "Priya Org", email: "orgadmin@example.org", password: MOCK_OWNER.password, mfaSecret: null, pendingMfaSecret: null, createdAt: ago(20), roles: [{ role: "org_admin", organizationId: org1.id, domainIds: [] }] },
    { id: randomUUID(), name: "Dee Domain", email: "domainadmin@example.org", password: MOCK_OWNER.password, mfaSecret: null, pendingMfaSecret: null, createdAt: ago(5), roles: [{ role: "domain_admin", organizationId: org1.id, domainIds: [d1.id] }] },
  );

  const now = Math.floor(Date.now() / 1000);
  state.queue.push(
    { queue_name: "deferred", queue_id: "4F9D21A03C7", arrival_time: now - 5400, message_size: 48213, sender: "hana@example.org", recipients: [{ address: "buyer@example.net", delay_reason: "connect to mx.example.net[203.0.113.25]:25: Connection timed out" }] },
    { queue_name: "deferred", queue_id: "7C1E88B2D10", arrival_time: now - 960, message_size: 2210, sender: "accounts@example.org", recipients: [{ address: "ledger@example.com", delay_reason: "host mail.example.com said: 451 4.7.1 Try again later" }, { address: "audit@example.com", delay_reason: "host mail.example.com said: 451 4.7.1 Try again later" }] },
    { queue_name: "active", queue_id: "A02B6F4490E", arrival_time: now - 20, message_size: 910233, sender: "omar@example.org", recipients: [{ address: "print@example.net" }] },
  );

  const actions = ["auth.login", "mailbox.create", "mailbox.update", "domain.verify", "alias.create", "mailbox.password", "dkim.rotate"];
  for (let i = 0; i < 60; i += 1) {
    state.audit.push({ id: randomUUID(), at: new Date(Date.now() - i * 3_700_000).toISOString(), actor: i % 4 === 0 ? "orgadmin@example.org" : MOCK_OWNER.email, action: actions[i % actions.length], target: i % 3 === 0 ? "example.org" : `staff${String((i % 32) + 1).padStart(2, "0")}@example.org`, ip: "203.0.113.25" });
  }
  return state;
}

/* HTTP helpers */

class HttpError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

const fail = (status, code, message, fields) => {
  throw new HttpError(status, code, message, fields);
};

function parseCookies(header = "") {
  const out = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index > 0) out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return typeof value === "object" && value !== null ? value : {};
  } catch {
    return fail(400, "bad_json", "The request body is not valid JSON.");
  }
}

function paginate(items, url) {
  const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get("pageSize")) || 25));
  return { items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize };
}

const matches = (q, ...values) => !q || values.some((value) => String(value ?? "").toLowerCase().includes(q));

/* The server */

export function createMockServer({ fresh = false } = {}) {
  const state = seedState(fresh);

  const publicAdmin = (admin) => ({ id: admin.id, name: admin.name, email: admin.email, mfaEnabled: Boolean(admin.mfaSecret), createdAt: admin.createdAt, roles: admin.roles });
  const orgView = (org) => {
    const domainIds = state.domains.filter((d) => d.organizationId === org.id).map((d) => d.id);
    return { ...org, counts: { domains: domainIds.length, mailboxes: state.mailboxes.filter((m) => domainIds.includes(m.domainId)).length } };
  };
  const domainView = (domain) => ({
    ...domain,
    counts: { mailboxes: state.mailboxes.filter((m) => m.domainId === domain.id).length, aliases: state.aliases.filter((a) => a.domainId === domain.id).length },
  });
  const log = (actor, action, target, ip) => state.audit.unshift({ id: randomUUID(), at: new Date().toISOString(), actor: actor?.email ?? "system", action, target, ip });

  // Tenant scoping, as the real API must do on every query.
  const isOwner = (admin) => admin.roles.some((r) => r.role === "owner");
  const visibleOrgIds = (admin) => (isOwner(admin) ? state.organizations.map((o) => o.id) : [...new Set(admin.roles.map((r) => r.organizationId).filter(Boolean))]);
  const visibleDomains = (admin) => {
    if (isOwner(admin)) return state.domains;
    const orgAdminOf = admin.roles.filter((r) => r.role === "org_admin").map((r) => r.organizationId);
    const domainIds = admin.roles.filter((r) => r.role === "domain_admin").flatMap((r) => r.domainIds);
    return state.domains.filter((d) => orgAdminOf.includes(d.organizationId) || domainIds.includes(d.id));
  };
  const requireOwner = (admin) => isOwner(admin) || fail(403, "forbidden", "Only the server owner can do this.");
  const requireManager = (admin) => admin.roles.some((r) => r.role !== "domain_admin") || fail(403, "forbidden", "Your role cannot do this.");
  const findDomain = (admin, id) => visibleDomains(admin).find((d) => d.id === id) ?? fail(404, "not_found", "This domain could not be found.");

  function dnsReport(domain) {
    const checks = (state.dnsChecks.get(domain.id) ?? 0) + 1;
    state.dnsChecks.set(domain.id, checks);
    const host = "mail.example.org";
    // Simulation: one more record turns correct on each check.
    const record = (order, type, name, expected, wrongFound, help) => {
      const ok = checks > order;
      return { type, name, expected, found: ok ? [expected] : wrongFound, status: ok ? "ok" : wrongFound.length ? "mismatch" : "missing", help: ok ? "" : help };
    };
    return {
      checkedAt: new Date().toISOString(),
      records: [
        record(1, "MX", domain.name, `10 ${host}.`, [], `Add an MX record for ${domain.name} with priority 10 pointing to ${host}.`),
        record(2, "SPF", domain.name, "v=spf1 mx -all", ["v=spf1 include:_spf.example.net ~all"], "Replace the existing SPF record with the expected value. A domain must have only one SPF record."),
        record(3, "DKIM", `rexo202612._domainkey.${domain.name}`, "v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockmockQIDAQAB", [], "Add this TXT record. Paste the value as one line; your provider splits it if needed."),
        record(4, "DMARC", `_dmarc.${domain.name}`, `v=DMARC1; p=none; rua=mailto:postmaster@${domain.name}`, [], "Add this TXT record to start receiving reports. You can make the policy stricter later."),
        record(5, "PTR", "203.0.113.25", `${host}.`, ["static.203-0-113-25.example.net."], `Ask your server provider to set the reverse DNS of 203.0.113.25 to ${host}.`),
      ],
    };
  }

  function startSession(res, admin) {
    const sessionId = randomBytes(24).toString("hex");
    const csrf = randomBytes(16).toString("hex");
    state.sessions.set(sessionId, { adminId: admin.id, csrf });
    // No Secure flag: the mock is used over plain http on localhost.
    res.setHeader("Set-Cookie", [`rexo_session=${sessionId}; Path=/; HttpOnly; SameSite=Lax`, `rexo_csrf=${csrf}; Path=/; SameSite=Lax`]);
  }

  async function handle(req, res, url) {
    const method = req.method ?? "GET";
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const parts = path.split("/").filter(Boolean);
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const ip = "203.0.113.25";
    const body = method === "GET" || method === "DELETE" ? {} : await readJson(req);

    if (method === "GET" && path === "/health") return { status: "ok", version: "0.0.0-mock" };
    if (method === "GET" && path === "/setup/status") return { needsSetup: state.needsSetup };

    if (method === "POST" && path === "/setup/bootstrap") {
      if (!state.needsSetup) fail(409, "already_set_up", "This server already has an owner. Sign in instead.");
      if (body.token !== MOCK_SETUP_TOKEN) fail(403, "invalid_token", "The setup token is not correct. Run “rexo setup-link” on the server for a new one.", { token: "This token is not correct or has already been used." });
      const fields = {};
      if (!body.name) fields.name = "Enter your name.";
      if (!/^\S+@\S+\.\S+$/.test(body.email ?? "")) fields.email = "Enter a full email address.";
      if ((body.password ?? "").length < 12) fields.password = "Use at least 12 characters.";
      if (!body.organizationName) fields.organizationName = "Enter an organisation name.";
      if (Object.keys(fields).length) fail(422, "validation_failed", "Some details need fixing.", fields);
      const org = { id: randomUUID(), name: body.organizationName, slug: slugify(body.organizationName), suspended: false, createdAt: new Date().toISOString() };
      const admin = { id: randomUUID(), name: body.name, email: body.email.toLowerCase(), password: body.password, mfaSecret: null, pendingMfaSecret: null, createdAt: new Date().toISOString(), roles: [{ role: "owner", organizationId: null, domainIds: [] }] };
      state.organizations.push(org);
      state.admins.push(admin);
      state.needsSetup = false;
      log(admin, "setup.bootstrap", org.name, ip);
      // Deliberately does not sign in, so the panel's follow-up login is exercised.
      res.statusCode = 201;
      return { admin: publicAdmin(admin) };
    }

    if (method === "POST" && path === "/auth/login") {
      const admin = state.admins.find((a) => a.email === String(body.email ?? "").toLowerCase());
      if (!admin || admin.password !== body.password) fail(401, "invalid_credentials", "The email address or password is not correct.");
      if (admin.mfaSecret) {
        if (!body.totp) {
          res.statusCode = 401;
          return { mfaRequired: true, error: { code: "mfa_required", message: "Enter the code from your authenticator app." } };
        }
        if (!totpValid(admin.mfaSecret, String(body.totp))) fail(401, "invalid_totp", "That code is not correct. Wait for a new code and try again.", { totp: "This code is not correct." });
      }
      startSession(res, admin);
      log(admin, "auth.login", admin.email, ip);
      return { admin: publicAdmin(admin), roles: admin.roles };
    }

    // Everything below needs a session.
    const cookies = parseCookies(req.headers.cookie);
    const session = state.sessions.get(cookies.rexo_session ?? "");
    const me = session ? state.admins.find((a) => a.id === session.adminId) : undefined;
    if (!session || !me) fail(401, "unauthenticated", "You are signed out. Sign in again to continue.");
    if (method !== "GET" && req.headers["x-rexo-csrf"] !== session.csrf) {
      fail(403, "csrf_failed", "This request could not be confirmed as coming from the admin panel. Reload the page and try again.");
    }

    if (method === "POST" && path === "/auth/logout") {
      state.sessions.delete(cookies.rexo_session);
      res.setHeader("Set-Cookie", ["rexo_session=; Path=/; Max-Age=0", "rexo_csrf=; Path=/; Max-Age=0"]);
      res.statusCode = 204;
      return undefined;
    }
    if (method === "GET" && path === "/auth/me") return { admin: publicAdmin(me), roles: me.roles };
    if (method === "POST" && path === "/auth/mfa/enroll") {
      if (me.mfaSecret) fail(409, "mfa_already_on", "Two-step sign-in is already on.");
      me.pendingMfaSecret = base32Encode(randomBytes(20));
      const label = encodeURIComponent(`Rexo.email:${me.email}`);
      return { otpauthUrl: `otpauth://totp/${label}?secret=${me.pendingMfaSecret}&issuer=Rexo.email&algorithm=SHA1&digits=6&period=30`, secret: me.pendingMfaSecret };
    }
    if (method === "POST" && path === "/auth/mfa/confirm") {
      if (!me.pendingMfaSecret) fail(409, "mfa_not_started", "Start setting up two-step sign-in first.");
      if (!totpValid(me.pendingMfaSecret, String(body.code ?? ""))) fail(422, "invalid_code", "That code is not correct. Check the time on your phone and try the next code.", { code: "This code is not correct." });
      me.mfaSecret = me.pendingMfaSecret;
      me.pendingMfaSecret = null;
      log(me, "auth.mfa.enable", me.email, ip);
      return { mfaEnabled: true };
    }
    if (method === "DELETE" && path === "/auth/mfa") {
      me.mfaSecret = null;
      log(me, "auth.mfa.disable", me.email, ip);
      res.statusCode = 204;
      return undefined;
    }

    /* Organisations */
    if (parts[0] === "organizations") {
      const visible = state.organizations.filter((o) => visibleOrgIds(me).includes(o.id));
      if (method === "GET" && parts.length === 1) return paginate(visible.filter((o) => matches(q, o.name, o.slug)).map(orgView), url);
      if (method === "POST" && parts.length === 1) {
        requireOwner(me);
        if (!body.name) fail(422, "validation_failed", "Some details need fixing.", { name: "Enter a name." });
        if (state.organizations.some((o) => o.name.toLowerCase() === body.name.toLowerCase())) fail(409, "name_taken", "An organisation with this name already exists.", { name: "This name is already in use." });
        const org = { id: randomUUID(), name: body.name, slug: slugify(body.name), suspended: false, createdAt: new Date().toISOString() };
        state.organizations.push(org);
        log(me, "organization.create", org.name, ip);
        res.statusCode = 201;
        return orgView(org);
      }
      const org = visible.find((o) => o.id === parts[1]) ?? fail(404, "not_found", "This organisation could not be found.");
      if (method === "GET") return orgView(org);
      requireOwner(me);
      if (method === "PATCH") {
        if (typeof body.name === "string") org.name = body.name;
        if (typeof body.suspended === "boolean") org.suspended = body.suspended;
        log(me, "organization.update", org.name, ip);
        return orgView(org);
      }
      if (method === "DELETE") {
        const domainIds = state.domains.filter((d) => d.organizationId === org.id).map((d) => d.id);
        state.mailboxes = state.mailboxes.filter((m) => !domainIds.includes(m.domainId));
        state.aliases = state.aliases.filter((a) => !domainIds.includes(a.domainId));
        state.domains = state.domains.filter((d) => d.organizationId !== org.id);
        state.organizations = state.organizations.filter((o) => o.id !== org.id);
        log(me, "organization.delete", org.name, ip);
        res.statusCode = 204;
        return undefined;
      }
    }

    /* Domains */
    if (parts[0] === "domains") {
      if (method === "GET" && parts.length === 1) {
        const organizationId = url.searchParams.get("organizationId");
        return paginate(visibleDomains(me).filter((d) => (!organizationId || d.organizationId === organizationId) && matches(q, d.name)).map(domainView), url);
      }
      if (method === "POST" && parts.length === 1) {
        requireManager(me);
        const name = String(body.name ?? "").toLowerCase();
        const fields = {};
        if (!visibleOrgIds(me).includes(body.organizationId)) fields.organizationId = "Choose an organisation.";
        if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) fields.name = "Enter a valid domain name, such as example.org.";
        else if (state.domains.some((d) => d.name === name)) fields.name = "This domain has already been added to this server.";
        if (Object.keys(fields).length) fail(422, "validation_failed", "Some details need fixing.", fields);
        const domain = { id: randomUUID(), organizationId: body.organizationId, name, status: "pending", verificationToken: randomBytes(12).toString("hex"), defaultQuotaMb: Number(body.defaultQuotaMb ?? 1024), createdAt: new Date().toISOString() };
        state.domains.unshift(domain);
        log(me, "domain.create", name, ip);
        res.statusCode = 201;
        return domainView(domain);
      }
      const domain = findDomain(me, parts[1]);
      if (method === "GET" && parts.length === 2) return domainView(domain);
      if (method === "GET" && parts[2] === "dns") return dnsReport(domain);
      if (method === "POST" && parts[2] === "verify") {
        // Simulation: the TXT record is "found" on the second attempt.
        const attempts = (state.verifyAttempts.get(domain.id) ?? 0) + 1;
        state.verifyAttempts.set(domain.id, attempts);
        if (domain.status === "pending" && attempts >= 2) domain.status = "verified";
        log(me, "domain.verify", domain.name, ip);
        return { verified: domain.status === "verified", domain: domainView(domain) };
      }
      requireManager(me);
      if (method === "POST" && parts[2] === "dkim" && parts[3] === "rotate") {
        state.dnsChecks.set(domain.id, 2);
        log(me, "dkim.rotate", domain.name, ip);
        return { selector: "rexo202612" };
      }
      if (method === "PATCH") {
        if (body.defaultQuotaMb !== undefined) domain.defaultQuotaMb = Number(body.defaultQuotaMb);
        if (body.suspended === true) domain.status = "suspended";
        if (body.suspended === false && domain.status === "suspended") domain.status = "verified";
        log(me, "domain.update", domain.name, ip);
        return domainView(domain);
      }
      if (method === "DELETE") {
        state.mailboxes = state.mailboxes.filter((m) => m.domainId !== domain.id);
        state.aliases = state.aliases.filter((a) => a.domainId !== domain.id);
        state.domains = state.domains.filter((d) => d.id !== domain.id);
        log(me, "domain.delete", domain.name, ip);
        res.statusCode = 204;
        return undefined;
      }
    }

    /* Mailboxes and aliases share their filters. */
    const scopedDomainIds = () => {
      const organizationId = url.searchParams.get("organizationId");
      const domainId = url.searchParams.get("domainId");
      return visibleDomains(me).filter((d) => (!organizationId || d.organizationId === organizationId) && (!domainId || d.id === domainId)).map((d) => d.id);
    };

    if (parts[0] === "mailboxes") {
      if (method === "GET" && parts.length === 1) {
        const ids = scopedDomainIds();
        return paginate(state.mailboxes.filter((m) => ids.includes(m.domainId) && matches(q, m.address, m.displayName)), url);
      }
      if (method === "POST" && parts.length === 1) {
        const domain = visibleDomains(me).find((d) => d.id === body.domainId);
        const fields = {};
        if (!domain) fields.domainId = "Choose a domain.";
        const local = String(body.localPart ?? "").toLowerCase();
        if (!/^[a-z0-9._+-]+$/.test(local)) fields.localPart = "Use only letters, numbers, dots, hyphens, underscores and plus signs.";
        else if (domain && [...state.mailboxes.map((m) => m.address), ...state.aliases.map((a) => a.source)].includes(`${local}@${domain.name}`)) fields.localPart = "This address is already in use.";
        if (!body.displayName) fields.displayName = "Enter a name.";
        if (String(body.password ?? "").length < 12) fields.password = "Use at least 12 characters.";
        if (Object.keys(fields).length) fail(422, "validation_failed", "Some details need fixing.", fields);
        if (domain.status !== "verified") fail(409, "domain_not_verified", `Verify ${domain.name} before creating mailboxes on it.`);
        const mailbox = { id: randomUUID(), domainId: domain.id, address: `${local}@${domain.name}`, displayName: body.displayName, quotaMb: Number(body.quotaMb ?? domain.defaultQuotaMb), usedMb: 0, canLogin: true, canSend: true, createdAt: new Date().toISOString() };
        state.mailboxes.unshift(mailbox);
        log(me, "mailbox.create", mailbox.address, ip);
        res.statusCode = 201;
        return mailbox;
      }
      const visibleIds = visibleDomains(me).map((d) => d.id);
      const mailbox = state.mailboxes.find((m) => m.id === parts[1] && visibleIds.includes(m.domainId)) ?? fail(404, "not_found", "This mailbox could not be found.");
      if (method === "GET") return mailbox;
      if (method === "POST" && parts[2] === "password") {
        if (String(body.password ?? "").length < 12) fail(422, "validation_failed", "The password is too short.", { password: "Use at least 12 characters." });
        log(me, "mailbox.password", mailbox.address, ip);
        res.statusCode = 204;
        return undefined;
      }
      if (method === "PATCH") {
        for (const key of ["displayName", "quotaMb", "canLogin", "canSend"]) if (body[key] !== undefined) mailbox[key] = body[key];
        log(me, "mailbox.update", mailbox.address, ip);
        return mailbox;
      }
      if (method === "DELETE") {
        state.mailboxes = state.mailboxes.filter((m) => m.id !== mailbox.id);
        log(me, "mailbox.delete", mailbox.address, ip);
        res.statusCode = 204;
        return undefined;
      }
    }

    if (parts[0] === "aliases") {
      if (method === "GET" && parts.length === 1) {
        const ids = scopedDomainIds();
        return paginate(state.aliases.filter((a) => ids.includes(a.domainId) && matches(q, a.source, a.destinations.join(" "))), url);
      }
      if (method === "POST" && parts.length === 1) {
        const domain = visibleDomains(me).find((d) => d.id === body.domainId);
        const fields = {};
        if (!domain) fields.domainId = "Choose a domain.";
        const source = String(body.source ?? "").toLowerCase();
        if (domain && !source.endsWith(`@${domain.name}`)) fields.source = `The alias must end in @${domain.name}.`;
        else if ([...state.mailboxes.map((m) => m.address), ...state.aliases.map((a) => a.source)].includes(source)) fields.source = "This address is already in use.";
        if (!Array.isArray(body.destinations) || body.destinations.length === 0) fields.destinations = "Enter at least one address to deliver to.";
        if (Object.keys(fields).length) fail(422, "validation_failed", "Some details need fixing.", fields);
        const alias = { id: randomUUID(), domainId: domain.id, source, destinations: body.destinations };
        state.aliases.unshift(alias);
        log(me, "alias.create", source, ip);
        res.statusCode = 201;
        return alias;
      }
      if (method === "DELETE" && parts.length === 2) {
        const visibleIds = visibleDomains(me).map((d) => d.id);
        const alias = state.aliases.find((a) => a.id === parts[1] && visibleIds.includes(a.domainId)) ?? fail(404, "not_found", "This alias could not be found.");
        state.aliases = state.aliases.filter((a) => a.id !== alias.id);
        log(me, "alias.delete", alias.source, ip);
        res.statusCode = 204;
        return undefined;
      }
    }

    /* Administrators */
    if (parts[0] === "admins") {
      requireManager(me);
      const orgIds = visibleOrgIds(me);
      const visible = isOwner(me) ? state.admins : state.admins.filter((a) => a.roles.some((r) => r.organizationId && orgIds.includes(r.organizationId)));
      if (method === "GET" && parts.length === 1) return paginate(visible.filter((a) => matches(q, a.name, a.email)).map(publicAdmin), url);
      const checkRoles = (roles) => {
        if (!Array.isArray(roles) || roles.length === 0) fail(422, "validation_failed", "Choose a role.", { roles: "Choose a role." });
        if (!isOwner(me) && roles.some((r) => r.role === "owner" || !orgIds.includes(r.organizationId))) fail(403, "forbidden", "You can only give access to your own organisation.");
      };
      if (method === "POST" && parts.length === 1) {
        const email = String(body.email ?? "").toLowerCase();
        const fields = {};
        if (!body.name) fields.name = "Enter a name.";
        if (!/^\S+@\S+\.\S+$/.test(email)) fields.email = "Enter a full email address.";
        else if (state.admins.some((a) => a.email === email)) fields.email = "An administrator with this address already exists.";
        if (String(body.password ?? "").length < 12) fields.password = "Use at least 12 characters.";
        if (Object.keys(fields).length) fail(422, "validation_failed", "Some details need fixing.", fields);
        checkRoles(body.roles);
        const admin = { id: randomUUID(), name: body.name, email, password: body.password, mfaSecret: null, pendingMfaSecret: null, createdAt: new Date().toISOString(), roles: body.roles };
        state.admins.push(admin);
        log(me, "admin.create", email, ip);
        res.statusCode = 201;
        return publicAdmin(admin);
      }
      const admin = visible.find((a) => a.id === parts[1]) ?? fail(404, "not_found", "This administrator could not be found.");
      if (method === "PATCH") {
        if (body.roles !== undefined) {
          checkRoles(body.roles);
          const lastOwner = isOwner(admin) && state.admins.filter(isOwner).length === 1 && !body.roles.some((r) => r.role === "owner");
          if (lastOwner) fail(409, "last_owner", "This is the only server owner. Make someone else an owner first.");
          admin.roles = body.roles;
        }
        if (typeof body.name === "string") admin.name = body.name;
        log(me, "admin.update", admin.email, ip);
        return publicAdmin(admin);
      }
      if (method === "DELETE") {
        if (admin.id === me.id) fail(409, "cannot_remove_self", "You cannot remove your own account.");
        state.admins = state.admins.filter((a) => a.id !== admin.id);
        log(me, "admin.delete", admin.email, ip);
        res.statusCode = 204;
        return undefined;
      }
    }

    /* API tokens */
    if (parts[0] === "api-tokens") {
      const mine = state.tokens.filter((t) => t.adminId === me.id);
      const view = ({ id, name, createdAt, lastUsedAt, expiresAt }) => ({ id, name, createdAt, lastUsedAt, expiresAt });
      if (method === "GET" && parts.length === 1) return paginate(mine.filter((t) => matches(q, t.name)).map(view), url);
      if (method === "POST" && parts.length === 1) {
        if (!body.name) fail(422, "validation_failed", "Some details need fixing.", { name: "Enter a name." });
        const token = { id: randomUUID(), adminId: me.id, name: body.name, createdAt: new Date().toISOString(), lastUsedAt: null, expiresAt: body.expiresAt ?? null };
        state.tokens.unshift(token);
        log(me, "api_token.create", token.name, ip);
        res.statusCode = 201;
        return { ...view(token), token: `rexo_${randomBytes(24).toString("hex")}` };
      }
      if (method === "DELETE" && parts.length === 2) {
        const token = mine.find((t) => t.id === parts[1]) ?? fail(404, "not_found", "This token could not be found.");
        state.tokens = state.tokens.filter((t) => t.id !== token.id);
        log(me, "api_token.delete", token.name, ip);
        res.statusCode = 204;
        return undefined;
      }
    }

    /* Owner-only operations */
    if (parts[0] === "queue") {
      requireOwner(me);
      // Passed through as the queue agent returns it: a bare array.
      if (method === "GET" && parts.length === 1) return state.queue;
      if (method === "POST" && parts[1] === "flush") {
        state.queue = state.queue.filter((item) => item.queue_name !== "active");
        log(me, "queue.flush", "all", ip);
        res.statusCode = 204;
        return undefined;
      }
      const item = state.queue.find((entry) => entry.queue_id === parts[1]) ?? fail(404, "not_found", "This message is no longer in the queue.");
      if (method === "POST" && parts[2] === "retry") {
        log(me, "queue.retry", item.queue_id, ip);
        res.statusCode = 204;
        return undefined;
      }
      if (method === "DELETE") {
        state.queue = state.queue.filter((entry) => entry.queue_id !== item.queue_id);
        log(me, "queue.delete", item.queue_id, ip);
        res.statusCode = 204;
        return undefined;
      }
    }
    if (method === "GET" && path === "/services") {
      requireOwner(me);
      const checkedAt = new Date().toISOString();
      return [
        { name: "postgres", status: "up", detail: "Accepting connections", checkedAt },
        { name: "redis", status: "up", detail: "PONG in 1 ms", checkedAt },
        { name: "postfix", status: "up", detail: "Port 25 answered with a 220 greeting", checkedAt },
        { name: "dovecot", status: "up", detail: "IMAP greeting received", checkedAt },
        { name: "rspamd", status: "up", detail: "Controller answered", checkedAt },
        { name: "clamav", status: "down", detail: "Not enabled on this server (REXO_ANTIVIRUS=0)", checkedAt },
      ];
    }
    if (method === "GET" && path === "/audit") {
      requireManager(me);
      const action = (url.searchParams.get("action") ?? "").toLowerCase();
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      return paginate(
        state.audit.filter((e) => (!action || e.action.toLowerCase().includes(action)) && (!from || e.at >= from) && (!to || e.at <= to) && matches(q, e.actor, e.action, e.target)),
        url,
      );
    }
    if (method === "GET" && path === "/stats/overview") {
      const organizationId = url.searchParams.get("organizationId");
      const domains = visibleDomains(me).filter((d) => !organizationId || d.organizationId === organizationId);
      const ids = domains.map((d) => d.id);
      const mailboxes = state.mailboxes.filter((m) => ids.includes(m.domainId));
      return {
        organizations: organizationId ? 1 : visibleOrgIds(me).length,
        domains: domains.length,
        mailboxes: mailboxes.length,
        storageUsedMb: mailboxes.reduce((sum, m) => sum + m.usedMb, 0),
        queueSize: isOwner(me) ? state.queue.length : 0,
      };
    }

    return fail(404, "not_found", "This address does not exist in the API.");
  }

  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://mock.invalid");
    handle(req, res, url)
      .then((result) => {
        if (result === undefined) {
          if (res.statusCode === 200) res.statusCode = 204;
          res.end();
          return;
        }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(result));
      })
      .catch((error) => {
        const known = error instanceof HttpError;
        res.statusCode = known ? error.status : 500;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify({ error: { code: known ? error.code : "internal_error", message: known ? error.message : "The mock server hit an unexpected error.", ...(known && error.fields ? { fields: error.fields } : {}) } }));
        if (!known) console.error(error);
      });
  });
}

function slugify(name) {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "organisation";
}

/** Starts the mock on a port (0 picks a free one) and resolves once it is listening. */
export function startMock({ port = 0, fresh = false } = {}) {
  const server = createMockServer({ fresh });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      resolve({ url: `http://127.0.0.1:${actualPort}`, close: () => new Promise((done) => server.close(() => done(undefined))) });
    });
  });
}

// Run directly: `node mock/server.mjs [--fresh]`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fresh = process.argv.includes("--fresh");
  const { url } = await startMock({ port: Number(process.env.MOCK_PORT) || 4010, fresh });
  console.log(`MOCK Rexo API (not the real server) listening on ${url}/api/v1`);
  console.log(fresh ? `Needs setup. Setup token: ${MOCK_SETUP_TOKEN}` : `Sign in as ${MOCK_OWNER.email} with password "${MOCK_OWNER.password}"`);
  if (!fresh) console.log("Other roles, same password: orgadmin@example.org, domainadmin@example.org");
  const stop = () => process.exit(0);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
