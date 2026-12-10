"use client";

import { motion, useInView, useReducedMotion } from "motion/react";
import { Archive, Check, Globe, Inbox, Mail, ScanSearch, Send, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** The real route a message takes through the server, in order. */
const hops = [
  { name: "The internet", role: "Another mail server connects on port 25.", done: "Arrived", icon: Globe, color: "var(--sky)" },
  { name: "Postfix", role: "Accepts mail for your domains and turns away unknown recipients.", done: "Accepted", icon: Send, color: "var(--brand)" },
  { name: "Rspamd", role: "Checks SPF, DKIM and DMARC, scores spam, signs what you send.", done: "Checked", icon: ShieldCheck, color: "var(--violet)" },
  { name: "ClamAV", role: "Scans attachments. Optional, and off on small servers.", done: "Scanned", icon: ScanSearch, color: "var(--pink)" },
  { name: "Dovecot", role: "Files the message in the mailbox and enforces the quota.", done: "Stored", icon: Archive, color: "var(--orange)" },
  { name: "Your inbox", role: "Webmail, phone or desktop app, over an encrypted connection.", done: "Delivered", icon: Inbox, color: "var(--mint)" },
];

export function MessagePath() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { margin: "-140px" });
  const reduced = useReducedMotion();
  const [step, setStep] = useState(0);
  const [held, setHeld] = useState(false);
  const setAt = setStep;

  useEffect(() => {
    if (!inView || held || reduced) return;
    const t = setInterval(() => setStep((a) => (a + 1) % hops.length), 1700);
    return () => clearInterval(t);
  }, [inView, held, reduced]);

  // With reduced motion the message rests at the inbox until a step is picked.
  const at = reduced && !held ? hops.length - 1 : step;

  // Head of the track, as a share of its width: the centre of the active card.
  const head = ((at + 0.5) / hops.length) * 100;

  return (
    <div ref={ref}>
      {/* Track with the travelling message (wide screens) */}
      <div aria-hidden className="relative mb-5 hidden h-10 lg:block">
        <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-line" />
        <motion.div
          className="spectrum absolute left-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full"
          animate={{ width: `${head}%` }}
          transition={{ type: "spring", stiffness: 70, damping: 18 }}
        />
        <motion.div
          className="absolute top-1/2 -ml-5 -mt-5 grid size-10 place-items-center rounded-2xl bg-ink text-bg shadow-lift"
          animate={{ left: `${head}%`, rotate: [0, -8, 0] }}
          transition={{ left: { type: "spring", stiffness: 70, damping: 18 }, rotate: { duration: 0.6 } }}
        >
          <Mail className="size-[18px]" />
        </motion.div>
      </div>

      <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        {hops.map((h, i) => {
          const passed = i <= at;
          const here = i === at;
          return (
            <motion.li
              key={h.name}
              style={{ "--a": h.color } as React.CSSProperties}
              animate={{ y: here ? -10 : 0 }}
              transition={{ type: "spring", stiffness: 260, damping: 20 }}
            >
              <button
                type="button"
                onClick={() => {
                  setHeld(true);
                  setAt(i);
                }}
                aria-current={here ? "step" : undefined}
                className={`flex h-full w-full flex-col rounded-3xl border p-5 text-left transition-[background-color,border-color,box-shadow] duration-500 ${
                  here ? "border-[var(--a)] shadow-lift" : "border-line"
                }`}
                style={{ background: here ? "color-mix(in srgb, var(--a) 12%, var(--surface))" : "var(--surface)" }}
              >
                <span className="flex items-center justify-between">
                  <span
                    className={`grid size-11 place-items-center rounded-2xl transition-colors duration-500 ${
                      passed ? "bg-[var(--a)] text-white" : "bg-blush text-muted"
                    }`}
                  >
                    <h.icon className="size-5" aria-hidden />
                  </span>
                  <span className="text-xs font-semibold tabular-nums text-muted">
                    {i + 1} / {hops.length}
                  </span>
                </span>
                <span className="heading mt-5 block text-lg">{h.name}</span>
                <span className="prose-body mt-1.5 block flex-1 text-sm text-muted">{h.role}</span>
                <motion.span
                  className="mt-4 inline-flex items-center gap-1.5 self-start rounded-full px-2.5 py-1 text-xs font-semibold text-[var(--a)]"
                  style={{ background: "color-mix(in srgb, var(--a) 14%, transparent)" }}
                  initial={false}
                  animate={passed ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.6 }}
                  transition={{ type: "spring", stiffness: 420, damping: 20 }}
                >
                  <Check className="size-3.5" strokeWidth={3} aria-hidden />
                  {h.done}
                </motion.span>
              </button>
            </motion.li>
          );
        })}
      </ol>
    </div>
  );
}
