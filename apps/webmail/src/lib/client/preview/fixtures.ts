/**
 * Development preview only: a made-up mailbox for designing the webmail
 * without a mail server. Loaded through a dynamic import that production
 * builds leave out. Every name and address here is invented.
 */
import type { AccessibleMailbox, Identity } from "@/lib/shared/sharing";
import type { Address, AttachmentInfo, Folder, LabelColor, MessageDetail, MessageSummary } from "@/lib/shared/types";

export const PREVIEW_MARK = "rexo-preview-fixture-7f3a";

export const ME: Address = { name: "Maya Lindqvist", address: "maya@example.org" };

export interface FxMessage extends MessageSummary {
  html: string | null;
  text: string;
  attachments: AttachmentInfo[];
  keywords: string[];
  unsubscribe?: { method: "one-click" | "mailto" | "link" };
  receiptRequested?: boolean;
  invitation?: boolean;
  detailExtra?: Partial<MessageDetail>;
}

export interface FxLabel {
  id: string;
  name: string;
  color: LabelColor;
}

export const LABELS: FxLabel[] = [
  { id: "hbr0proj", name: "Harbour project", color: "blue" },
  { id: "fin00acc", name: "Finance", color: "mint" },
  { id: "wait0001", name: "Waiting on", color: "sun" },
  { id: "travel01", name: "Travel", color: "sky" },
  { id: "family01", name: "Family", color: "pink" },
  { id: "rcpt0001", name: "Receipts", color: "slate" },
];

function folder(path: string, name: string, role: Folder["role"], extra: Partial<Folder> = {}): Folder {
  return { path, name, delimiter: "/", parentPath: "", role, selectable: true, total: 0, unread: 0, owner: null, ownerRoot: null, ...extra };
}

export const FOLDERS: Folder[] = [
  folder("INBOX", "Inbox", "inbox"),
  folder("Drafts", "Drafts", "drafts"),
  folder("Sent", "Sent", "sent"),
  folder("Archive", "Archive", "archive"),
  folder("Junk", "Junk", "junk"),
  folder("Trash", "Trash", "trash"),
  folder("Snoozed", "Snoozed", null),
  folder("Clients", "Clients", null),
  folder("Clients/Harbour Hall", "Harbour Hall", null, { parentPath: "Clients" }),
  folder("Receipts", "Receipts", null),
  folder("Shared", "Shared", null, { selectable: false, ownerRoot: "Shared" }),
  folder("Shared/studio@example.org", "studio@example.org", null, { selectable: false, owner: "studio@example.org", ownerRoot: "Shared/studio@example.org", parentPath: "Shared" }),
  folder("Shared/studio@example.org/INBOX", "Inbox", "inbox", { owner: "studio@example.org", ownerRoot: "Shared/studio@example.org", parentPath: "Shared/studio@example.org" }),
  folder("Shared/studio@example.org/Sent", "Sent", "sent", { owner: "studio@example.org", ownerRoot: "Shared/studio@example.org", parentPath: "Shared/studio@example.org" }),
  folder("Shared/studio@example.org/Trash", "Trash", "trash", { owner: "studio@example.org", ownerRoot: "Shared/studio@example.org", parentPath: "Shared/studio@example.org" }),
  folder("Shared/press@example.org", "press@example.org", null, { selectable: false, owner: "press@example.org", ownerRoot: "Shared/press@example.org", parentPath: "Shared" }),
  folder("Shared/press@example.org/INBOX", "Inbox", "inbox", { owner: "press@example.org", ownerRoot: "Shared/press@example.org", parentPath: "Shared/press@example.org" }),
];

export const MAILBOXES: AccessibleMailbox[] = [
  { address: "studio@example.org", displayName: "Studio enquiries", shared: true, rights: { read: true, write: true, sendAs: true, sendOnBehalf: false } },
  { address: "press@example.org", displayName: "Press desk", shared: true, rights: { read: true, write: false, sendAs: false, sendOnBehalf: false } },
];

export const IDENTITIES: Identity[] = [
  { address: "maya@example.org", displayName: "Maya Lindqvist", kind: "own" },
  { address: "hello@example.org", displayName: "Maya at Lindqvist Studio", kind: "alias" },
  { address: "studio@example.org", displayName: "Studio enquiries", kind: "send_as" },
];

export const CONTACTS: Address[] = [
  { name: "Priya Raman", address: "priya.raman@example.com" },
  { name: "Tomás Ferreira", address: "tomas@example.org" },
  { name: "Aiko Tanaka", address: "aiko.tanaka@example.com" },
  { name: "Ben Okafor", address: "ben.okafor@example.org" },
  { name: "Clara Jensen", address: "clara@example.net" },
  { name: "Elena Petrova", address: "elena.petrova@example.com" },
  { name: "Jonas Weber", address: "jonas.weber@example.com" },
  { name: "Marcus Hill", address: "marcus.hill@example.org" },
  { name: "Lena Ortiz", address: "lena.ortiz@example.org" },
  { name: "Sam Achebe", address: "sam@fieldnotes.example.com" },
  { name: "Noor Haddad", address: "noor.haddad@example.net" },
  { name: "Felix Moreau", address: "felix.moreau@example.com" },
];

const who = (name: string): Address => CONTACTS.find((c) => c.name === name) ?? { name, address: `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com` };

/* --------------------------------- Dates --------------------------------- */

function minutesAgo(n: number): string {
  return new Date(Date.now() - n * 60_000).toISOString();
}
function daysAgo(days: number, hour: number, minute = 0): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}
function daysAhead(days: number, hour: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
}

/* -------------------------------- Pictures -------------------------------- */

/** A soft, flat "photo" so image attachments have something to show. */
export function picture(n: number, label: string): string {
  const seed = Math.abs(n) % 4;
  const palettes = [
    ["#cfe3ff", "#8fb6ff", "#1f5bff", "#ffd84d"],
    ["#d3f3e4", "#7fd8b5", "#00a377", "#fff3c4"],
    ["#ffe3cf", "#ffb48f", "#ff6a3d", "#cfe3ff"],
    ["#e7f3ff", "#9fd2ff", "#1487e6", "#ffe3cf"],
  ];
  const [sky, hill, deep, sun] = palettes[seed % palettes.length]!;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="320" height="200" preserveAspectRatio="xMidYMid slice"><rect width="320" height="200" fill="${sky}"/><circle cx="${230 - seed * 20}" cy="62" r="26" fill="${sun}"/><path d="M0 150 C 60 ${100 + seed * 6} 120 ${110 - seed * 4} 190 140 S 290 120 320 132 V200 H0z" fill="${hill}"/><path d="M0 175 C 80 150 160 165 230 178 S 300 168 320 172 V200 H0z" fill="${deep}" opacity=".85"/><text x="14" y="190" font-family="sans-serif" font-size="11" fill="#ffffff" opacity=".9">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/* -------------------------------- Messages -------------------------------- */

let uid = 100;

interface Spec {
  folder?: string;
  from: Address;
  to?: Address[];
  cc?: Address[];
  subject: string;
  date: string;
  text: string;
  html?: string;
  seen?: boolean;
  flagged?: boolean;
  answered?: boolean;
  thread?: string;
  labels?: string[];
  attachments?: Array<Omit<AttachmentInfo, "part">>;
  newsletter?: FxMessage["unsubscribe"];
  keywords?: string[];
  snoozedUntil?: string;
  receipt?: boolean;
  invitation?: boolean;
  draft?: boolean;
  pinned?: boolean;
  detail?: Partial<MessageDetail>;
}

function msg(s: Spec): FxMessage {
  uid += 1;
  const attachments = (s.attachments ?? []).map((a, i) => ({ ...a, part: String(i + 2) }));
  const realAttachments = attachments.filter((a) => a.contentType !== "text/calendar");
  return {
    folder: s.folder ?? "INBOX",
    uid,
    messageId: `<${uid}.${PREVIEW_MARK}@example.org>`,
    threadId: s.thread ?? `t${uid}`,
    subject: s.subject,
    from: [s.from],
    to: s.to ?? [ME],
    cc: s.cc ?? [],
    date: s.date,
    size: 4000 + s.text.length * 3 + attachments.reduce((n, a) => n + a.size, 0),
    flags: { seen: s.seen ?? true, flagged: s.flagged ?? false, answered: s.answered ?? false, forwarded: false, draft: s.draft ?? false },
    preview: s.text.replace(/\s+/g, " ").trim().slice(0, 160),
    hasAttachments: realAttachments.length > 0 || attachments.length > 0,
    labels: s.labels ?? [],
    isNewsletter: !!s.newsletter,
    ...(s.pinned ? { pinned: true } : {}),
    ...(s.snoozedUntil ? { snoozedUntil: s.snoozedUntil } : {}),
    html: s.html ?? null,
    text: s.text,
    attachments,
    keywords: s.keywords ?? [],
    unsubscribe: s.newsletter,
    receiptRequested: s.receipt,
    invitation: s.invitation,
    detailExtra: s.detail,
  };
}

const newsletterHtml = `
<div style="max-width:560px;margin:0 auto;font-family:system-ui,sans-serif;color:#1d2433">
  <div style="background:#eef5ff;border-radius:16px;padding:28px 28px 22px">
    <p style="margin:0;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#4a5568">Issue 112</p>
    <h1 style="margin:8px 0 10px;font-size:26px;line-height:1.15">Small studios, long winters</h1>
    <p style="margin:0;font-size:15px;line-height:1.6">This week: how three small practices plan their quiet season, a reading list on daylight in housing, and a tool for measuring sun hours from a floor plan.</p>
  </div>
  <img src="${picture(1, "Reading room, north light")}" alt="Reading room" style="width:100%;border-radius:14px;margin:18px 0 6px">
  <h2 style="font-size:18px;margin:18px 0 6px">1. Plan the quiet months first</h2>
  <p style="font-size:15px;line-height:1.6;margin:0 0 12px">Most studios we spoke to block out January before anything else. Fewer site visits, more drawing, and one internal project that nobody bills for.</p>
  <h2 style="font-size:18px;margin:18px 0 6px">2. Daylight, measured</h2>
  <p style="font-size:15px;line-height:1.6;margin:0 0 12px">A free calculator turns a floor plan and a postcode into sun hours per room. It is rough, and it is the fastest way we have found to start a conversation with a client about windows.</p>
  <p style="font-size:13px;color:#6b7280;margin-top:28px">You are receiving this because you subscribed at fold.example.com.</p>
</div>`;

const invoiceHtml = `
<div style="font-family:system-ui,sans-serif;max-width:520px;color:#1d2433">
  <p style="font-size:15px">Hi Maya,</p>
  <p style="font-size:15px;line-height:1.6">Your invoice <strong>INV-2041</strong> for December is ready. The amount will be taken from the card ending 4417 on the 15th.</p>
  <table style="width:100%;border-collapse:collapse;font-size:14px;margin:16px 0">
    <tr><td style="padding:8px 0;border-bottom:1px solid #e5e7eb">Studio plan, 5 seats</td><td style="text-align:right;border-bottom:1px solid #e5e7eb">€60.00</td></tr>
    <tr><td style="padding:8px 0;border-bottom:1px solid #e5e7eb">Extra storage, 200 GB</td><td style="text-align:right;border-bottom:1px solid #e5e7eb">€8.00</td></tr>
    <tr><td style="padding:8px 0;font-weight:600">Total</td><td style="text-align:right;font-weight:600">€68.00</td></tr>
  </table>
  <p style="font-size:13px;color:#6b7280">Questions about this invoice? Reply to this email.</p>
</div>`;

const photosHtml = `
<div style="font-family:system-ui,sans-serif;color:#1d2433;font-size:15px;line-height:1.6">
  <p>Hi all,</p>
  <p>Here are a few from Thursday. The full set is on the studio drive. My favourite is the one of the model on the window ledge.</p>
  <p><img src="${picture(2, "Model on the ledge")}" alt="Model on the window ledge" style="width:48%;border-radius:10px;margin-right:2%"><img src="${picture(3, "Team walk")}" alt="Team walk by the river" style="width:48%;border-radius:10px"></p>
  <p>Aiko</p>
</div>`;

export function buildMessages(): FxMessage[] {
  uid = 100;
  const list: FxMessage[] = [];
  const add = (s: Spec) => {
    const m = msg(s);
    list.push(m);
    return m;
  };

  /* ---- Inbox: today ---- */
  add({
    from: who("Priya Raman"),
    subject: "Harbour Hall: revised floor plans",
    date: daysAgo(1, 16, 40),
    text: "Maya, attached are the plans from this morning's call. Level 2 now has the reading room on the north side, as we discussed.",
    thread: "harbour",
    labels: ["hbr0proj"],
  });
  add({
    folder: "Sent",
    from: ME,
    to: [who("Priya Raman")],
    subject: "Re: Harbour Hall: revised floor plans",
    date: minutesAgo(190),
    text: "Thanks Priya. The north reading room works much better. Could we look at moving the lift core one bay east so the stair gets the corner window?",
    thread: "harbour",
    answered: true,
  });
  add({
    from: who("Priya Raman"),
    cc: [who("Jonas Weber")],
    subject: "Re: Harbour Hall: revised floor plans",
    date: minutesAgo(24),
    seen: false,
    text: "Moving the core one bay east works. I've updated level 2 and the section. Jonas has checked the structure and the column grid stays as it is.\n\nThe new sheets are attached, plus two renders of the stair. Can you confirm by Thursday so we can send the planning set on Friday?\n\nPriya",
    thread: "harbour",
    labels: ["hbr0proj", "wait0001"],
    pinned: true,
    detail: { auth: { dkim: "pass", spf: "pass", dmarc: "pass", domain: "example.com" } },
    attachments: [
      { filename: "HH-L2-plan-rev-C.pdf", contentType: "application/pdf", size: 2_480_000 },
      { filename: "stair-render-01.jpg", contentType: "image/jpeg", size: 1_160_000 },
      { filename: "stair-render-02.jpg", contentType: "image/jpeg", size: 980_000 },
    ],
  });
  add({
    from: { name: "The Weekly Fold", address: "news@fold.example.com" },
    subject: "Small studios, long winters",
    date: minutesAgo(70),
    seen: false,
    text: "This week: how three small practices plan their quiet season, a reading list on daylight in housing, and a tool for measuring sun hours from a floor plan.",
    html: newsletterHtml,
    newsletter: { method: "one-click" },
    detail: { remoteImages: { count: 7, trackers: 3, loaded: false }, hasRemoteImages: true, auth: { dkim: "pass", spf: "pass", dmarc: "pass", domain: "fold.example.com" } },
  });
  add({
    from: who("Tomás Ferreira"),
    subject: "Lunch on Thursday?",
    date: minutesAgo(115),
    seen: false,
    text: "Are you free for lunch on Thursday? The new place by the market does a good soup. 12:30 suits me, but I can move it.",
    labels: ["family01"],
  });
  add({
    from: who("Jonas Weber"),
    subject: "Invitation: Design review, Friday 14:00",
    date: minutesAgo(160),
    seen: false,
    text: "Jonas Weber has invited you to Design review. Friday 14:00 to 15:00, Studio meeting room. Agenda: Harbour Hall planning set, stair options, finishes.",
    attachments: [{ filename: "invite.ics", contentType: "text/calendar", size: 2_100 }],
    invitation: true,
    labels: ["hbr0proj"],
  });
  add({
    from: { name: "Domain Registry", address: "billing@registry.example.net" },
    subject: "Renew lindqvist-studio.example before 20 December",
    date: minutesAgo(35),
    seen: false,
    text: "Your domain renews on 20 December. Renew now to keep your website and email running without a break.",
    keywords: ["$RexoSnoozed"],
    labels: ["fin00acc"],
  });

  /* ---- Yesterday ---- */
  add({
    from: who("Aiko Tanaka"),
    to: [ME, who("Tomás Ferreira"), who("Lena Ortiz")],
    subject: "Photos from the offsite",
    date: daysAgo(1, 18, 12),
    flagged: true,
    text: "Here are a few from Thursday. The full set is on the studio drive. My favourite is the one of the model on the window ledge.",
    html: photosHtml,
    attachments: [
      { filename: "offsite-ledge.jpg", contentType: "image/jpeg", size: 2_900_000 },
      { filename: "offsite-walk.jpg", contentType: "image/jpeg", size: 3_100_000 },
    ],
  });
  add({
    from: who("Ben Okafor"),
    subject: "Budget for the first quarter",
    date: daysAgo(3, 10, 30),
    text: "First draft of the Q1 budget. The big change is the second workstation and moving the model shop budget to March.",
    thread: "budget",
    labels: ["fin00acc"],
  });
  add({
    from: who("Ben Okafor"),
    subject: "Re: Budget for the first quarter",
    date: daysAgo(1, 11, 4),
    text: "Updated with your notes. Software now sits under one line, and I left a buffer of 8% for site travel. Shout if anything looks off before I send it to the accountant on Monday.",
    thread: "budget",
    labels: ["fin00acc"],
    attachments: [{ filename: "Q1-budget-v2.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 84_000 }],
  });
  add({
    from: { name: "Mail administrator", address: "it-desk@examp1e.org" },
    subject: "Your mailbox is almost full: confirm your account",
    date: daysAgo(1, 7, 12),
    seen: false,
    text: "Your mailbox has reached 98% of its limit. Confirm your account within 24 hours to keep receiving mail.",
    detail: { senderWarning: "lookalike-domain", auth: { dkim: "none", spf: "softfail", dmarc: "fail" } },
  });
  add({
    from: who("Clara Jensen"),
    subject: "Signed contract for the Lindholm kitchen",
    date: daysAgo(1, 9, 41),
    text: "Hello Maya, the signed contract is attached. We are happy to start in January as planned. Could you confirm you received it?",
    receipt: true,
    attachments: [{ filename: "Lindholm-contract-signed.pdf", contentType: "application/pdf", size: 412_000 }],
  });

  /* ---- This week ---- */
  add({
    from: { name: "Cloudhost billing", address: "billing@cloudhost.example.com" },
    subject: "Your invoice INV-2041 is ready",
    date: daysAgo(2, 7, 55),
    text: "Your invoice INV-2041 for December is ready. The amount will be taken from the card ending 4417 on the 15th.",
    html: invoiceHtml,
    labels: ["rcpt0001"],
  });
  add({
    from: who("Elena Petrova"),
    subject: "Workshop notes and next steps",
    date: daysAgo(2, 15, 20),
    text: "Thanks for hosting on Tuesday. Notes below, with owners against each action. The main open question is whether we keep the courtyard as a public route.",
  });
  add({
    from: { name: "Sam Achebe", address: "sam@fieldnotes.example.com" },
    subject: "Field notes: the case for fewer, better windows",
    date: daysAgo(3, 6, 30),
    text: "A short one this week. I spent a month counting windows in post-war housing and found that fewer, larger openings beat many small ones on light and on cost.",
    newsletter: { method: "mailto" },
  });
  add({
    from: who("Marcus Hill"),
    subject: "Could you look over my portfolio draft?",
    date: daysAgo(4, 13, 2),
    flagged: true,
    text: "No rush at all. I've cut it down to eight projects and I'm not sure the order works. Twenty minutes of your eyes would help a lot.",
    attachments: [{ filename: "Marcus-Hill-portfolio-2026.pdf", contentType: "application/pdf", size: 6_400_000 }],
  });
  add({
    from: who("Lena Ortiz"),
    subject: "Standup moves to 9:30 from Monday",
    date: daysAgo(4, 8, 15),
    text: "Small change: from Monday the studio standup starts at 9:30 so the school run is easier for everyone. Same room, same 15 minutes.",
  });

  /* ---- Older ---- */
  add({
    from: { name: "Rail Booking", address: "tickets@rail.example.com" },
    subject: "Your tickets: Copenhagen to Hamburg, 18 January",
    date: daysAgo(9, 19, 0),
    text: "Booking reference K7Q2PM. Departs 08:12, arrives 12:58. Seat 41, carriage 6. Show the QR code on your phone or print the PDF.",
    labels: ["travel01"],
    attachments: [{ filename: "tickets-K7Q2PM.pdf", contentType: "application/pdf", size: 220_000 }],
  });
  add({
    from: who("Noor Haddad"),
    subject: "Timber samples arrived",
    date: daysAgo(12, 14, 45),
    text: "The oak and ash samples came today. The ash is paler than the photo suggested. I've left both on your desk with the finish cards.",
  });
  add({
    from: who("Felix Moreau"),
    subject: "Speaking at the spring talks?",
    date: daysAgo(16, 10, 0),
    text: "We'd love to have you speak at the spring talks in April, 20 minutes on small-scale housing. Let me know if you're interested and I'll send details.",
    labels: ["wait0001"],
  });
  add({
    from: { name: "Mum", address: "anna.lindqvist@example.net" },
    subject: "Christmas plans",
    date: daysAgo(21, 20, 10),
    text: "Are you coming on the 23rd or the 24th? Erik is bringing the dog, so let me know if that's a problem for the car.",
    labels: ["family01"],
  });
  add({
    from: { name: "Print shop", address: "orders@printshop.example.com" },
    subject: "Order 5521 has been sent",
    date: daysAgo(34, 11, 0),
    text: "Your order of 40 A1 prints has left our workshop and should arrive within two working days.",
    labels: ["rcpt0001"],
  });

  /* ---- Snoozed ---- */
  add({
    folder: "Snoozed",
    from: who("Felix Moreau"),
    subject: "Draft programme for the spring talks",
    date: daysAgo(2, 12, 0),
    text: "Here's the draft programme. Your slot would be the second on the Saturday morning.",
    snoozedUntil: daysAhead(1, 8),
  });
  add({
    folder: "Snoozed",
    from: { name: "Tax office", address: "noreply@tax.example.org" },
    subject: "Reminder: quarterly VAT return due",
    date: daysAgo(5, 9, 0),
    text: "Your VAT return for the quarter is due by the end of the month.",
    snoozedUntil: daysAhead(6, 9),
    labels: ["fin00acc"],
  });
  add({
    folder: "Snoozed",
    from: who("Noor Haddad"),
    subject: "Samples to send back",
    date: daysAgo(8, 16, 0),
    text: "The supplier would like the samples back after the client meeting.",
    snoozedUntil: daysAhead(3, 8),
  });

  /* ---- Sent ---- */
  add({
    folder: "Sent",
    from: ME,
    to: [who("Clara Jensen"), who("Ben Okafor")],
    subject: "Lindholm kitchen: start date and first payment",
    date: daysAgo(2, 9, 20),
    text: "Hi Clara, we can start on 8 January. The first payment is due when the cabinets are ordered.",
  });
  add({
    folder: "Sent",
    from: ME,
    to: [who("Felix Moreau")],
    subject: "Re: Speaking at the spring talks?",
    date: daysAgo(15, 9, 0),
    text: "Thanks Felix, I'd be glad to. Send over the details when you have them.",
  });

  /* ---- Drafts ---- */
  add({
    folder: "Drafts",
    from: ME,
    to: [who("Elena Petrova")],
    subject: "Courtyard route: a proposal",
    date: daysAgo(1, 21, 0),
    text: "Elena, here's a first go at the courtyard question. I think we keep it public in the day and",
    draft: true,
  });

  /* ---- Archive, Junk, Trash ---- */
  add({ folder: "Archive", from: who("Jonas Weber"), subject: "Structure notes for level 2", date: daysAgo(20, 15, 0), text: "Column grid confirmed at 6 m." });
  add({ folder: "Junk", from: { name: "Prize team", address: "win@prizes.example.net" }, subject: "You have been selected", date: daysAgo(1, 3, 0), text: "Claim your reward today." });
  add({ folder: "Trash", from: { name: "Webinar", address: "events@webinar.example.com" }, subject: "Last chance to register", date: daysAgo(3, 12, 0), text: "Seats are filling up." });

  /* ---- Shared: studio enquiries ---- */
  add({
    folder: "Shared/studio@example.org/INBOX",
    from: { name: "Ines Carvalho", address: "ines.carvalho@example.com" },
    to: [{ name: "Studio enquiries", address: "studio@example.org" }],
    subject: "Loft conversion enquiry",
    detail: { senderWarning: "first-time-sender" },
    date: minutesAgo(50),
    seen: false,
    text: "Hello, we have a 1930s house and would like to convert the loft into a bedroom with a small bathroom. Do you take on projects this size?",
  });
  add({
    folder: "Shared/studio@example.org/INBOX",
    from: { name: "Gareth Price", address: "gareth@example.net" },
    to: [{ name: "Studio enquiries", address: "studio@example.org" }],
    subject: "Fee proposal request: community hall",
    date: daysAgo(1, 10, 0),
    text: "Our parish council is looking for an architect for a small community hall extension. Could you send a fee proposal?",
  });

  /* ---- Shared: press desk (read only) ---- */
  add({
    folder: "Shared/press@example.org/INBOX",
    from: { name: "Design Quarterly", address: "editor@quarterly.example.com" },
    to: [{ name: "Press desk", address: "press@example.org" }],
    subject: "Interview request about the Harbour Hall project",
    date: daysAgo(2, 11, 0),
    seen: false,
    text: "We're writing a piece on new public libraries and would love to include Harbour Hall.",
  });

  return list;
}
