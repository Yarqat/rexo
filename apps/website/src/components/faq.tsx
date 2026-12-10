"use client";

import { AnimatePresence, motion } from "motion/react";
import { Plus } from "lucide-react";
import { useId, useState } from "react";

/** Questions as a stack of cards; one opens at a time and takes the brand tint. */
export function Faq({ items }: { items: { q: string; a: string }[] }) {
  const [open, setOpen] = useState<number | null>(0);
  const id = useId();
  return (
    <ul className="grid gap-3">
      {items.map((item, i) => {
        const on = open === i;
        return (
          <li
            key={item.q}
            className={`rounded-2xl border transition-colors duration-300 ${
              on ? "border-brand/40 bg-brand-tint" : "border-line bg-surface hover:border-line-strong"
            }`}
          >
            <h3>
              <button
                type="button"
                aria-expanded={on}
                aria-controls={`${id}-${i}`}
                onClick={() => setOpen(on ? null : i)}
                className="flex w-full items-center gap-4 px-5 py-4 text-left sm:px-6 sm:py-5"
              >
                <span className="heading flex-1 text-[1.05rem] sm:text-lg">{item.q}</span>
                <motion.span
                  animate={{ rotate: on ? 45 : 0 }}
                  transition={{ type: "spring", stiffness: 300, damping: 20 }}
                  className={`grid size-8 shrink-0 place-items-center rounded-full transition-colors duration-300 ${
                    on ? "bg-brand text-white" : "bg-blush text-ink"
                  }`}
                >
                  <Plus className="size-4" aria-hidden />
                </motion.span>
              </button>
            </h3>
            <AnimatePresence initial={false}>
              {on && (
                <motion.div
                  id={`${id}-${i}`}
                  role="region"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: "auto", opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
                  className="overflow-hidden"
                >
                  <p className="prose-body px-5 pb-5 text-muted sm:px-6 sm:pb-6">{item.a}</p>
                </motion.div>
              )}
            </AnimatePresence>
          </li>
        );
      })}
    </ul>
  );
}
