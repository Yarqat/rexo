"use client";

import { AnimatePresence, motion } from "motion/react";
import { Search } from "lucide-react";
import { useMemo, useState } from "react";
import { az, phaseLabel, type Phase } from "@/lib/content";
import { PhaseTag } from "./ui";

const filters: { id: Phase | "all"; label: string }[] = [
  { id: "all", label: "Everything" },
  { id: "v1", label: phaseLabel.v1 },
  { id: "v2", label: phaseLabel.v2 },
  { id: "later", label: phaseLabel.later },
];

const letterTone = ["text-brand", "text-pink", "text-orange", "text-sun", "text-mint", "text-sky", "text-violet"];

/** The alphabetical feature index, searchable and filterable by release. */
export function AzIndex() {
  const [q, setQ] = useState("");
  const [phase, setPhase] = useState<Phase | "all">("all");

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return az
      .map((g) => ({
        ...g,
        items: g.items.filter(
          (f) =>
            (phase === "all" || f.phase === phase) &&
            (!needle || f.name.toLowerCase().includes(needle) || f.body.toLowerCase().includes(needle)),
        ),
      }))
      .filter((g) => g.items.length > 0);
  }, [q, phase]);

  const live = new Set(groups.map((g) => g.letter));
  const total = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <div>
      {/* Sticks while scrolling on wide screens only; on a phone it would cover the list. */}
      <div className="z-30 rounded-3xl border border-line bg-surface/95 p-3 shadow-lift backdrop-blur-md lg:sticky lg:top-[84px] lg:-mx-2">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex h-11 min-w-[220px] flex-1 items-center gap-2 rounded-full border border-line-strong px-4 focus-within:border-brand">
            <Search className="size-4 text-muted" aria-hidden />
            <span className="sr-only">Search features</span>
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search features, e.g. alias or backup"
              className="w-full bg-transparent outline-none placeholder:text-muted"
            />
          </label>
          <div role="group" aria-label="Filter by release" className="flex flex-wrap gap-1">
            {filters.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={phase === f.id}
                onClick={() => setPhase(f.id)}
                className={`relative h-11 rounded-full px-4 text-sm font-semibold ${phase === f.id ? "text-white" : "text-ink/75 hover:text-ink"}`}
              >
                {phase === f.id && (
                  <motion.span layoutId="az-filter" className="absolute inset-0 rounded-full bg-brand" transition={{ type: "spring", stiffness: 380, damping: 30 }} />
                )}
                <span className="relative">{f.label}</span>
              </button>
            ))}
          </div>
        </div>
        <nav aria-label="Jump to letter" className="mt-3 flex flex-wrap gap-1 border-t border-line pt-3">
          {az.map((g) =>
            live.has(g.letter) ? (
              <a
                key={g.letter}
                href={`#letter-${g.letter}`}
                className="label grid size-8 place-items-center rounded-lg text-sm hover:bg-brand hover:text-white"
              >
                {g.letter}
              </a>
            ) : (
              <span key={g.letter} aria-hidden className="label grid size-8 place-items-center text-sm text-muted/40">
                {g.letter}
              </span>
            ),
          )}
          <span className="ml-auto self-center text-sm tabular-nums text-muted" aria-live="polite">
            {total} {total === 1 ? "feature" : "features"}
          </span>
        </nav>
      </div>

      {groups.length === 0 ? (
        <p className="prose-body py-24 text-center text-lg text-muted">
          Nothing matches &ldquo;{q}&rdquo;. Try a shorter word, or clear the search to see everything.
        </p>
      ) : (
        <div className="mt-6">
          <AnimatePresence initial={false} mode="popLayout">
            {groups.map((g) => (
              <motion.section
                key={g.letter}
                layout
                id={`letter-${g.letter}`}
                aria-labelledby={`h-${g.letter}`}
                className="grid scroll-mt-24 gap-4 border-t border-line py-8 md:grid-cols-[160px_1fr] md:gap-8 lg:scroll-mt-64"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              >
                <motion.h2
                  id={`h-${g.letter}`}
                  className={`display text-[5.5rem] leading-[0.8] md:sticky md:top-64 md:self-start md:text-[8rem] ${letterTone[g.letter.charCodeAt(0) % letterTone.length]}`}
                  initial={{ opacity: 0, x: -30, rotate: -8 }}
                  whileInView={{ opacity: 1, x: 0, rotate: 0 }}
                  viewport={{ once: true, margin: "-100px" }}
                  transition={{ type: "spring", stiffness: 160, damping: 18 }}
                >
                  {g.letter}
                </motion.h2>
                <ul className="grid gap-3 lg:grid-cols-2">
                  {g.items.map((f, i) => (
                    <motion.li
                      key={f.name}
                      className="rounded-2xl border border-line bg-surface p-5 transition-colors hover:border-brand"
                      initial={{ opacity: 0, y: 20 }}
                      whileInView={{ opacity: 1, y: 0 }}
                      viewport={{ once: true, margin: "-60px" }}
                      transition={{ delay: i * 0.06, duration: 0.45 }}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <h3 className="heading text-lg">{f.name}</h3>
                        <PhaseTag phase={f.phase} />
                      </div>
                      <p className="prose-body mt-2 text-muted">{f.body}</p>
                    </motion.li>
                  ))}
                </ul>
              </motion.section>
            ))}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
}
