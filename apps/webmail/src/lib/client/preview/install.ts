/**
 * Development preview only. Answers every `/mailapi/*` request in the
 * browser from the made-up mailbox in fixtures.ts, so the webmail can be
 * designed and reviewed without a mail server. Changes (archive, snooze,
 * labels, sending) are kept in memory until the page is reloaded.
 *
 * Loaded by PreviewGate through a dynamic import behind a development-only
 * check, so production builds contain none of this.
 */
import { setAssetResolver } from "@/lib/client/assets";
import type { DeliveryStatusResponse, MessageDelivery } from "@/lib/shared/delivery";
import type { InvitationView } from "@/lib/shared/workspace";
import type { DraftState, Folder, MessageDetail, MessageSummary, OutboxItem, Settings } from "@/lib/shared/types";
import type { BlockEntry, MuteEntry } from "@/lib/client/mail-types";
import { parseSearch } from "@/lib/client/search-syntax";
import { buildLayout, EMPTY_FIELDS } from "@/lib/client/signature-layouts";
import type { SignatureBook } from "@/lib/shared/signatures";
import type { MailRulesState } from "@/lib/shared/mail-rules";
import {
  type ButtonBlock,
  emptyReplyDesign,
  type HeadingBlock,
  type ImageBlock,
  newBlock,
  type SignatureBlock,
  type TextBlock,
} from "@/components/mail-rules/designer/email-design";
import { buildMessages, CONTACTS, FOLDERS, IDENTITIES, LABELS, MAILBOXES, ME, picture, PREVIEW_MARK, type FxLabel, type FxMessage } from "./fixtures";

/** Twelve signed-in mailboxes, so the long-list state of the switcher shows. */
const ACCOUNTS = [
  { address: ME.address, displayName: ME.name },
  { address: "studio@example.org", displayName: "Lindqvist Studio" },
  { address: "maya.l@example.net", displayName: "Maya (personal)" },
  { address: "board@example.org", displayName: "Housing board" },
  { address: "talks@example.com", displayName: "Spring talks" },
  { address: "tenders@example.org", displayName: "Tenders" },
  { address: "accounts@example.org", displayName: "Accounts" },
  { address: "harbour@example.org", displayName: "Harbour Hall project" },
  { address: "press@example.org", displayName: "Press desk" },
  { address: "school-pta@example.net", displayName: "School PTA" },
  { address: "archive2019@example.net", displayName: "" },
  { address: "maya@example.com", displayName: "Maya, old address" },
];
const UNREAD = [0, 3, 12, 0, 1, 5, 0, 27, 2, 0, 0, 4];

/**
 * Made-up sign-in for the preview. Any address at example.org, example.com
 * or example.net signs in with this password; anything else is refused the
 * way the real server refuses a wrong password. The signed-in mailboxes are
 * kept in sessionStorage so sign-in and sign-out survive page loads.
 */
export const PREVIEW_PASSWORD = "rexo-preview";
const PREVIEW_DOMAINS = /@example\.(org|com|net)$/i;
const SIGNED_IN_KEY = "rexo-preview-signed-in";
const MAX_ACCOUNTS = 20;

type PreviewAccount = { address: string; displayName: string };

function loadSignedIn(): PreviewAccount[] {
  try {
    const raw = window.sessionStorage.getItem(SIGNED_IN_KEY);
    if (raw) return JSON.parse(raw) as PreviewAccount[];
  } catch {
    /* fall through to the default */
  }
  return ACCOUNTS.map((a) => ({ ...a }));
}

function saveSignedIn(accounts: PreviewAccount[], active: string | null): void {
  try {
    window.sessionStorage.setItem(SIGNED_IN_KEY, JSON.stringify(accounts));
    if (active) window.sessionStorage.setItem(`${SIGNED_IN_KEY}:active`, active);
    else window.sessionStorage.removeItem(`${SIGNED_IN_KEY}:active`);
  } catch {
    /* storage is optional in the preview */
  }
}

function loadActive(accounts: PreviewAccount[]): string | null {
  try {
    const active = window.sessionStorage.getItem(`${SIGNED_IN_KEY}:active`);
    if (active && accounts.some((a) => a.address === active)) return active;
  } catch {
    /* fall through */
  }
  return accounts[0]?.address ?? null;
}

function unreadFor(address: string, index: number): number {
  const known = ACCOUNTS.findIndex((a) => a.address === address);
  return known >= 0 ? (UNREAD[known] ?? 0) : index % 3;
}

function checkPassword(address: string, password: unknown): Response | null {
  if (!PREVIEW_DOMAINS.test(address) || password !== PREVIEW_PASSWORD) {
    return fail(401, "invalid_credentials", "That email address and password don't match. Check both and try again.");
  }
  return null;
}

function displayNameFor(address: string): string {
  return ACCOUNTS.find((a) => a.address === address)?.displayName ?? "";
}

interface Template {
  id: string;
  name: string;
  subject?: string;
  html: string;
  updatedAt: string;
}

interface Held {
  item: OutboxItem;
  payload: Record<string, unknown>;
}

const initialAccounts = loadSignedIn();

/** Two made-up signatures: a full one with a logo for new mail, a short one for replies. */
function previewSignatures(): SignatureBook {
  const logo =
    "data:image/svg+xml;utf8," +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160"><rect width="160" height="160" rx="36" fill="#1f5bff"/><path d="M48 112V48h34c16 0 26 9 26 23 0 10-6 18-15 21l17 20H92L77 94H66v18z" fill="#fff"/><path d="M66 63v17h15c6 0 9-3 9-8.5S87 63 81 63z" fill="#1f5bff"/></svg>',
    );
  const fields = { ...EMPTY_FIELDS, name: ME.name, title: "Principal architect", company: "Lindqvist Studio", phone: "+46 8 555 014 20", email: ME.address, website: "lindqvist.example.org", linkedin: "linkedin.com/in/example", image: logo };
  const now = new Date().toISOString();
  return {
    items: [
      { id: "sigStudio001", name: "Studio", html: buildLayout("logo", fields), updatedAt: now },
      { id: "sigShort0002", name: "Short", html: buildLayout("compact", { ...fields, phone: "", website: "" }), updatedAt: now },
    ],
    defaults: { newMessages: "sigStudio001", replies: "sigShort0002" },
    byAddress: {},
  };
}

/** A designed automatic reply for the holidays, so the designer has something to show. */
function previewMailRules(): MailRulesState {
  const design = emptyReplyDesign();
  design.blocks = [
    { ...(newBlock("image", "logo") as ImageBlock), src: `${window.location.origin}/icon.svg`, alt: "Lindqvist Studio", width: 18, align: "left", paddingTop: 28 },
    { ...(newBlock("heading", "title") as HeadingBlock), text: "Away until Monday 5 January", level: 2 },
    {
      ...(newBlock("text", "body") as TextBlock),
      html: "<p>Thank you for your message. The studio is closed over the holidays and I will reply when I am back.</p><p>For anything urgent on site, call the office or write to <a href=\"mailto:office@lindqvist.example.org\">office@lindqvist.example.org</a>.</p>",
    },
    { ...(newBlock("button", "cta") as ButtonBlock), label: "See our holiday hours", url: "https://lindqvist.example.org/hours", paddingBottom: 20 },
    newBlock("divider", "line"),
    { ...(newBlock("signature", "sig") as SignatureBlock), html: "<p><strong>Maya Lindqvist</strong><br>Principal architect, Lindqvist Studio<br>+46 8 555 014 20</p>", paddingBottom: 28 },
  ];
  return {
    address: ME.address,
    rules: [],
    vacation: {
      enabled: true,
      startDate: null,
      endDate: null,
      startZone: "+0100",
      endZone: "+0100",
      subject: "Out of the office until 5 January",
      message: "Thank you for your message. I am away until Monday 5 January.",
      days: 7,
      onlyContacts: false,
      format: "designed",
      design,
    },
    forwardingAllowed: false,
    aliases: [],
    active: true,
    modifiedElsewhere: false,
    otherScripts: [],
    contactsCount: 0,
  };
}

const state = {
  messages: buildMessages(),
  folders: FOLDERS.map((f) => ({ ...f })),
  labels: LABELS.map((l) => ({ ...l })) as FxLabel[],
  templates: [
    { id: "tpl0001a", name: "Thanks, I will get back to you", subject: "", html: "<div>Thanks for getting in touch. I'm on site most of this week and will reply properly by Friday.</div>", updatedAt: new Date().toISOString() },
    { id: "tpl0002b", name: "Fee proposal follow-up", subject: "Fee proposal", html: "<div>Hello,</div><div><br></div><div>Thank you for your enquiry. Our fee proposal is attached. It covers concept design through to planning, with later stages priced separately.</div>", updatedAt: new Date().toISOString() },
  ] as Template[],
  outbox: [] as Held[],
  undo: new Map<string, FxMessage[]>(),
  settings: { displayName: ME.name, signature: "Maya Lindqvist\nLindqvist Studio", theme: "system", density: "comfortable", undoSendSeconds: 10, trustedImageSenders: ["@fieldnotes.example.com"], trackingDefault: { opens: false, clicks: false } } as Settings,
  signatures: previewSignatures(),
  mailRules: previewMailRules(),
  nextUid: 900,
  accounts: initialAccounts,
  /** The mailbox this page works on; null when signed out of every mailbox. */
  active: loadActive(initialAccounts) as string | null,
  accountsAsked: 0,
  notes: new Map<string, string>(),
  followups: [] as Array<{ id: string; messageId: string; subject: string; to: string[]; sentAt: string; dueAt: string; status: "waiting" | "due" | "replied" }>,
  mutes: [{ id: "mu000001", subject: "Re: Parking at the studio", messageId: "parking@example.org", createdAt: new Date().toISOString() }] as MuteEntry[],
  blocks: [{ id: "bl000001", value: "@prizes.example.net", createdAt: new Date().toISOString() }] as BlockEntry[],
};

{
  // A note on the Harbour Hall conversation, and two follow-ups.
  const root = state.messages.find((m) => m.threadId === "harbour");
  if (root) state.notes.set(root.messageId, "Call Priya before Friday about the stair finishes. Client prefers oak.");
  const lindholm = state.messages.find((m) => m.subject.startsWith("Lindholm kitchen"));
  const talks = state.messages.find((m) => m.subject === "Re: Speaking at the spring talks?");
  const day = 86_400_000;
  if (lindholm) state.followups.push({ id: "fu000001", messageId: lindholm.messageId, subject: lindholm.subject, to: ["clara@example.net", "ben.okafor@example.org"], sentAt: lindholm.date, dueAt: new Date(Date.now() + 2 * day).toISOString(), status: "waiting" });
  if (talks) state.followups.push({ id: "fu000002", messageId: talks.messageId, subject: talks.subject, to: ["felix.moreau@example.com"], sentAt: talks.date, dueAt: new Date(Date.now() - 4 * day).toISOString(), status: "due" });
  state.followups.push({ id: "fu000003", messageId: "<old@example.org>", subject: "Quote for the timber samples", to: ["noor.haddad@example.net"], sentAt: new Date(Date.now() - 9 * day).toISOString(), dueAt: new Date(Date.now() - 6 * day).toISOString(), status: "replied" });
}

// Something already waiting to go out later, for the Scheduled view.
state.outbox.push({
  item: { id: "ob-preview-1", state: "scheduled", sendAt: nextMorning(), subject: "Harbour Hall: planning set for review", to: "Priya Raman <priya.raman@example.com>" },
  payload: { to: "Priya Raman <priya.raman@example.com>", cc: "", bcc: "", subject: "Harbour Hall: planning set for review", format: "html", html: "<div>Priya, the planning set is attached for a last look before Friday.</div>", text: "", uploads: [] },
});

function nextMorning(): number {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d.getTime();
}

/* -------------------------------- Helpers -------------------------------- */

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
function fail(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const id8 = () => Math.random().toString(36).slice(2, 10).padEnd(8, "0");

function summary(m: FxMessage): MessageSummary {
  const copy: Record<string, unknown> = { ...m };
  for (const key of ["html", "text", "attachments", "keywords", "unsubscribe", "receiptRequested", "invitation", "detailExtra"]) delete copy[key];
  if (m.keywords.length > 0) copy.keywords = m.keywords;
  if (m.invitation) copy.isInvitation = true;
  if (state.notes.has(m.messageId)) copy.hasNote = true;
  return copy as unknown as MessageSummary;
}

function recount(): void {
  for (const f of state.folders) {
    const here = state.messages.filter((m) => m.folder === f.path);
    f.total = here.length;
    f.unread = here.filter((m) => !m.flags.seen).length;
  }
}

function matches(m: FxMessage, p: URLSearchParams): boolean {
  const has = (hay: string, needle: string | null) => !needle || hay.toLowerCase().includes(needle.toLowerCase());
  const people = (list: { name: string; address: string }[]) => list.map((a) => `${a.name} ${a.address}`).join(" ");
  const q = p.get("q");
  if (q) {
    for (const t of parseSearch(q)) {
      const hay =
        t.field === "from" ? people(m.from) : t.field === "to" || t.field === "cc" ? people([...m.to, ...m.cc]) : t.field === "subject" ? m.subject : `${m.subject} ${people(m.from)} ${people(m.to)} ${m.text}`;
      let ok: boolean;
      if (t.field === "has") ok = m.attachments.length > 0;
      else if (t.field === "is") ok = t.value === "unread" ? !m.flags.seen : t.value === "read" ? m.flags.seen : t.value === "starred" ? m.flags.flagged : t.value === "pinned" ? !!m.pinned : true;
      else if (t.field === "label") ok = !!m.labels?.some((id) => state.labels.find((l) => l.id === id)?.name.toLowerCase().includes(t.value.toLowerCase()));
      else if (t.field === "after") ok = m.date >= t.value;
      else if (t.field === "before") ok = m.date < t.value;
      else if (t.field === "larger") ok = true;
      else ok = hay.toLowerCase().includes(t.value.toLowerCase());
      if (t.negated ? ok : !ok) return false;
    }
  }
  if (!has(people(m.from), p.get("from"))) return false;
  if (!has(people(m.to), p.get("to"))) return false;
  if (!has(m.subject, p.get("subject"))) return false;
  if (!has(m.text, p.get("body"))) return false;
  if (p.get("unread") === "1" && m.flags.seen) return false;
  if (p.get("flagged") === "1" && !m.flags.flagged) return false;
  const filter = p.get("filter");
  if (filter === "unread" && m.flags.seen) return false;
  if (filter === "flagged" && !m.flags.flagged) return false;
  if (filter === "attachments" && !m.attachments.some((a) => a.contentType !== "text/calendar")) return false;
  if (filter === "newsletters" && !m.isNewsletter) return false;
  if (filter?.startsWith("labels:") && !m.labels?.includes(filter.slice(7))) return false;
  if (filter === "pinned" && !m.pinned) return false;
  if (filter === "needs-reply" && (m.flags.answered || m.isNewsletter || m.from[0]?.address === ME.address || Date.now() - Date.parse(m.date) > 14 * 86_400_000 || m.folder !== "INBOX" || m.threadId === "harbour")) return false;
  if (filter === "tracked" && !TRACKED.has(m.subject)) return false;
  return true;
}

function page(items: FxMessage[], p: URLSearchParams, folder: string) {
  const pageNo = Number(p.get("page") ?? 1) || 1;
  const size = Number(p.get("pageSize") ?? 50) || 50;
  // Pinned mail first on the first page, the way the server sends it.
  const sorted = [...items].sort((a, b) => (pageNo === 1 ? Number(!!b.pinned) - Number(!!a.pinned) : 0) || b.date.localeCompare(a.date));
  return { folder, items: sorted.slice((pageNo - 1) * size, pageNo * size).map(summary), total: sorted.length, page: pageNo, pageSize: size };
}

function find(folder: string | null, uid: number): FxMessage | undefined {
  return state.messages.find((m) => m.folder === folder && m.uid === uid);
}

function roleFolder(owner: string | null, role: Folder["role"]): string | undefined {
  return state.folders.find((f) => f.owner === owner && f.role === role)?.path;
}

function snapshot(): string {
  const undoId = `u-${id8()}`;
  state.undo.set(undoId, state.messages.map((m) => ({ ...m, flags: { ...m.flags }, labels: [...(m.labels ?? [])] })));
  return undoId;
}

function detail(m: FxMessage): MessageDetail {
  return {
    ...summary(m),
    bcc: [],
    replyTo: [],
    inReplyTo: "",
    references: [],
    html: m.html,
    text: m.text,
    attachments: m.attachments,
    hasRemoteImages: false,
    remoteImagesLoaded: false,
    ...(m.unsubscribe ? { unsubscribe: m.unsubscribe } : {}),
    ...(m.detailExtra ?? {}),
  };
}

function delivery(m: FxMessage): MessageDelivery {
  return {
    messageId: m.messageId,
    recipients: [...m.to, ...m.cc].map((a, i) => ({
      address: a.address,
      origAddress: null,
      state: i === 1 ? "deferred" : "delivered",
      at: m.date,
      reason: i === 1 ? "The receiving server asked us to try again later. We will keep trying for five days." : "Delivered to the recipient's mail server.",
      detail: i === 1 ? "451 4.7.1 Try again later" : "250 2.0.0 OK queued",
      local: false,
      events: [],
    })),
    receipts: m.to[0]?.name === "Clara Jensen" ? [{ recipient: m.to[0].address, disposition: "displayed", at: m.date }] : [],
    readSignal: null,
  };
}

function invitation(): InvitationView {
  const start = new Date();
  start.setDate(start.getDate() + ((5 - start.getDay() + 7) % 7 || 7));
  start.setHours(14, 0, 0, 0);
  return {
    method: "REQUEST",
    uid: `design-review-${PREVIEW_MARK}`,
    summary: "Design review",
    location: "Studio meeting room",
    description: "Harbour Hall planning set, stair options, finishes.",
    allDay: false,
    start: start.toISOString(),
    end: new Date(start.getTime() + 3_600_000).toISOString(),
    recurrence: null,
    organizer: { email: "jonas.weber@example.com", name: "Jonas Weber" },
    attendees: [
      { email: ME.address, name: ME.name, partstat: "NEEDS-ACTION" },
      { email: "priya.raman@example.com", name: "Priya Raman", partstat: "ACCEPTED" },
    ],
    replyFrom: null,
    myResponse: null,
    inCalendar: false,
    outdated: false,
    fromMe: false,
  };
}

function outboxItems(): OutboxItem[] {
  const now = Date.now();
  for (const held of state.outbox) {
    if (held.item.state === "scheduled" && held.item.sendAt <= now) {
      held.item = { ...held.item, state: "sent", savedToSent: true };
      const p = held.payload;
      state.messages.push({
        ...buildMessages()[0]!,
        folder: "Sent",
        uid: state.nextUid++,
        threadId: `t-sent-${held.item.id}`,
        subject: String(p.subject ?? ""),
        from: [ME],
        to: [{ name: "", address: String(p.to ?? "") }],
        date: new Date().toISOString(),
        preview: String(p.text || String(p.html ?? "").replace(/<[^>]+>/g, " ")).slice(0, 140),
        html: String(p.html || "") || null,
        text: String(p.text ?? ""),
        attachments: [],
        labels: [],
        keywords: [],
      });
    }
  }
  return state.outbox.map((h) => h.item);
}

async function body(init: RequestInit | undefined): Promise<Record<string, unknown>> {
  if (!init?.body || typeof init.body !== "string") return {};
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/* --------------------------------- Routes -------------------------------- */

async function route(url: URL, method: string, init: RequestInit | undefined): Promise<Response> {
  const path = url.pathname.replace(/^\/mailapi/, "");
  const p = url.searchParams;
  const b = method === "GET" ? {} : await body(init);
  recount();

  /* ---- Sign-in ---- */
  if (path === "/auth/login" && method === "POST") {
    await sleep(400);
    const address = String(b.address ?? "").trim().toLowerCase();
    const refused = checkPassword(address, b.password);
    if (refused) return refused;
    // Signing in on the sign-in page replaces the active mailbox and keeps the others.
    if (!state.accounts.some((a) => a.address === address)) {
      if (state.accounts.length >= MAX_ACCOUNTS) state.accounts.pop();
      state.accounts.unshift({ address, displayName: displayNameFor(address) });
    }
    state.active = address;
    saveSignedIn(state.accounts, state.active);
    return json({ address });
  }
  if (state.active === null && path !== "/auth/logout") {
    return fail(401, "signed_out", "You are signed out. Sign in again to continue.");
  }
  if (path === "/session") {
    return json(sessionInfo());
  }
  if (path === "/settings" && method === "PUT") {
    state.settings = { ...state.settings, ...(b as Partial<Settings>) };
    return json(state.settings);
  }
  /* ---- Signatures: kept as written (nothing to clean in the preview); pictures stay in this page ---- */
  if (path === "/signatures") {
    if (method === "PUT") state.signatures = b as unknown as SignatureBook;
    return json(state.signatures);
  }
  if (path === "/signatures/images" && method === "PUT") {
    const file = init?.body instanceof Blob ? init.body : null;
    if (!file || !/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return fail(415, "image_type", "Use a PNG, JPEG, GIF or WebP picture.");
    return json({ id: id8(), url: URL.createObjectURL(file) }, 201);
  }
  if (path === "/signatures/compose") {
    const s = state.signatures.items.find((x) => x.id === b.id);
    if (!s) return fail(404, "signature_not_found", "That signature no longer exists.");
    const text = s.html.replace(/<br\s*\/?>|<\/(div|p|tr)>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\n{2,}/g, "\n").trim();
    return json({ id: s.id, html: s.html, text, images: [] });
  }
  if (path === "/signatures/clean" || path === "/compose-html/clean") {
    // The real server cleans with its sanitiser; here scripts and handlers are simply stripped.
    const html = String(b.html ?? "").replace(/<(script|style|iframe)[\s\S]*?<\/\1>/gi, "").replace(/\son\w+="[^"]*"/gi, "");
    return json({ html });
  }
  if (path === "/folders") {
    if (method === "GET") return json({ items: state.folders });
    if (method === "POST") {
      const name = String(b.name ?? "").trim();
      const parent = String(b.parent ?? "");
      const newPath = parent ? `${parent}/${name}` : name;
      state.folders.push({ path: newPath, name, delimiter: "/", parentPath: parent, role: null, selectable: true, total: 0, unread: 0, owner: null, ownerRoot: null });
      return json({ path: newPath }, 201);
    }
    if (method === "PATCH") {
      const f = state.folders.find((x) => x.path === b.path);
      if (f) f.name = String(b.name);
      return json({ path: f?.path ?? b.path });
    }
    if (method === "DELETE") {
      state.folders = state.folders.filter((x) => x.path !== b.path);
      state.messages = state.messages.filter((m) => m.folder !== b.path);
      return json({ ok: true });
    }
  }
  if (path === "/folders/empty") {
    state.messages = state.messages.filter((m) => m.folder !== b.path);
    return json({ ok: true });
  }
  if (path === "/quota") return json({ storage: { usedBytes: 3.2 * 1024 ** 3, limitBytes: 10 * 1024 ** 3 } });
  if (path === "/sharing/mailboxes") return json({ items: MAILBOXES });
  if (path === "/sharing/identities") return json({ items: IDENTITIES });
  if (path === "/sharing/moderation") return json({ groups: [], items: [] });
  if (path === "/sharing/delegates") return json({ items: [] });
  if (path === "/identity/app-passwords" || path === "/identity/passkeys") return json({ items: [] });

  if (path === "/messages") {
    const folder = p.get("folder") ?? "INBOX";
    return json(page(state.messages.filter((m) => m.folder === folder && matches(m, p)), p, folder));
  }
  if (path === "/search") {
    const trash = p.get("trash") === "1";
    const skip = new Set(state.folders.filter((f) => !trash && (f.role === "trash" || f.role === "junk")).map((f) => f.path));
    return json({ ...page(state.messages.filter((m) => !skip.has(m.folder) && matches(m, p)), p, "*"), truncated: false, skipped: [] });
  }
  if (path === "/thread") {
    const m = find(p.get("folder"), Number(p.get("uid")));
    if (!m) return fail(404, "not_found", "That message is no longer here. It may have been moved or deleted.");
    const items = state.messages.filter((x) => x.threadId === m.threadId && (x.folder === m.folder || x.folder === "Sent")).sort((a, b2) => a.date.localeCompare(b2.date));
    return json({ items: items.map(summary) });
  }
  if (path === "/message") {
    const m = find(p.get("folder"), Number(p.get("uid")));
    if (!m) return fail(404, "not_found", "That message is no longer here. It may have been moved or deleted.");
    await sleep(120);
    const d = detail(m);
    const trustedSender = state.settings.trustedImageSenders?.some((t) => (t.startsWith("@") ? m.from[0]?.address.endsWith(t) : t === m.from[0]?.address));
    if (d.remoteImages && (p.get("images") === "1" || trustedSender)) {
      d.remoteImages = { ...d.remoteImages, loaded: true };
      d.remoteImagesLoaded = true;
    }
    return json(d);
  }
  if (path === "/messages/action") {
    const folder = String(b.folder);
    const uids = (b.uids as number[]) ?? [];
    const action = String(b.action);
    const hits = state.messages.filter((m) => m.folder === folder && uids.includes(m.uid));
    const owner = state.folders.find((f) => f.path === folder)?.owner ?? null;
    const undoId = ["read"].includes(action) ? undefined : snapshot();
    const moveTo = (target: string | undefined) => {
      if (!target) return;
      for (const m of hits) m.folder = target;
    };
    for (const m of hits) {
      if (action === "read") m.flags.seen = true;
      if (action === "unread") m.flags.seen = false;
      if (action === "flag") m.flags.flagged = true;
      if (action === "unflag") m.flags.flagged = false;
      if (action === "label" && !m.labels?.includes(String(b.labelId))) m.labels = [...(m.labels ?? []), String(b.labelId)];
      if (action === "unlabel") m.labels = (m.labels ?? []).filter((l) => l !== b.labelId);
      if (action === "pin") m.pinned = true;
      if (action === "unpin") m.pinned = false;
    }
    if (action === "archive") moveTo(roleFolder(owner, "archive"));
    if (action === "junk") moveTo(roleFolder(owner, "junk"));
    if (action === "notjunk") moveTo(roleFolder(owner, "inbox"));
    if (action === "move") moveTo(String(b.target));
    if (action === "delete") {
      const trash = roleFolder(owner, "trash");
      if (folder === trash) state.messages = state.messages.filter((m) => !hits.includes(m));
      else moveTo(trash);
    }
    return json({ affected: hits.length, undoId });
  }
  if (path === "/undo") {
    for (const id of (b.ids as string[]) ?? []) {
      const before = state.undo.get(id);
      if (before) state.messages = before;
      state.undo.delete(id);
    }
    return json({ ok: true });
  }

  /* ---- Snooze ---- */
  if (path === "/snooze") {
    if (method === "GET") {
      return json({ items: state.messages.filter((m) => m.folder === "Snoozed").map((m) => ({ uid: m.uid, until: m.snoozedUntil, subject: m.subject, from: m.from[0], date: m.date })) });
    }
    if (method === "POST") {
      const undoId = snapshot();
      const hits = state.messages.filter((m) => m.folder === b.folder && ((b.uids as number[]) ?? []).includes(m.uid));
      for (const m of hits) {
        m.folder = "Snoozed";
        m.snoozedUntil = String(b.until);
        m.keywords = m.keywords.filter((k) => k !== "$RexoSnoozed");
      }
      return json({ items: hits.map((m) => ({ uid: m.uid, until: m.snoozedUntil })), undoId });
    }
    if (method === "DELETE") {
      for (const m of state.messages.filter((x) => x.folder === "Snoozed" && ((b.uids as number[]) ?? []).includes(x.uid))) {
        m.folder = "INBOX";
        delete m.snoozedUntil;
        m.flags.seen = false;
      }
      return json({ affected: ((b.uids as number[]) ?? []).length });
    }
  }

  /* ---- Labels ---- */
  if (path === "/labels") {
    if (method === "GET") return json({ items: state.labels });
    if (method === "POST") {
      const label: FxLabel = { id: id8(), name: String(b.name ?? "").trim().slice(0, 40), color: (b.color as FxLabel["color"]) ?? "blue" };
      if (!label.name) return fail(400, "invalid_request", "Give the label a name.");
      state.labels.push(label);
      return json(label, 201);
    }
  }
  if (path.startsWith("/labels/")) {
    const id = path.slice(8);
    const label = state.labels.find((l) => l.id === id);
    if (!label) return fail(404, "not_found", "That label no longer exists.");
    if (method === "PATCH") {
      if (typeof b.name === "string") label.name = b.name;
      if (typeof b.color === "string") label.color = b.color as FxLabel["color"];
      return json(label);
    }
    if (method === "DELETE") {
      state.labels = state.labels.filter((l) => l.id !== id);
      for (const m of state.messages) m.labels = (m.labels ?? []).filter((l) => l !== id);
      return json({ ok: true });
    }
  }

  /* ---- Saved replies ---- */
  if (path === "/templates") {
    if (method === "GET") return json({ items: state.templates });
    if (method === "POST") {
      const t: Template = { id: id8(), name: String(b.name ?? "").slice(0, 60), subject: typeof b.subject === "string" ? b.subject : undefined, html: String(b.html ?? ""), updatedAt: new Date().toISOString() };
      state.templates.push(t);
      return json(t, 201);
    }
  }
  if (path.startsWith("/templates/")) {
    const id = path.slice(11);
    if (method === "DELETE") {
      state.templates = state.templates.filter((t) => t.id !== id);
      return json({ ok: true });
    }
    const t = state.templates.find((x) => x.id === id);
    if (t && method === "PATCH") {
      Object.assign(t, b, { updatedAt: new Date().toISOString() });
      return json(t);
    }
  }

  /* ---- Accounts ---- */
  if (path === "/accounts") {
    state.accountsAsked += 1;
    // The first answer has some counts still unknown, as a busy server would send.
    return json({
      active: state.active,
      items: state.accounts.map((a, i) => ({ ...a, unread: state.accountsAsked === 1 && i % 4 === 3 ? null : unreadFor(a.address, i) })),
    });
  }
  if (path === "/accounts/switch") {
    const target = state.accounts.find((a) => a.address === b.address);
    if (!target) return fail(401, "account_signed_out", "That mailbox is no longer signed in here. Sign in to it again.");
    state.active = target.address;
    saveSignedIn(state.accounts, state.active);
    return json(sessionInfo());
  }
  if (path === "/accounts/add") {
    await sleep(400);
    const address = String(b.address ?? "").trim().toLowerCase();
    const refused = checkPassword(address, b.password);
    if (refused) return refused;
    if (!state.accounts.some((a) => a.address === address)) {
      if (state.accounts.length >= MAX_ACCOUNTS) {
        return fail(409, "too_many_accounts", "You can be signed in to up to 20 mailboxes. Sign out of one first.");
      }
      state.accounts.push({ address, displayName: displayNameFor(address) });
    }
    state.active = address;
    saveSignedIn(state.accounts, state.active);
    return json({ address });
  }
  if (path === "/accounts/sign-out" || path === "/auth/logout") {
    // No address on sign-out means every mailbox; logout means the current one.
    const target = path === "/auth/logout" ? state.active : typeof b.address === "string" ? b.address : null;
    state.accounts = target ? state.accounts.filter((a) => a.address !== target) : [];
    if (!state.active || !state.accounts.some((a) => a.address === state.active)) state.active = state.accounts[0]?.address ?? null;
    saveSignedIn(state.accounts, state.active);
    return json({ ok: true, active: state.active });
  }

  /* ---- Tracking ---- */
  if (path === "/tracking") {
    const ids = (p.get("messageIds") ?? "").split(",").filter(Boolean);
    const items = state.messages.filter((m) => ids.includes(m.messageId) && TRACKED.has(m.subject)).map((m) => ({ messageId: m.messageId, ...TRACKED.get(m.subject)!.summary }));
    return json({ items });
  }
  if (path.startsWith("/tracking/")) {
    const id = decodeURIComponent(path.slice(10));
    const m = state.messages.find((x) => x.messageId === id);
    const t = m && TRACKED.get(m.subject);
    if (!m || !t) return json({ messageId: id, opens: 0, uniqueOpens: 0, clicks: 0, links: [], events: [] });
    return json({ messageId: id, ...t.summary, ...t.detail(m.date) });
  }

  /* ---- Follow-ups ---- */
  if (path === "/followups") {
    if (method === "GET") return json({ items: state.followups });
    if (method === "POST") {
      const m = find(String(b.folder), Number(b.uid));
      const days = Number(b.days) || 3;
      const item = { id: id8(), messageId: m?.messageId ?? "", subject: m?.subject ?? "", to: m?.to.map((a) => a.address) ?? [], sentAt: m?.date ?? new Date().toISOString(), dueAt: new Date(Date.now() + days * 86_400_000).toISOString(), status: "waiting" as const };
      state.followups.push(item);
      return json(item, 201);
    }
  }
  if (path.startsWith("/followups/") && method === "DELETE") {
    state.followups = state.followups.filter((f) => f.id !== path.slice(11));
    return json({ ok: true });
  }

  /* ---- Notes ---- */
  if (path === "/notes") {
    if (method === "GET") {
      const note = state.notes.get(p.get("messageId") ?? "") ?? null;
      return json({ note, ...(note ? { updatedAt: new Date().toISOString() } : {}) });
    }
    if (method === "PUT") {
      const note = String(b.note ?? "").slice(0, 2000);
      if (note) state.notes.set(String(b.messageId), note);
      else state.notes.delete(String(b.messageId));
      return json({ ok: true });
    }
  }

  /* ---- Mute and block ---- */
  if (path === "/mute") {
    if (method === "GET") return json({ items: state.mutes });
    if (method === "POST") {
      const m = find(String(b.folder), Number(b.uid));
      const entry: MuteEntry = { id: id8(), subject: m?.subject ?? "", messageId: m?.messageId ?? "", createdAt: new Date().toISOString() };
      state.mutes.push(entry);
      return json(entry, 201);
    }
  }
  if (path.startsWith("/mute/") && method === "DELETE") {
    state.mutes = state.mutes.filter((x) => x.id !== path.slice(6));
    return json({ ok: true });
  }
  if (path === "/block") {
    if (method === "GET") return json({ items: state.blocks });
    if (method === "POST") {
      const entry: BlockEntry = { id: id8(), value: String(b.address).toLowerCase(), createdAt: new Date().toISOString() };
      state.blocks.push(entry);
      return json(entry, 201);
    }
  }
  if (path.startsWith("/block/") && method === "DELETE") {
    state.blocks = state.blocks.filter((x) => x.id !== path.slice(7));
    return json({ ok: true });
  }

  /* ---- Images, search terms, attachments, storage ---- */
  if (path === "/settings/trusted-image-senders") {
    const list = new Set(state.settings.trustedImageSenders ?? []);
    if (typeof b.add === "string") list.add(b.add.toLowerCase());
    if (typeof b.remove === "string") list.delete(b.remove);
    state.settings = { ...state.settings, trustedImageSenders: [...list] };
    return json({ trustedImageSenders: [...list] });
  }
  if (path === "/search/parse") return json({ terms: parseSearch(p.get("q") ?? "") });
  if (path === "/attachments") {
    const type = p.get("type");
    const from = (p.get("from") ?? "").toLowerCase();
    const kind = (ct: string) => (ct.startsWith("image/") ? "image" : ct === "application/pdf" ? "pdf" : /sheet|word|document/.test(ct) ? "document" : /zip/.test(ct) ? "archive" : "other");
    const items = state.messages
      .filter((m) => ["INBOX", "Archive", "Sent"].includes(m.folder))
      .flatMap((m) => m.attachments.filter((a) => a.contentType !== "text/calendar").map((a) => ({ folder: m.folder, uid: m.uid, messageId: m.messageId, subject: m.subject, from: m.from[0]!, date: m.date, ...a })))
      .filter((a) => (!type || kind(a.contentType) === type) && (!from || `${a.from.name} ${a.from.address}`.toLowerCase().includes(from)))
      .sort((x, y) => y.date.localeCompare(x.date));
    return json({ items, hasMore: false });
  }
  if (path === "/storage/largest") {
    const largest = [...state.messages].filter((m) => m.folder !== "Trash").sort((x, y) => y.size - x.size).slice(0, 12);
    const senders = new Map<string, { address: string; name: string; count: number; bytes: number }>();
    for (const m of state.messages) {
      const a = m.from[0]!;
      const s0 = senders.get(a.address) ?? { address: a.address, name: a.name, count: 0, bytes: 0 };
      s0.count += 1;
      s0.bytes += m.size;
      senders.set(a.address, s0);
    }
    return json({ messages: largest.map((m) => ({ folder: m.folder, uid: m.uid, subject: m.subject, from: m.from[0], date: m.date, size: m.size })), senders: [...senders.values()].sort((x, y) => y.bytes - x.bytes).slice(0, 8) });
  }

  /* ---- Unsubscribe ---- */
  if (path === "/unsubscribe") {
    const m = find(String(b.folder), Number(b.uid));
    await sleep(400);
    if (m?.unsubscribe?.method === "link") return json({ result: "open", url: "https://news.example.com/unsubscribe" });
    return json({ result: "done" });
  }

  /* ---- Sending ---- */
  if (path === "/outbox") {
    if (method === "GET") return json({ items: outboxItems() });
    if (method === "POST") {
      const item: OutboxItem = { id: `ob-${id8()}`, state: "scheduled", sendAt: Date.now() + (state.settings.undoSendSeconds ?? 10) * 1000, subject: String(b.subject ?? ""), to: String(b.to ?? "") };
      state.outbox.push({ item, payload: b });
      return json(item, 201);
    }
    if (method === "PATCH") {
      const held = state.outbox.find((h) => h.item.id === b.id);
      if (held && b.action === "send-now") held.item = { ...held.item, sendAt: Date.now() };
      if (b.action === "dismiss") state.outbox = state.outbox.filter((h) => h.item.id !== b.id);
      return json({ ok: true });
    }
    if (method === "DELETE") return cancelHeld(String(b.id), b.keep === "draft");
  }
  if (path.startsWith("/outbox/") && method === "DELETE") return cancelHeld(path.slice(8), false);
  if (path === "/send") {
    if (typeof b.sendAt === "string") {
      const item: OutboxItem = { id: `ob-${id8()}`, state: "scheduled", sendAt: new Date(b.sendAt).getTime(), subject: String(b.subject ?? ""), to: String(b.to ?? "") };
      state.outbox.push({ item, payload: b });
      return json({ ok: true, scheduled: item }, 201);
    }
    return json({ ok: true, savedToSent: true });
  }
  if (path === "/drafts") {
    if (method === "GET") {
      const m = find(p.get("folder"), Number(p.get("uid")));
      const draft: DraftState = { to: m?.to.map((a) => `${a.name} <${a.address}>`).join(", ") ?? "", cc: "", bcc: "", subject: m?.subject ?? "", format: "html", html: `<div>${m?.text ?? ""}</div>`, text: "", uploads: [], inReplyTo: "", references: [] };
      return json(draft);
    }
    if (method === "POST") return json({ folder: "Drafts", uid: state.nextUid++ });
    if (method === "DELETE") return json({ ok: true });
  }
  if (path === "/uploads/from-message") return json({ items: [] });
  if (path === "/suggest" || path === "/workspace/contacts/suggest") {
    const q = (p.get("q") ?? "").toLowerCase();
    return json({ items: CONTACTS.filter((c) => !q || `${c.name} ${c.address}`.toLowerCase().includes(q)).map((c) => ({ name: c.name, email: c.address })) });
  }

  /* ---- Delivery, receipts, invitations, assistant ---- */
  if (path === "/delivery/options") return json({ available: true, readSignalAllowed: true });
  if (path === "/delivery/status") {
    const ids = (b.messageIds as string[]) ?? [];
    const response: DeliveryStatusResponse = { available: true, items: state.messages.filter((m) => ids.includes(m.messageId)).map(delivery) };
    return json(response);
  }
  if (path === "/delivery/receipt") {
    if (method === "POST") return json({ ok: true });
    const m = find(p.get("folder"), Number(p.get("uid")));
    return json({ request: m?.receiptRequested ? { to: m.from[0]?.address ?? null, answered: false } : null });
  }
  if (path === "/workspace/invitation") return json(invitation());
  if (path === "/ai/status") {
    return json({ enabled: true, provider: { name: "local", kind: "ollama", label: "Studio server", selfHosted: true }, model: "preview", learnFromSent: 0, savedAnswers: [], notice: null });
  }
  if (path === "/ai/draft") {
    const words = "Thanks Priya, the revised sheets look good. Moving the core works for me, and I'm happy with the stair renders. I'll confirm the planning set by Thursday.".split(" ");
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const enc = new TextEncoder();
        for (const w of words) {
          controller.enqueue(enc.encode(`${JSON.stringify({ type: "text", text: `${w} ` })}\n`));
          await sleep(30);
        }
        controller.enqueue(enc.encode(`${JSON.stringify({ type: "done", stopReason: "end", message: null })}\n`));
        controller.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson" } });
  }
  if (path.startsWith("/workspace/")) return json({ items: [] });
  // Filters are not shown in the preview; the automatic reply is, with a designed reply to look at.
  if (path === "/mail-rules") {
    if (method === "PUT" && b.vacation) state.mailRules = { ...state.mailRules, vacation: b.vacation as MailRulesState["vacation"] };
    return json(state.mailRules);
  }
  if (path === "/mail-rules/images") {
    if (method === "POST") {
      const file = init?.body instanceof Blob ? init.body : null;
      if (!file || !/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return fail(415, "image_type", "Use a PNG, JPEG, GIF or WebP picture.");
      // Stands in for the public address the API would give; the preview's own icon, so it shows.
      return json({ url: `${window.location.origin}/icon.svg`, width: 160, height: 160 }, 201);
    }
    return json({ items: [{ url: `${window.location.origin}/icon.svg`, fileName: "logo.svg", width: 160, height: 160 }] });
  }

  return fail(404, "not_found", `The preview has no answer for ${path}.`);
}

function sessionInfo() {
  const account = state.accounts.find((a) => a.address === state.active) ?? { address: state.active ?? ME.address, displayName: "" };
  return {
    address: account.address,
    csrf: "preview",
    settings: { ...state.settings, displayName: account.displayName || state.settings.displayName },
    mailApp: { host: "mail.example.org", imapPort: 993, smtpPort: 465, smtpStartTlsPort: 587 },
    maxAttachmentBytes: 25 * 1024 * 1024,
    trackingAllowed: { opens: true, clicks: true },
  };
}

/** Sent messages with tracking on, by subject. */
const TRACKED = new Map([
  [
    "Lindholm kitchen: start date and first payment",
    {
      summary: { opens: 3, uniqueOpens: 2, clicks: 2, lastEventAt: new Date(Date.now() - 3 * 3_600_000).toISOString() },
      detail: (sent: string) => {
        const t = (mins: number) => new Date(Date.parse(sent) + mins * 60_000).toISOString();
        return {
          firstOpenAt: t(0.3),
          links: [
            { index: 0, url: "https://studio.example.org/lindholm/plans", clicks: 2 },
            { index: 1, url: "https://studio.example.org/payment-schedule", clicks: 0 },
          ],
          events: [
            { at: t(0.3), kind: "open", client: "proxy", likelyAutomatic: true },
            { at: t(42), kind: "open", client: "mobile", likelyAutomatic: false },
            { at: t(44), kind: "click", link: 0, client: "mobile", likelyAutomatic: false },
            { at: t(60 * 20), kind: "open", client: "desktop", likelyAutomatic: false },
            { at: t(60 * 20 + 3), kind: "click", link: 0, client: "desktop", likelyAutomatic: false },
          ],
        };
      },
    },
  ],
]);

function cancelHeld(id: string, keepAsDraft: boolean): Response {
  const held = state.outbox.find((h) => h.item.id === id);
  if (!held) return fail(404, "not_found", "That message is no longer waiting to be sent.");
  state.outbox = state.outbox.filter((h) => h !== held);
  if (keepAsDraft) return json({ ok: true, savedToDrafts: true });
  return json({ ok: true, restored: { payload: held.payload, uploads: [], inlineImages: [] } });
}

/* --------------------------------- Install -------------------------------- */

let installed = false;

export function installPreview(): void {
  if (installed) return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/mailapi/")) return original(input, init);
    await sleep(80 + Math.random() * 120);
    return route(url, (init?.method ?? "GET").toUpperCase(), init);
  };
  // Attachment previews: draw a picture for each image attachment.
  setAssetResolver((asset) => {
    const url = new URL(asset, window.location.origin);
    if (url.pathname !== "/mailapi/attachment") return null;
    const m = find(url.searchParams.get("folder"), Number(url.searchParams.get("uid")));
    const a = m?.attachments.find((x) => x.part === url.searchParams.get("part"));
    if (!a || !a.contentType.startsWith("image/")) return null;
    return picture(Number(a.part) + (m?.uid ?? 0), a.filename);
  });
}

/**
 * Screenshot helper: `#do=key:c|wait:400|click:[aria-label="Snooze"]` runs
 * these steps once the app has loaded, so a headless browser can capture
 * states that need a key press or a click.
 */
let stepsRan = false;

export function runPreviewSteps(): void {
  if (stepsRan) return;
  stepsRan = true;
  const match = /#do=(.*)$/.exec(window.location.hash);
  if (!match) return;
  const steps = decodeURIComponent(match[1]!).split("|");
  void (async () => {
    await sleep(1800);
    for (const step of steps) {
      const [kind, ...rest] = step.split(":");
      const arg = rest.join(":");
      if (kind === "wait") await sleep(Number(arg));
      if (kind === "key" || kind === "meta") {
        const target = document.activeElement ?? document.body;
        target.dispatchEvent(new KeyboardEvent("keydown", { key: arg, bubbles: true, metaKey: kind === "meta", ctrlKey: false }));
      }
      if (kind === "click") (document.querySelector(arg) as HTMLElement | null)?.click();
      if (kind === "type") {
        const el = document.activeElement as HTMLInputElement | null;
        if (el && "value" in el) {
          const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
          setter?.call(el, arg);
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
      await sleep(250);
    }
  })();
}
