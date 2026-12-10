"use client";

import { motion, useInView, useReducedMotion } from "motion/react";
import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";

type Line = { kind: "ok" | "warn" | "ask" | "note" | "link"; text: string; detail?: string };

/** The planned installer flow, including a blocker, because real installs hit them. */
const lines: Line[] = [
  { kind: "note", text: "Checking this server before changing anything" },
  { kind: "ok", text: "Ubuntu 24.04 LTS · 4 vCPU · 8 GB memory · 80 GB disk" },
  { kind: "ok", text: "mail.example.org resolves to 203.0.113.25" },
  { kind: "ok", text: "No other mail server or control panel found" },
  {
    kind: "warn",
    text: "Outbound port 25 is blocked by your provider",
    detail: "You can still install. Ask the provider to open it, or send through a relay you are authorised to use.",
  },
  { kind: "note", text: "Plan: 9 services · ports 25, 465, 587, 993, 443 · data in /var/lib/rexo" },
  { kind: "ask", text: "Install with this plan? yes" },
  { kind: "ok", text: "Images verified against the signed release manifest" },
  { kind: "ok", text: "Services started · test message delivered and cleaned up" },
  { kind: "link", text: "Finish in your browser: https://mail.example.org/setup", detail: "The link works once and expires in 30 minutes." },
];

const mark: Record<Line["kind"], { s: string; c: string }> = {
  ok: { s: "✓", c: "text-[#4be3a0]" },
  warn: { s: "!", c: "text-[#ffc24b]" },
  ask: { s: "?", c: "text-[#a79dff]" },
  note: { s: "·", c: "text-white/50" },
  link: { s: "→", c: "text-[#7cc4ff]" },
};

export function Terminal() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-120px" });
  const reduced = useReducedMotion();
  const [typed, setTyped] = useState(0);
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (!inView || reduced) return;
    let i = 0;
    const t = setInterval(() => {
      i += 1;
      setTyped(i);
      if (i >= lines.length) clearInterval(t);
    }, 520);
    return () => clearInterval(t);
  }, [inView, run, reduced]);

  // With reduced motion the whole transcript is shown at once.
  const count = reduced ? lines.length : typed;
  const done = count >= lines.length;

  return (
    <div ref={ref} className="overflow-hidden rounded-2xl border border-white/10 bg-[#14121f] text-white shadow-lift">
      <div className="flex h-11 items-center gap-2 border-b border-white/10 px-4">
        <span className="size-2.5 rounded-full bg-[#ff6a3d]" />
        <span className="size-2.5 rounded-full bg-white/20" />
        <span className="size-2.5 rounded-full bg-white/20" />
        <span className="label ml-3 text-[0.68rem] text-white/60">root@vps · preview of the planned installer</span>
        <button
          type="button"
          onClick={() => {
            setTyped(0);
            setRun((r) => r + 1);
          }}
          className="ml-auto inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs text-white/70 hover:bg-white/10 hover:text-white"
        >
          <RotateCcw className="size-3" aria-hidden /> Replay
        </button>
      </div>
      <div className="min-h-[430px] p-5 font-mono text-[0.8rem] leading-relaxed sm:p-6 sm:text-sm" aria-live="off">
        <p className="text-white/50"># The install command is published with the first signed release.</p>
        <ol className="mt-3 grid gap-1.5">
          {lines.slice(0, count).map((l, i) => (
            <motion.li
              key={`${run}-${i}`}
              initial={{ opacity: 0, x: -8 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.25 }}
              className="grid grid-cols-[1.2rem_1fr]"
            >
              <span className={`font-bold ${mark[l.kind].c}`}>{mark[l.kind].s}</span>
              <span>
                {l.text}
                {l.detail && <span className="mt-0.5 block text-white/55">{l.detail}</span>}
              </span>
            </motion.li>
          ))}
        </ol>
        {!done && <span className="mt-2 inline-block h-4 w-2 animate-blink bg-white/80" aria-hidden />}
      </div>
    </div>
  );
}
