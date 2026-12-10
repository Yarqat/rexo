"use client";

import {
  AnimatePresence,
  motion,
  useInView,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "motion/react";
import {
  Archive,
  CalendarDays,
  Check,
  FileText,
  Globe,
  Inbox,
  LayoutDashboard,
  ListChecks,
  Mail,
  Paperclip,
  Search,
  Send,
  ShieldCheck,
  Star,
  Trash2,
  TriangleAlert,
  Users,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

const tabs = [
  { id: "mail", label: "Mail", icon: Mail, color: "var(--brand)", url: "mail.yourdomain.com/inbox" },
  { id: "calendar", label: "Calendar", icon: CalendarDays, color: "var(--violet)", url: "mail.yourdomain.com/calendar" },
  { id: "contacts", label: "Contacts", icon: Users, color: "var(--orange)", url: "mail.yourdomain.com/contacts" },
  { id: "admin", label: "Admin", icon: LayoutDashboard, color: "var(--sky)", url: "mail.yourdomain.com/admin" },
  { id: "dns", label: "DNS health", icon: Globe, color: "var(--mint)", url: "mail.yourdomain.com/admin/domains/example.org/dns" },
] as const;
type TabId = (typeof tabs)[number]["id"];

const row = {
  hidden: { opacity: 0, y: 10 },
  show: (i: number) => ({ opacity: 1, y: 0, transition: { delay: 0.05 * i, duration: 0.35 } }),
};

/* ---------------------------------- Mail --------------------------------- */

type Tone = "red" | "violet" | "mint" | "sun" | "sky" | "pink";
const toneText: Record<Tone, string> = {
  red: "bg-brand-tint text-brand-text",
  violet: "bg-violet-tint text-violet",
  mint: "bg-mint-tint text-mint",
  sun: "bg-sun-tint text-warn",
  sky: "bg-sky-tint text-sky",
  pink: "bg-pink-tint text-pink",
};
const toneFill: Record<Tone, string> = {
  red: "bg-brand",
  violet: "bg-violet",
  mint: "bg-mint",
  sun: "bg-sun",
  sky: "bg-sky",
  pink: "bg-pink",
};

function Pill({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[0.65rem] font-semibold ${toneText[tone]}`}>{children}</span>;
}
function Avatar({ name, tone, className = "size-7 text-[0.6rem]" }: { name: string; tone: Tone; className?: string }) {
  const initials = name
    .split(/[\s@]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
  return <span className={`grid shrink-0 place-items-center rounded-full font-bold text-white ${toneFill[tone]} ${className}`}>{initials}</span>;
}

const messages: {
  from: string;
  tone: Tone;
  tag: string;
  tagTone: Tone;
  subject: string;
  preview: string;
  time: string;
  unread?: boolean;
  clip?: boolean;
  cal?: boolean;
}[] = [
  { from: "Amara Okafor", tone: "red", tag: "Contracts", tagTone: "violet", subject: "Signed lease, countersigned copy attached", preview: "Both pages are in the PDF. Keys on the 3rd.", time: "09:42", unread: true, clip: true },
  { from: "Lukas Brandt", tone: "violet", tag: "Team", tagTone: "sky", subject: "Re: Thursday planning", preview: "Half ten works. I'll bring the numbers.", time: "09:10", unread: true },
  { from: "support@", tone: "mint", tag: "Shared", tagTone: "mint", subject: "Order 2291 arrived damaged", preview: "Assigned to you by Mei.", time: "08:55", unread: true },
  { from: "Sofia Rossi", tone: "pink", tag: "Invite", tagTone: "pink", subject: "Design review, Wed 14:00", preview: "Accept, maybe or decline from the message.", time: "Yesterday", cal: true },
  { from: "Dawit Bekele", tone: "sun", tag: "Billing", tagTone: "sun", subject: "Invoice for November", preview: "Total and bank details inside.", time: "Yesterday", clip: true },
  { from: "Hana Novak", tone: "sky", tag: "Team", tagTone: "sky", subject: "Photos from the offsite", preview: "Sharing the album link.", time: "Mon" },
];

function MailMock() {
  return (
    <div className="grid h-full grid-cols-[1fr] md:grid-cols-[168px_minmax(0,340px)_1fr]">
      <aside className="hidden border-r border-line bg-blush/60 p-3 md:block">
        <div className="mb-3 flex h-9 items-center justify-center gap-2 rounded-full bg-brand text-sm font-semibold text-white">
          <Send className="size-3.5" aria-hidden /> Compose
        </div>
        <ul className="grid gap-0.5 text-sm">
          {[
            { i: Inbox, t: "Inbox", n: 3, on: true },
            { i: Star, t: "Starred" },
            { i: FileText, t: "Drafts", n: 1 },
            { i: Send, t: "Sent" },
            { i: Archive, t: "Archive" },
            { i: Trash2, t: "Trash" },
          ].map((f) => (
            <li key={f.t} className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 ${f.on ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}>
              <f.i className="size-3.5" aria-hidden />
              {f.t}
              {f.n && <span className="ml-auto text-xs tabular-nums text-brand-text">{f.n}</span>}
            </li>
          ))}
        </ul>
        <p className="label mt-5 px-2.5 text-[0.65rem] text-muted">Shared</p>
        <ul className="mt-1.5 grid gap-0.5 text-sm text-muted">
          <li className="flex items-center gap-2 px-2.5 py-1.5"><Users className="size-3.5" aria-hidden />support@</li>
          <li className="flex items-center gap-2 px-2.5 py-1.5"><Users className="size-3.5" aria-hidden />billing@</li>
        </ul>
      </aside>

      <div className="border-r border-line">
        <div className="flex h-11 items-center gap-2 border-b border-line px-3 text-sm text-muted">
          <Search className="size-3.5" aria-hidden /> Search all mail
          <kbd className="ml-auto rounded border border-line px-1.5 font-mono text-[0.65rem]">/</kbd>
        </div>
        <ul>
          {messages.map((m, i) => (
            <motion.li
              key={m.subject}
              custom={i}
              variants={row}
              initial="hidden"
              animate="show"
              className={`relative border-b border-line px-3 py-2.5 ${i === 0 ? "bg-blush" : ""}`}
            >
              {i === 0 && <span className="absolute inset-y-0 left-0 w-[3px] bg-brand" />}
              <div className="flex gap-2.5">
                <Avatar name={m.from} tone={m.tone} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className={`truncate text-sm ${m.unread ? "font-bold" : "font-medium"}`}>{m.from}</span>
                    {m.unread && <span className="size-1.5 shrink-0 rounded-full bg-brand" />}
                    <span className="ml-auto shrink-0 text-[0.7rem] tabular-nums text-muted">{m.time}</span>
                  </div>
                  <p className="flex items-center gap-1.5 text-[0.82rem]">
                    <Pill tone={m.tagTone}>{m.tag}</Pill>
                    <span className="truncate">{m.subject}</span>
                  </p>
                  <p className="flex items-center gap-1.5 truncate text-xs text-muted">
                    {m.clip && <Paperclip className="size-3 shrink-0" aria-hidden />}
                    {m.cal && <CalendarDays className="size-3 shrink-0" aria-hidden />}
                    <span className="truncate">{m.preview}</span>
                  </p>
                </div>
              </div>
            </motion.li>
          ))}
        </ul>
      </div>

      <motion.article
        className="hidden flex-col p-6 md:flex"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.3 }}
      >
        <h4 className="heading text-xl">Signed lease, countersigned copy attached</h4>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <Avatar name="Amara Okafor" tone="red" className="size-8 text-xs" />
          <span className="font-semibold">Amara Okafor</span>
          <Pill tone="violet">Contracts</Pill>
          <span className="text-muted">to you</span>
          <span className="ml-auto inline-flex items-center gap-1 rounded-full border border-pass/40 px-2 py-0.5 text-xs font-medium text-pass">
            <ShieldCheck className="size-3" aria-hidden /> SPF, DKIM and DMARC pass
          </span>
        </div>
        <p className="mt-4 rounded-lg border border-line bg-blush/60 px-3 py-2 text-xs text-muted">
          Remote images are blocked, so the sender cannot tell that you opened this. <span className="font-semibold text-ink underline">Load images</span>
        </p>
        <div className="prose-body mt-5 grid gap-3 text-sm text-ink/90">
          <p>Hi,</p>
          <p>Both pages are in the attached PDF, signed on our side. The keys will be ready for you on the 3rd.</p>
          <p>Amara</p>
        </div>
        <div className="mt-auto flex items-center gap-3 rounded-xl border border-line p-3 text-sm">
          <span className="grid size-9 place-items-center rounded-lg bg-blush text-brand-text"><FileText className="size-4" aria-hidden /></span>
          <span className="font-medium">lease-signed.pdf</span>
          <span className="ml-auto text-xs text-muted">Scanned, no threats found</span>
        </div>
      </motion.article>
    </div>
  );
}

/* -------------------------------- Calendar ------------------------------- */

const days = ["Mon 7", "Tue 8", "Wed 9", "Thu 10", "Fri 11"];
const events: { d: number; top: number; h: number; t: string; s: string; tone: Tone; solid?: boolean; invite?: boolean }[] = [
  { d: 0, top: 8, h: 18, t: "Stand-up", s: "09:30", tone: "sky" },
  { d: 0, top: 52, h: 26, t: "Client call: Brandt", s: "13:00", tone: "violet", solid: true },
  { d: 1, top: 22, h: 34, t: "Writing block", s: "10:30", tone: "mint" },
  { d: 2, top: 8, h: 18, t: "Stand-up", s: "09:30", tone: "sky" },
  { d: 2, top: 62, h: 22, t: "Design review", s: "14:00", tone: "pink", invite: true },
  { d: 3, top: 14, h: 30, t: "Thursday planning", s: "10:30", tone: "red", solid: true },
  { d: 4, top: 8, h: 18, t: "Stand-up", s: "09:30", tone: "sky" },
  { d: 4, top: 44, h: 40, t: "Offsite prep", s: "12:30", tone: "sun" },
];

function CalendarMock() {
  return (
    <div className="grid h-full md:grid-cols-[1fr_250px]">
      <div className="flex min-h-0 flex-col">
        <div className="flex h-11 items-center gap-3 border-b border-line px-4 text-sm">
          <span className="heading text-base">December 2026</span>
          <span className="rounded-full bg-blush px-2.5 py-0.5 text-xs font-semibold">Week</span>
          <span className="ml-auto hidden text-xs text-muted sm:block">Syncs over CalDAV with your phone</span>
        </div>
        <div className="grid flex-1 grid-cols-5">
          {days.map((d, di) => (
            <div key={d} className="relative border-r border-line last:border-r-0">
              <p className={`label border-b border-line py-2 text-center text-[0.7rem] ${di === 4 ? "text-brand-text" : "text-muted"}`}>{d}</p>
              <div className="relative h-[calc(100%-2rem)] bg-[linear-gradient(var(--line)_1px,transparent_1px)] bg-[size:100%_12.5%]">
                {events
                  .filter((e) => e.d === di)
                  .map((e, i) => (
                    <motion.div
                      key={e.t + e.s}
                      className={`absolute inset-x-1 overflow-hidden rounded-md px-1.5 py-1 text-[0.68rem] leading-tight ${
                        e.solid
                          ? `${toneFill[e.tone]} text-white`
                          : e.invite
                            ? "border border-dashed border-pink bg-surface text-pink"
                            : toneText[e.tone]
                      }`}
                      style={{ top: `${e.top}%`, height: `${e.h}%`, transformOrigin: "top" }}
                      initial={{ opacity: 0, scaleY: 0.3 }}
                      animate={{ opacity: 1, scaleY: 1 }}
                      transition={{ delay: 0.1 + di * 0.07 + i * 0.08, type: "spring", stiffness: 260, damping: 22 }}
                    >
                      <p className="truncate font-semibold">{e.t}</p>
                      <p className="opacity-80">{e.s}</p>
                    </motion.div>
                  ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      <motion.aside
        className="hidden border-l border-line bg-blush/60 p-4 md:block"
        initial={{ opacity: 0, x: 20 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ delay: 0.45 }}
      >
        <p className="label text-[0.65rem] text-muted">Invitation from your inbox</p>
        <div className="mt-3 rounded-xl border border-line bg-surface p-3.5 shadow-sm">
          <p className="font-semibold">Design review</p>
          <p className="mt-0.5 text-sm text-muted">Wed 9 Dec, 14:00 to 14:45</p>
          <p className="mt-0.5 text-sm text-muted">From Sofia Rossi</p>
          <div className="mt-3 grid grid-cols-3 gap-1.5 text-center text-xs font-semibold">
            <span className="rounded-full bg-brand py-1.5 text-white">Accept</span>
            <span className="rounded-full border border-line py-1.5">Maybe</span>
            <span className="rounded-full border border-line py-1.5">Decline</span>
          </div>
        </div>
        <p className="label mt-6 text-[0.65rem] text-muted">Calendars</p>
        <ul className="mt-2 grid gap-2 text-sm">
          <li className="flex items-center gap-2"><span className="size-2.5 rounded-sm bg-brand" />Personal</li>
          <li className="flex items-center gap-2"><span className="size-2.5 rounded-sm border-2 border-brand" />Team</li>
          <li className="flex items-center gap-2 text-muted"><span className="size-2.5 rounded-sm bg-line-strong" />Holidays</li>
        </ul>
      </motion.aside>
    </div>
  );
}

/* -------------------------------- Contacts ------------------------------- */

const people: { n: string; e: string; g: string; tone: Tone }[] = [
  { n: "Amara Okafor", e: "amara@okafor.example", g: "Clients", tone: "red" },
  { n: "Dawit Bekele", e: "dawit@bekele.example", g: "Suppliers", tone: "sun" },
  { n: "Hana Novak", e: "hana@northside.example", g: "Team", tone: "sky" },
  { n: "Lukas Brandt", e: "lukas@brandt.example", g: "Clients", tone: "violet" },
  { n: "Mei Tanaka", e: "mei@northside.example", g: "Team", tone: "mint" },
  { n: "Sofia Rossi", e: "sofia@northside.example", g: "Team", tone: "pink" },
];

function ContactsMock() {
  return (
    <div className="grid h-full md:grid-cols-[1fr_300px]">
      <div>
        <div className="flex h-11 items-center gap-3 border-b border-line px-4 text-sm">
          <span className="heading text-base">All contacts</span>
          <span className="rounded-full bg-blush px-2.5 py-0.5 text-xs font-semibold tabular-nums">{people.length}</span>
          <span className="ml-auto hidden text-xs text-muted sm:block">Syncs over CardDAV with your phone</span>
        </div>
        <ul>
          {people.map((p, i) => (
            <motion.li
              key={p.e}
              custom={i}
              variants={row}
              initial="hidden"
              animate="show"
              className={`flex items-center gap-3 border-b border-line px-4 py-3 ${i === 3 ? "bg-blush" : ""}`}
            >
              <Avatar name={p.n} tone={p.tone} className="size-9 text-xs" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{p.n}</span>
                <span className="block truncate font-mono text-xs text-muted">{p.e}</span>
              </span>
              <span className="ml-auto">
                <Pill tone={p.tone}>{p.g}</Pill>
              </span>
            </motion.li>
          ))}
        </ul>
      </div>
      <motion.aside
        className="hidden border-l border-line bg-blush/60 p-5 md:block"
        initial={{ opacity: 0, x: 20 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ delay: 0.35 }}
      >
        <Avatar name="Lukas Brandt" tone="violet" className="size-16 text-xl" />
        <p className="heading mt-3 text-xl">Lukas Brandt</p>
        <p className="text-sm text-muted">Brandt Logistics</p>
        <dl className="mt-5 grid gap-3 text-sm">
          <div>
            <dt className="label text-[0.62rem] text-muted">Email</dt>
            <dd className="flex items-center gap-1.5 font-mono text-xs">
              lukas@brandt.example <Check className="size-3.5 text-mint" strokeWidth={3} aria-label="Address checked" />
            </dd>
          </div>
          <div>
            <dt className="label text-[0.62rem] text-muted">Last message</dt>
            <dd>Re: Thursday planning, today 09:10</dd>
          </div>
          <div>
            <dt className="label text-[0.62rem] text-muted">Next meeting</dt>
            <dd>Client call, Mon 13:00</dd>
          </div>
        </dl>
      </motion.aside>
    </div>
  );
}

/* ---------------------------------- Admin -------------------------------- */

const bars = [
  [62, 58, 3], [70, 66, 2], [48, 47, 0], [81, 74, 6], [66, 63, 1], [90, 86, 2], [74, 72, 1],
];
const services = ["Sending", "Receiving", "Spam filter", "Database", "Webmail", "Certificates", "Backups"];
const activity: { t: string; when: string; tone: Tone }[] = [
  { t: "Backup finished and verified", when: "Today, 02:00", tone: "mint" },
  { t: "Mailbox added: hana@northside.example", when: "Yesterday, 16:12", tone: "sky" },
  { t: "Certificate renewed for mail.example.org", when: "Mon, 03:30", tone: "violet" },
];

function AdminMock() {
  return (
    <div className="grid h-full md:grid-cols-[176px_1fr]">
      <aside className="hidden border-r border-line bg-blush/60 p-3 text-sm md:block">
        <p className="rounded-lg border border-line bg-surface px-2.5 py-2 text-xs">
          <span className="block text-muted">Organisation</span>
          <span className="font-semibold">Northside Studio</span>
        </p>
        {[
          { h: "Mail", items: ["Overview", "Domains", "Mailboxes", "Aliases and groups"] },
          { h: "Delivery", items: ["Queue", "Logs and trace", "Quarantine"] },
          { h: "Server", items: ["Health", "Backups", "Updates"] },
        ].map((g, gi) => (
          <div key={g.h} className="mt-4">
            <p className="label px-2.5 text-[0.65rem] text-muted">{g.h}</p>
            <ul className="mt-1 grid gap-0.5">
              {g.items.map((t, i) => (
                <li key={t} className={`rounded-lg px-2.5 py-1.5 ${gi === 0 && i === 0 ? "bg-surface font-semibold shadow-sm" : "text-muted"}`}>{t}</li>
              ))}
            </ul>
          </div>
        ))}
      </aside>
      <div className="grid content-start gap-4 p-4 sm:p-5">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { k: "Domains", v: "3", s: "all verified" },
            { k: "Mailboxes", v: "42", s: "of no fixed limit" },
            { k: "In queue", v: "0", s: "oldest: none" },
            { k: "Storage", v: "18.4 GB", s: "of 80 GB disk" },
          ].map((c, i) => (
            <motion.div key={c.k} custom={i} variants={row} initial="hidden" animate="show" className="rounded-xl border border-line p-3">
              <p className="label text-[0.65rem] text-muted">{c.k}</p>
              <p className="heading mt-1 text-2xl tabular-nums">{c.v}</p>
              <p className="text-xs text-muted">{c.s}</p>
            </motion.div>
          ))}
        </div>
        <div className="grid gap-4 lg:grid-cols-[1.5fr_1fr]">
          <div className="rounded-xl border border-line p-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <p className="mr-auto text-sm font-semibold">Outbound mail, last 7 days</p>
              <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-line-strong" />Accepted</span>
              <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-brand" />Delivered</span>
              <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-warn" />Deferred</span>
            </div>
            <div className="mt-4 flex h-32 items-end gap-3">
              {bars.map(([a, d, f], i) => (
                <div key={i} className="flex h-full flex-1 items-end gap-[3px]">
                  {[
                    { v: a, c: "bg-line-strong" },
                    { v: d, c: "bg-brand" },
                    { v: f * 4, c: "bg-warn" },
                  ].map((b, bi) => (
                    <motion.span
                      key={bi}
                      className={`flex-1 origin-bottom rounded-t-sm ${b.c}`}
                      style={{ height: `${Math.max(b.v, 2)}%` }}
                      initial={{ scaleY: 0 }}
                      animate={{ scaleY: 1 }}
                      transition={{ delay: 0.15 + i * 0.05 + bi * 0.03, duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
                    />
                  ))}
                </div>
              ))}
            </div>
            <p className="mt-2 text-[0.7rem] text-muted">Accepted by your server is not the same as delivered to the recipient. Both are shown.</p>
          </div>
          <div className="rounded-xl border border-line p-4">
            <p className="text-sm font-semibold">Service health</p>
            <ul className="mt-3 grid gap-2 text-sm">
              {services.map((s, i) => (
                <motion.li key={s} custom={i} variants={row} initial="hidden" animate="show" className="flex items-center gap-2">
                  <span className="grid size-4 place-items-center rounded-full bg-pass text-white"><Check className="size-3" strokeWidth={3} aria-hidden /></span>
                  {s}
                  <span className="ml-auto text-xs text-muted">Running</span>
                </motion.li>
              ))}
            </ul>
          </div>
        </div>
        <div className="rounded-xl border border-line p-4">
          <p className="text-sm font-semibold">Recent activity</p>
          <ul className="mt-3 grid gap-2.5 text-sm sm:grid-cols-3">
            {activity.map((a, i) => (
              <motion.li key={a.t} custom={i + 4} variants={row} initial="hidden" animate="show" className="flex items-start gap-2.5">
                <span className={`mt-1.5 size-2 shrink-0 rounded-full ${toneFill[a.tone]}`} />
                <span>
                  <span className="block">{a.t}</span>
                  <span className="block text-xs text-muted">{a.when}</span>
                </span>
              </motion.li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}

/* ----------------------------------- DNS --------------------------------- */

const records = [
  { type: "MX", name: "example.org", want: "10 mail.example.org", ok: true },
  { type: "SPF", name: "example.org", want: "v=spf1 mx -all", ok: true },
  { type: "DKIM", name: "rexo2026._domainkey", want: "v=DKIM1; k=rsa; p=MIIBIjANBg…", ok: true },
  { type: "DMARC", name: "_dmarc", want: "v=DMARC1; p=none; rua=mailto:…", ok: true },
  { type: "PTR", name: "203.0.113.25", want: "mail.example.org", ok: false },
];

const fixSteps = [
  "Open your VPS provider's control panel",
  "Find reverse DNS for 203.0.113.25",
  "Set it to mail.example.org and save",
];

function DnsMock() {
  return (
    <div className="grid h-full md:grid-cols-[1fr_300px]">
      {/* The checklist */}
      <div className="flex min-h-0 flex-col p-4 sm:p-6">
        <div className="flex items-center gap-4">
          <div className="relative size-14 shrink-0">
            <svg viewBox="0 0 40 40" className="size-full -rotate-90" aria-hidden>
              <circle cx="20" cy="20" r="16" fill="none" stroke="var(--line)" strokeWidth="5" />
              <motion.circle
                cx="20"
                cy="20"
                r="16"
                fill="none"
                stroke="var(--mint)"
                strokeWidth="5"
                strokeLinecap="round"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 0.8 }}
                transition={{ duration: 1.1, delay: 0.2, ease: "easeOut" }}
              />
            </svg>
            <span className="heading absolute inset-0 grid place-items-center text-sm tabular-nums">4/5</span>
          </div>
          <div>
            <h4 className="heading text-xl">example.org</h4>
            <p className="text-sm text-muted">Four records ready, one to fix</p>
          </div>
          <span className="ml-auto hidden rounded-full border border-line px-3 py-1.5 text-xs font-semibold sm:block">Check again</span>
        </div>

        <ul className="mt-5 grid flex-1 content-start gap-2">
          {records.map((r, i) => (
            <motion.li
              key={r.type}
              custom={i}
              variants={row}
              initial="hidden"
              animate="show"
              className={`flex items-center gap-3 rounded-xl border px-3.5 py-2.5 ${r.ok ? "border-line" : "border-warn/50 bg-sun-tint"}`}
            >
              <motion.span
                className={`grid size-7 shrink-0 place-items-center rounded-full text-white ${r.ok ? "bg-mint" : "bg-warn"}`}
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ delay: 0.4 + i * 0.15, type: "spring", stiffness: 420, damping: 16 }}
              >
                {r.ok ? <Check className="size-4" strokeWidth={3} aria-hidden /> : <TriangleAlert className="size-3.5" aria-hidden />}
              </motion.span>
              <span className="w-14 shrink-0 text-sm font-bold">{r.type}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">{r.want}</span>
              <span className={`shrink-0 text-xs font-semibold ${r.ok ? "text-mint" : "text-warn"}`}>{r.ok ? "Live" : "Not set"}</span>
              <span className="hidden shrink-0 rounded-md border border-line bg-surface px-2 py-1 text-[0.7rem] font-semibold sm:block">Copy</span>
            </motion.li>
          ))}
        </ul>
      </div>

      {/* What to do about the one that is missing */}
      <motion.aside
        className="hidden flex-col border-l border-line bg-blush/60 p-5 md:flex"
        initial={{ opacity: 0, x: 20 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ delay: 0.6 }}
      >
        <p className="label flex items-center gap-1.5 text-[0.65rem] text-warn">
          <ListChecks className="size-3.5" aria-hidden /> Fix this next
        </p>
        <p className="heading mt-2 text-lg">Reverse DNS is not set</p>
        <p className="prose-body mt-1.5 text-sm text-muted">
          Some mail providers turn away messages from a server without it. It takes a minute to add.
        </p>
        <ol className="mt-4 grid gap-2.5 text-sm">
          {fixSteps.map((s, i) => (
            <li key={s} className="flex gap-2.5">
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-ink text-[0.65rem] font-bold text-bg">{i + 1}</span>
              {s}
            </li>
          ))}
        </ol>
        <p className="mt-auto rounded-xl bg-surface p-3 text-xs text-muted">
          This one lives with your server provider, not in your domain&apos;s DNS settings.
        </p>
      </motion.aside>
    </div>
  );
}

/* ---------------------------------- Stage -------------------------------- */

const panels: Record<TabId, () => React.JSX.Element> = {
  mail: MailMock,
  calendar: CalendarMock,
  contacts: ContactsMock,
  admin: AdminMock,
  dns: DnsMock,
};

/** How long each tab stays up during the automatic tour. */
const TOUR_MS = 5200;

export function ProductStage({
  initial = "mail",
  only,
  tilt = true,
  autoplay = false,
}: {
  initial?: TabId;
  only?: TabId[];
  /** Tip the window back until it scrolls into place. */
  tilt?: boolean;
  /** Step through the tabs on a timer until the visitor picks one. */
  autoplay?: boolean;
}) {
  const shown = only ? tabs.filter((t) => only.includes(t.id)) : tabs;
  const [active, setActive] = useState<TabId>(initial);
  const [touring, setTouring] = useState(autoplay);
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { margin: "-20% 0px" });
  const reduced = useReducedMotion();
  const playing = touring && inView && !reduced;

  useEffect(() => {
    if (!playing) return;
    const t = setTimeout(() => {
      const i = shown.findIndex((s) => s.id === active);
      setActive(shown[(i + 1) % shown.length].id);
    }, TOUR_MS);
    return () => clearTimeout(t);
  }, [playing, active, shown]);

  const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "start 0.25"] });
  const p = useSpring(scrollYProgress, { stiffness: 120, damping: 24 });
  const rotateX = useTransform(p, [0, 1], [22, 0]);
  const scale = useTransform(p, [0, 1], [0.86, 1]);
  const y = useTransform(p, [0, 1], [60, 0]);
  const Panel = panels[active];
  const current = tabs.find((t) => t.id === active)!;

  return (
    <div ref={ref} className="[perspective:1800px]">
      <div role="tablist" aria-label="Product previews" className="mx-auto mb-6 flex w-fit max-w-full gap-1 overflow-x-auto rounded-full border border-line bg-surface p-1 shadow-lift">
        {shown.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            id={`tab-${t.id}`}
            aria-selected={active === t.id}
            aria-controls="stage-panel"
            onClick={() => {
              setTouring(false);
              setActive(t.id);
            }}
            className={`relative flex h-10 shrink-0 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors ${active === t.id ? "text-white" : "text-ink/75 hover:text-ink"}`}
          >
            {active === t.id && (
              <motion.span
                layoutId="stage-pill"
                className="absolute inset-0 overflow-hidden rounded-full"
                animate={{ backgroundColor: t.color }}
                transition={{ type: "spring", stiffness: 380, damping: 30 }}
              >
                {/* While touring, the pill fills to show when the next tab is due. */}
                {playing && (
                  <motion.span
                    key={t.id}
                    className="absolute inset-0 origin-left bg-black/15"
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ duration: TOUR_MS / 1000, ease: "linear" }}
                  />
                )}
              </motion.span>
            )}
            <t.icon className="relative size-4" aria-hidden />
            <span className="relative">{t.label}</span>
          </button>
        ))}
      </div>

      <motion.div
        style={tilt ? { rotateX, scale, y, transformOrigin: "50% 0%" } : undefined}
        className="overflow-hidden rounded-3xl border border-line bg-surface text-left shadow-lift"
      >
        <div className="flex h-10 items-center gap-2 border-b border-line bg-blush/70 px-4">
          <span className="size-2.5 rounded-full bg-orange" />
          <span className="size-2.5 rounded-full bg-sun" />
          <span className="size-2.5 rounded-full bg-mint" />
          <span className="mx-auto truncate rounded-full bg-surface px-4 py-0.5 font-mono text-[0.7rem] text-muted">{current.url}</span>
          <span className="label hidden text-[0.6rem] text-muted sm:block">Design preview · sample data</span>
        </div>
        <div id="stage-panel" role="tabpanel" aria-labelledby={`tab-${active}`} className="h-[440px] overflow-hidden sm:h-[500px]">
          <AnimatePresence mode="wait">
            <motion.div
              key={active}
              className="h-full"
              initial={{ opacity: 0, y: 14, filter: "blur(6px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, y: -10, filter: "blur(6px)" }}
              transition={{ duration: 0.28 }}
            >
              <Panel />
            </motion.div>
          </AnimatePresence>
        </div>
      </motion.div>
    </div>
  );
}
