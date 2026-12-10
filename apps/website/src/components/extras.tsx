"use client";

import { motion, useInView, useReducedMotion } from "motion/react";
import { BadgeCheck, Blocks, Check, CheckCheck, Mail, Megaphone, Sparkles, TrendingUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const view = { once: true, margin: "-80px" } as const;

function Card({
  tint,
  accent,
  icon: Icon,
  kicker,
  title,
  body,
  note,
  children,
}: {
  tint: string;
  accent: string;
  icon: React.ComponentType<{ className?: string }>;
  kicker: string;
  title: string;
  body: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <motion.article
      className={`flex flex-col overflow-hidden rounded-[2rem] p-6 sm:p-8 ${tint}`}
      initial={{ opacity: 0, y: 40 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={view}
      transition={{ duration: 0.7, ease: [0.22, 1, 0.36, 1] }}
      whileHover={{ y: -6 }}
    >
      <p className={`label flex items-center gap-2 text-xs ${accent}`}>
        <Icon className="size-4" aria-hidden /> {kicker}
      </p>
      <h3 className="display mt-3 text-[clamp(1.6rem,2.6vw,2.2rem)]">{title}</h3>
      <p className="prose-body mt-3 text-muted">{body}</p>
      <div className="my-7 flex-1">{children}</div>
      <p className="text-sm text-muted">{note}</p>
    </motion.article>
  );
}

const draft =
  "Hi Amara, thank you. The signed copy has arrived and everything is in order. We will have the keys ready for you on the 3rd.";

function AiDraft() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-100px" });
  const reduced = useReducedMotion();
  const [typed, setTyped] = useState(0);
  useEffect(() => {
    if (!inView || reduced) return;
    const t = setInterval(() => setTyped((v) => (v >= draft.length ? (clearInterval(t), v) : v + 2)), 24);
    return () => clearInterval(t);
  }, [inView, reduced]);
  const n = reduced ? draft.length : typed;
  return (
    <div ref={ref} className="rounded-2xl border border-line bg-surface p-4 shadow-lift">
      <p className="flex flex-wrap items-center gap-2 text-xs">
        <span className="rounded-full bg-pink-tint px-2 py-0.5 font-semibold text-pink">northside.example</span>
        <span className="text-muted">tone: warm, brief · 14 saved answers</span>
      </p>
      <p className="mt-3 min-h-[5.5rem] text-sm leading-relaxed" aria-label={draft}>
        {draft.slice(0, n)}
        {n < draft.length && <span className="ml-0.5 inline-block h-4 w-[2px] translate-y-0.5 animate-blink bg-pink" aria-hidden />}
      </p>
      <div className="mt-3 flex gap-2 text-xs font-semibold">
        <span className="rounded-full bg-ink px-3 py-1.5 text-bg">Use draft</span>
        <span className="rounded-full border border-line-strong px-3 py-1.5">Shorter</span>
        <span className="rounded-full border border-line-strong px-3 py-1.5">Discard</span>
      </div>
    </div>
  );
}

const proofs = ["Written correctly", "Domain accepts mail", "Mailbox exists", "Not a throwaway address"];
const listResult = [
  { k: "Good", n: "1,166", w: 94, c: "bg-mint" },
  { k: "Risky", n: "50", w: 4, c: "bg-sun" },
  { k: "Bad", n: "24", w: 2, c: "bg-pink" },
];

/** One address being checked as it is typed, then a whole list summarised. */
function Verify() {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-lift">
      <div className="flex items-center gap-2 rounded-xl border border-line-strong py-1.5 pl-3 pr-1.5">
        <Mail className="size-4 shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-sm">lukas.brandt@example.com</span>
        <span className="rounded-lg bg-mint px-3 py-1.5 text-xs font-semibold text-white">Check</span>
      </div>

      <motion.div
        className="mt-3 flex items-center gap-3 rounded-xl bg-mint-tint p-3"
        initial={{ opacity: 0, y: 10 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={view}
        transition={{ delay: 0.3 }}
      >
        <motion.span
          className="grid size-10 shrink-0 place-items-center rounded-full bg-mint text-white"
          initial={{ scale: 0, rotate: -40 }}
          whileInView={{ scale: 1, rotate: 0 }}
          viewport={view}
          transition={{ delay: 0.45, type: "spring", stiffness: 320, damping: 14 }}
        >
          <BadgeCheck className="size-5" aria-hidden />
        </motion.span>
        <span>
          <span className="heading block">Safe to send</span>
          <span className="block text-xs text-muted">Checked just now</span>
        </span>
      </motion.div>

      <ul className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
        {proofs.map((p, i) => (
          <motion.li
            key={p}
            className="flex items-center gap-1.5"
            initial={{ opacity: 0 }}
            whileInView={{ opacity: 1 }}
            viewport={view}
            transition={{ delay: 0.6 + i * 0.12 }}
          >
            <Check className="size-3.5 shrink-0 text-mint" strokeWidth={3.5} aria-hidden />
            {p}
          </motion.li>
        ))}
      </ul>

      <div className="mt-4 border-t border-line pt-3">
        <p className="flex justify-between text-xs">
          <span className="font-semibold">Whole list: December newsletter</span>
          <span className="text-muted">1,240 addresses</span>
        </p>
        <div className="mt-2 flex h-2.5 gap-0.5 overflow-hidden rounded-full">
          {listResult.map((r, i) => (
            <motion.span
              key={r.k}
              className={`h-full origin-left ${r.c}`}
              style={{ width: `${r.w}%` }}
              initial={{ scaleX: 0 }}
              whileInView={{ scaleX: 1 }}
              viewport={view}
              transition={{ duration: 0.8, delay: 0.9 + i * 0.15, ease: [0.22, 1, 0.36, 1] }}
            />
          ))}
        </div>
        <ul className="mt-2 flex gap-4 text-xs text-muted">
          {listResult.map((r) => (
            <li key={r.k} className="flex items-center gap-1.5">
              <span className={`size-2 rounded-full ${r.c}`} />
              {r.k} <span className="font-semibold tabular-nums text-ink">{r.n}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Campaign() {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-lift">
      <div className="flex items-center justify-between gap-3">
        <p className="font-semibold">December newsletter</p>
        <span className="rounded-full bg-sun-tint px-2 py-0.5 text-xs font-semibold text-warn">Sending</span>
      </div>
      <p className="mt-0.5 text-xs text-muted">1,240 subscribers who opted in · news.northside.example</p>
      <div className="mt-4 h-2.5 overflow-hidden rounded-full bg-line">
        <motion.div
          className="h-full rounded-full bg-orange"
          initial={{ width: "0%" }}
          whileInView={{ width: "68%" }}
          viewport={view}
          transition={{ duration: 1.6, delay: 0.2, ease: [0.22, 1, 0.36, 1] }}
        />
      </div>
      <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
        {[
          { k: "Sent", v: "843" },
          { k: "Delivered", v: "836" },
          { k: "Unsubscribed", v: "2" },
        ].map((s) => (
          <div key={s.k} className="rounded-xl bg-blush py-2">
            <dd className="heading text-lg tabular-nums">{s.v}</dd>
            <dt className="text-[0.7rem] text-muted">{s.k}</dt>
          </div>
        ))}
      </dl>
    </div>
  );
}

const ticks = [
  { l: "Sent", t: "09:41:02", c: "text-muted" },
  { l: "Delivered to their server", t: "09:41:04", c: "text-mint" },
  { l: "Read", t: "09:58", c: "text-sky" },
];

function Status() {
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-lift">
      <p className="text-sm font-semibold">Invoice for November</p>
      <p className="text-xs text-muted">To dawit@bekele.example</p>
      <ol className="mt-4 grid gap-3">
        {ticks.map((s, i) => (
          <motion.li
            key={s.l}
            className="flex items-center gap-2.5 text-sm"
            initial={{ opacity: 0.25 }}
            whileInView={{ opacity: 1 }}
            viewport={view}
            transition={{ delay: 0.3 + i * 0.5 }}
          >
            <motion.span
              className={s.c}
              initial={{ scale: 0.4 }}
              whileInView={{ scale: 1 }}
              viewport={view}
              transition={{ delay: 0.3 + i * 0.5, type: "spring", stiffness: 420, damping: 14 }}
            >
              <CheckCheck className="size-5" aria-hidden />
            </motion.span>
            <span className="font-medium">{s.l}</span>
            <span className="ml-auto font-mono text-xs text-muted">{s.t}</span>
          </motion.li>
        ))}
      </ol>
    </div>
  );
}

const ramp = [20, 35, 50, 100, 160, 250, 380, 500, 760, 1000, 1500, 2000];

/** Daily sending cap climbing over the first weeks of a new domain. */
function WarmUp() {
  const max = ramp[ramp.length - 1];
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-lift">
      <div className="flex items-center justify-between gap-3">
        <p className="font-semibold">news.northside.example</p>
        <span className="rounded-full bg-violet-tint px-2 py-0.5 text-xs font-semibold text-violet">Day 12 of 30</span>
      </div>
      <p className="mt-0.5 text-xs text-muted">Today&apos;s limit: 2,000 messages</p>
      <div className="mt-4 flex h-28 items-end gap-1.5" aria-hidden>
        {ramp.map((v, i) => (
          <motion.span
            key={i}
            className={`flex-1 origin-bottom rounded-t-md ${i === ramp.length - 1 ? "bg-violet" : "bg-violet/35"}`}
            style={{ height: `${Math.max(6, (v / max) * 100)}%` }}
            initial={{ scaleY: 0 }}
            whileInView={{ scaleY: 1 }}
            viewport={view}
            transition={{ delay: 0.15 + i * 0.06, duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
          />
        ))}
      </div>
      <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
        {[
          { k: "Bounces", v: "0.6%" },
          { k: "Complaints", v: "0.02%" },
          { k: "Deferred", v: "3" },
        ].map((s) => (
          <div key={s.k} className="rounded-xl bg-blush py-2">
            <dd className="heading text-lg tabular-nums">{s.v}</dd>
            <dt className="text-[0.7rem] text-muted">{s.k}</dt>
          </div>
        ))}
      </dl>
    </div>
  );
}

const events = ["message.delivered", "message.bounced", "quota.exceeded", "backup.completed"];

/** A request to the API, and the events it can send back. */
function ApiPreview() {
  return (
    <div className="overflow-hidden rounded-2xl bg-[#0f1626] text-white shadow-lift">
      <p className="label border-b border-white/10 px-4 py-2.5 text-[0.65rem] text-white/60">Create a mailbox</p>
      <pre className="overflow-x-auto p-4 font-mono text-[0.76rem] leading-relaxed">
        <code>
          <span className="text-[#7cc4ff]">POST</span> /api/v1/mailboxes{"\n"}
          {"{"} <span className="text-[#ffd84d]">&quot;address&quot;</span>: <span className="text-[#4be3a0]">&quot;hana@yourdomain.com&quot;</span>,{"\n"}
          {"  "}<span className="text-[#ffd84d]">&quot;quotaMb&quot;</span>: 5120 {"}"}
        </code>
      </pre>
      <ul className="flex flex-wrap gap-1.5 border-t border-white/10 p-4">
        {events.map((e, i) => (
          <motion.li
            key={e}
            className="rounded-full bg-white/10 px-2.5 py-1 font-mono text-[0.68rem]"
            initial={{ opacity: 0, y: 8 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={view}
            transition={{ delay: 0.3 + i * 0.12 }}
          >
            {e}
          </motion.li>
        ))}
      </ul>
    </div>
  );
}

export function Extras() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card
        tint="bg-pink-tint"
        accent="text-pink"
        icon={Sparkles}
        kicker="AI drafting"
        title="Drafts that sound like your company."
        body="Ask for a reply and get a draft you can edit. Each domain trains its own assistant on the tone, signature and answers you give it."
        note="You review and send. What one domain teaches its assistant stays with that domain."
      >
        <AiDraft />
      </Card>
      <Card
        tint="bg-mint-tint"
        accent="text-mint"
        icon={BadgeCheck}
        kicker="Address checking"
        title="Catch a bad address before it bounces."
        body="Connect a verification service such as ZeroBounce and check one address as you type it, or a whole list before you send."
        note="Uses your own account with the provider. Their fees apply; Rexo adds none."
      >
        <Verify />
      </Card>
      <Card
        tint="bg-sun-tint"
        accent="text-warn"
        icon={Megaphone}
        kicker="Campaigns"
        title="Newsletters to people who asked for them."
        body="Send announcements to your subscriber lists from the same server, with unsubscribe links, bounce handling and suppression built in."
        note="For opted-in lists only. Campaigns send from their own subdomain so they cannot hurt your everyday mail."
      >
        <Campaign />
      </Card>
      <Card
        tint="bg-sky-tint"
        accent="text-sky"
        icon={CheckCheck}
        kicker="Delivery status"
        title="Sent, delivered, read."
        body="Every message you send shows how far it got: accepted by your server, delivered to theirs, and opened when that can be known."
        note="Delivered is exact. Read is a best guess, because many mail apps block the signal it relies on."
      >
        <Status />
      </Card>
      <Card
        tint="bg-violet-tint"
        accent="text-violet"
        icon={TrendingUp}
        kicker="Domain warm-up"
        title="Build a new domain's reputation safely."
        body="Pick a target volume and Rexo raises the daily limit step by step, slowing down by itself when a mail provider pushes back."
        note="Real mail to real subscribers. No fake-engagement networks, which get domains penalised."
      >
        <WarmUp />
      </Card>
      <Card
        tint="bg-brand-tint"
        accent="text-brand-text"
        icon={Blocks}
        kicker="API and integrations"
        title="Connect your own apps."
        body="Create mailboxes from your sign-up flow, send receipts from your product, and get a signed webhook the moment mail is delivered or bounces."
        note="The API runs on your server. Tokens carry only the permissions you give them."
      >
        <ApiPreview />
      </Card>
    </div>
  );
}
