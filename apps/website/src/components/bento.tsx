"use client";

import { motion } from "motion/react";
import {
  Building2,
  Check,
  Cloud,
  DatabaseBackup,
  Fingerprint,
  Globe,
  HardDrive,
  KeyRound,
  MoveRight,
  Route,
  Server,
  Smartphone,
} from "lucide-react";

const view = { once: true, margin: "-80px" } as const;

/**
 * One feature card. Each card owns a colour (--a) that tints its background
 * and colours everything inside it, so the grid reads as a set of distinct
 * things instead of six copies of the same box.
 */
function Card({
  children,
  className = "",
  color,
  title,
  body,
  icon: Icon,
}: {
  children: React.ReactNode;
  className?: string;
  color: string;
  title: string;
  body: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <motion.article
      className={`group relative flex flex-col overflow-hidden rounded-[2rem] border border-line p-6 sm:p-8 ${className}`}
      style={
        {
          "--a": color,
          background: "linear-gradient(160deg, color-mix(in srgb, var(--a) 16%, var(--bg)) 0%, color-mix(in srgb, var(--a) 5%, var(--bg)) 100%)",
        } as React.CSSProperties
      }
      initial={{ opacity: 0, y: 36 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={view}
      transition={{ duration: 0.65, ease: [0.22, 1, 0.36, 1] }}
      whileHover={{ y: -6 }}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        e.currentTarget.style.setProperty("--mx", `${e.clientX - r.left}px`);
        e.currentTarget.style.setProperty("--my", `${e.clientY - r.top}px`);
      }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 opacity-0 transition-opacity duration-300 group-hover:opacity-100"
        style={{ background: "radial-gradient(380px circle at var(--mx) var(--my), color-mix(in srgb, var(--a) 22%, transparent), transparent 70%)" }}
      />
      <div className="relative">
        <span className="grid size-11 place-items-center rounded-2xl bg-[var(--a)] text-white shadow-[0_10px_24px_-8px_var(--a)]">
          <Icon className="size-5" aria-hidden />
        </span>
        <h3 className="heading mt-5 text-[1.45rem] sm:text-[1.65rem]">{title}</h3>
        <p className="prose-body mt-2 max-w-[46ch] text-muted">{body}</p>
      </div>
      <div className="relative mt-7 flex flex-1 flex-col justify-end">{children}</div>
    </motion.article>
  );
}

const panel = "rounded-2xl border border-line bg-surface shadow-[0_18px_40px_-24px_rgba(40,30,90,0.35)]";

function Orgs() {
  const orgs = [
    { n: "Northside Studio", d: ["northside.example", "news.northside.example"], m: 18, c: "var(--brand)", a: "Mei T." },
    { n: "Okafor & Partners", d: ["okafor.example"], m: 9, c: "var(--pink)", a: "Amara O." },
    { n: "Brandt Logistics", d: ["brandt.example", "brandt-freight.example"], m: 15, c: "var(--orange)", a: "Lukas B." },
  ];
  return (
    <ul className={`${panel} divide-y divide-line`}>
      {orgs.map((o, i) => (
        <motion.li
          key={o.n}
          className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4"
          initial={{ opacity: 0, x: -24 }}
          whileInView={{ opacity: 1, x: 0 }}
          viewport={view}
          transition={{ delay: 0.15 + i * 0.1, type: "spring", stiffness: 160, damping: 20 }}
        >
          <span className="grid size-10 shrink-0 place-items-center rounded-xl text-sm font-bold text-white" style={{ background: o.c }}>
            {o.n[0]}
          </span>
          <span className="min-w-[9rem] flex-1">
            <span className="block font-semibold">{o.n}</span>
            <span className="block text-xs text-muted">Admin: {o.a}</span>
          </span>
          <span className="flex flex-wrap gap-1.5">
            {o.d.map((d) => (
              <span key={d} className="rounded-full border border-line px-2.5 py-1 font-mono text-[0.7rem]">
                {d}
              </span>
            ))}
          </span>
          <span className="heading w-24 text-right text-sm tabular-nums">
            {o.m} <span className="font-normal text-muted">mailboxes</span>
          </span>
        </motion.li>
      ))}
    </ul>
  );
}

function Checks() {
  return (
    <ul className={`${panel} divide-y divide-line`}>
      {[
        { r: "MX", v: "mail.example.org" },
        { r: "SPF", v: "v=spf1 mx -all" },
        { r: "DKIM", v: "rexo2026 selector" },
        { r: "DMARC", v: "p=none, reporting" },
        { r: "PTR", v: "matches hostname" },
      ].map((x, i) => (
        <li key={x.r} className="flex items-center gap-3 px-4 py-2.5">
          <span className="w-14 font-mono text-sm font-semibold">{x.r}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted">{x.v}</span>
          <motion.span
            className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--a)] text-white"
            initial={{ scale: 0 }}
            whileInView={{ scale: 1 }}
            viewport={view}
            transition={{ delay: 0.3 + i * 0.14, type: "spring", stiffness: 500, damping: 16 }}
          >
            <Check className="size-3" strokeWidth={3.5} aria-hidden />
          </motion.span>
        </li>
      ))}
    </ul>
  );
}

function BackupRing() {
  return (
    <div className={`${panel} p-5`}>
      <div className="flex items-center gap-5">
        <div className="relative size-28 shrink-0">
          <svg viewBox="0 0 100 100" className="size-full -rotate-90" aria-hidden>
            <circle cx="50" cy="50" r="42" fill="none" stroke="var(--line)" strokeWidth="10" />
            <motion.circle
              cx="50"
              cy="50"
              r="42"
              fill="none"
              stroke="var(--a)"
              strokeWidth="10"
              strokeLinecap="round"
              initial={{ pathLength: 0 }}
              whileInView={{ pathLength: 1 }}
              viewport={view}
              transition={{ duration: 1.4, delay: 0.2, ease: "easeInOut" }}
            />
          </svg>
          <span className="absolute inset-0 grid place-items-center text-center">
            <span>
              <span className="heading block text-lg">Verified</span>
              <span className="block text-[0.7rem] text-muted">02:00 today</span>
            </span>
          </span>
        </div>
        <ul className="grid gap-2 text-sm">
          <li className="flex items-center gap-2"><HardDrive className="size-4 text-[var(--a)]" aria-hidden />Local disk</li>
          <li className="flex items-center gap-2"><Cloud className="size-4 text-[var(--a)]" aria-hidden />S3-compatible</li>
          <li className="flex items-center gap-2"><Server className="size-4 text-[var(--a)]" aria-hidden />SFTP</li>
        </ul>
      </div>
      <div className="mt-5 border-t border-line pt-4">
        <p className="label text-[0.65rem] text-muted">Last seven nights</p>
        <ol className="mt-2.5 flex gap-1.5" aria-label="Seven backups, all verified">
          {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
            <motion.li
              key={i}
              className="grid h-9 flex-1 place-items-center rounded-lg bg-[var(--a)] text-xs font-semibold text-white"
              initial={{ opacity: 0, scale: 0.4 }}
              whileInView={{ opacity: 1, scale: 1 }}
              viewport={view}
              transition={{ delay: 0.5 + i * 0.07, type: "spring", stiffness: 380, damping: 18 }}
            >
              {d}
            </motion.li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function SignIn() {
  return (
    <div className={`${panel} p-5`}>
      <p className="label text-[0.65rem] text-muted">Enter the code from your app</p>
      <div className="mt-3 flex gap-1.5" aria-hidden>
        {"428915".split("").map((d, i) => (
          <motion.span
            key={i}
            className="heading grid h-12 flex-1 place-items-center rounded-xl border border-line text-xl tabular-nums"
            style={{ background: "color-mix(in srgb, var(--a) 8%, var(--surface))" }}
            initial={{ opacity: 0, y: 14, rotateX: 80 }}
            whileInView={{ opacity: 1, y: 0, rotateX: 0 }}
            viewport={view}
            transition={{ delay: 0.25 + i * 0.09, type: "spring", stiffness: 240, damping: 18 }}
          >
            {d}
          </motion.span>
        ))}
      </div>
      <ul className="mt-4 grid gap-2 text-sm">
        <li className="flex items-center gap-2"><Smartphone className="size-4 text-[var(--a)]" aria-hidden />Authenticator app<span className="ml-auto text-xs text-muted">On</span></li>
        <li className="flex items-center gap-2"><KeyRound className="size-4 text-[var(--a)]" aria-hidden />App passwords<span className="ml-auto text-xs text-muted">2 active</span></li>
        <li className="flex items-center gap-2"><Fingerprint className="size-4 text-[var(--a)]" aria-hidden />Passkey<span className="ml-auto text-xs text-muted">Second release</span></li>
      </ul>
    </div>
  );
}

function Migration() {
  const folders = [
    { n: "Inbox", p: 100, c: "4,812" },
    { n: "Sent", p: 100, c: "2,190" },
    { n: "Archive/2025", p: 72, c: "6,034" },
    { n: "Projects", p: 31, c: "1,377" },
  ];
  return (
    <div className={`${panel} p-5`}>
      <p className="flex flex-wrap items-center gap-2 font-mono text-xs">
        <span className="rounded-full border border-line px-2 py-1">old-host.example</span>
        <MoveRight className="size-4 text-[var(--a)]" aria-hidden />
        <span className="rounded-full bg-[var(--a)] px-2 py-1 text-white">mail.yourdomain.com</span>
      </p>
      <ul className="mt-4 grid gap-3">
        {folders.map((f, i) => (
          <li key={f.n} className="text-sm">
            <span className="flex justify-between">
              <span>{f.n}</span>
              <span className="text-xs tabular-nums text-muted">{f.p === 100 ? `${f.c} copied` : `${f.p}%`}</span>
            </span>
            <span className="mt-1.5 block h-2 overflow-hidden rounded-full bg-line">
              <motion.span
                className="block h-full rounded-full bg-[var(--a)]"
                initial={{ width: 0 }}
                whileInView={{ width: `${f.p}%` }}
                viewport={view}
                transition={{ duration: 1.1, delay: 0.2 + i * 0.12, ease: [0.22, 1, 0.36, 1] }}
              />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Trace() {
  const steps = [
    { t: "09:42:07", e: "Accepted", d: "from webmail", ok: true },
    { t: "09:42:07", e: "Signed", d: "DKIM, rexo2026", ok: true },
    { t: "09:42:09", e: "Deferred", d: "recipient server busy (451)", ok: false },
    { t: "09:47:10", e: "Delivered", d: "on second attempt", ok: true },
  ];
  return (
    <div className={`${panel} p-5`}>
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span className="label text-[0.65rem] text-muted">Queue ID</span>
        <span className="rounded-md bg-blush px-2 py-0.5 font-mono text-xs">4F2A91C07B</span>
        <span className="text-muted">to dawit@bekele.example</span>
      </p>
      <ol className="relative mt-6 grid gap-5 sm:grid-cols-4 sm:gap-0">
        <motion.span
          aria-hidden
          className="absolute left-[9px] top-2 h-[calc(100%-1rem)] w-0.5 origin-top bg-[var(--a)] opacity-40 sm:left-[10px] sm:top-[9px] sm:h-0.5 sm:w-[76%] sm:origin-left"
          initial={{ scale: 0 }}
          whileInView={{ scale: 1 }}
          viewport={view}
          transition={{ duration: 1.2, ease: "easeInOut" }}
        />
        {steps.map((s, i) => (
          <motion.li
            key={s.e}
            className="relative grid grid-cols-[20px_1fr] gap-3 sm:grid-cols-1 sm:gap-3 sm:pr-4"
            initial={{ opacity: 0, y: 10 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={view}
            transition={{ delay: 0.25 + i * 0.22 }}
          >
            <span className={`relative z-10 size-5 rounded-full border-4 border-surface ${s.ok ? "bg-[var(--a)]" : "bg-warn"}`} />
            <span>
              <span className="heading block">{s.e}</span>
              <span className="block text-sm text-muted">{s.d}</span>
              <span className="block font-mono text-xs text-muted">{s.t}</span>
            </span>
          </motion.li>
        ))}
      </ol>
    </div>
  );
}

export function Bento() {
  return (
    <div className="grid gap-4 md:grid-cols-6">
      <Card className="md:col-span-4" color="var(--brand)" icon={Building2} title="One server, many organisations" body="Host each client separately. Their admins see their own domains, mailboxes and logs, and nobody else's.">
        <Orgs />
      </Card>
      <Card className="md:col-span-2" color="var(--mint)" icon={Globe} title="DNS you can read" body="What your domain needs and what it has, with the fix in plain words.">
        <Checks />
      </Card>
      <Card className="md:col-span-2" color="var(--orange)" icon={DatabaseBackup} title="Backups that restore" body="Scheduled, encrypted and checked after every run.">
        <BackupRing />
      </Card>
      <Card className="md:col-span-2" color="var(--violet)" icon={KeyRound} title="Sign-in that holds" body="Two-step codes for every admin, app passwords for older mail apps.">
        <SignIn />
      </Card>
      <Card className="md:col-span-2" color="var(--pink)" icon={MoveRight} title="Bring your old mail" body="Copy folders from the host you are leaving, then switch when ready.">
        <Migration />
      </Card>
      <Card className="md:col-span-6" color="var(--sky)" icon={Route} title="See where a message went" body="Follow one message from sent to delivered and read the real reason it waited, without opening a log file.">
        <Trace />
      </Card>
    </div>
  );
}
