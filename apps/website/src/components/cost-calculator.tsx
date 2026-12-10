"use client";

import { motion, useSpring, useTransform } from "motion/react";
import { useEffect, useId, useState } from "react";

const money = (n: number) => `$${Math.round(n).toLocaleString("en")}`;

function Rolling({ value }: { value: number }) {
  const spring = useSpring(value, { stiffness: 90, damping: 20 });
  const text = useTransform(spring, (v) => money(v));
  useEffect(() => {
    spring.set(value);
  }, [value, spring]);
  return <motion.span className="tabular-nums">{text}</motion.span>;
}

/**
 * Compares a per-seat bill with one server bill. The visitor supplies the
 * prices, so the page never quotes someone else's price list from memory.
 */
export function CostCalculator() {
  const id = useId();
  const [seats, setSeats] = useState(25);
  const [seatPrice, setSeatPrice] = useState(7);
  const [server, setServer] = useState(100);

  const hosted = seats * seatPrice * 12;
  const own = server;
  const diff = hosted - own;
  const share = Math.max(4, Math.min(100, (own / Math.max(hosted, 1)) * 100));

  return (
    <div className="grid gap-8 rounded-3xl border border-line bg-surface p-6 shadow-lift sm:p-10 lg:grid-cols-[1fr_1.1fr] lg:gap-14">
      <form className="grid content-start gap-7" onSubmit={(e) => e.preventDefault()}>
        <div>
          <label htmlFor={`${id}-seats`} className="flex items-baseline justify-between font-semibold">
            Mailboxes you need
            <output className="display text-4xl text-brand-text tabular-nums">{seats}</output>
          </label>
          <input
            id={`${id}-seats`}
            type="range"
            min={1}
            max={300}
            value={seats}
            onChange={(e) => setSeats(Number(e.target.value))}
            className="mt-3 w-full accent-brand"
          />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <label className="grid gap-2 text-sm font-semibold">
            Hosted price per mailbox, per month
            <span className="flex h-12 items-center rounded-xl border border-line-strong px-3 focus-within:border-brand">
              <span className="text-muted">$</span>
              <input
                type="number"
                min={0}
                step={0.5}
                value={seatPrice}
                onChange={(e) => setSeatPrice(Math.max(0, Number(e.target.value)))}
                className="w-full bg-transparent px-2 text-lg tabular-nums outline-none"
              />
            </span>
          </label>
          <label className="grid gap-2 text-sm font-semibold">
            Your server, per year
            <span className="flex h-12 items-center rounded-xl border border-line-strong px-3 focus-within:border-brand">
              <span className="text-muted">$</span>
              <input
                type="number"
                min={0}
                step={10}
                value={server}
                onChange={(e) => setServer(Math.max(0, Number(e.target.value)))}
                className="w-full bg-transparent px-2 text-lg tabular-nums outline-none"
              />
            </span>
          </label>
        </div>
        <p className="prose-body text-sm text-muted">
          Enter the prices you are actually quoted. This sum leaves out your domain name, backup storage and the
          time you spend looking after the server, which is real and is yours to value.
        </p>
      </form>

      <div className="grid content-center gap-6" aria-live="polite">
        <div>
          <p className="flex items-baseline justify-between text-sm font-semibold">
            Per-mailbox pricing, per year
            <span className="heading text-2xl">
              <Rolling value={hosted} />
            </span>
          </p>
          <div className="mt-2 h-5 rounded-full bg-ink" />
        </div>
        <div>
          <p className="flex items-baseline justify-between text-sm font-semibold">
            One server with Rexo, per year
            <span className="heading text-2xl text-brand-text">
              <Rolling value={own} />
            </span>
          </p>
          <div className="mt-2 h-5 rounded-full bg-brand-tint">
            <motion.div
              className="spectrum h-full rounded-full"
              animate={{ width: `${share}%` }}
              transition={{ type: "spring", stiffness: 120, damping: 20 }}
            />
          </div>
        </div>
        <p className="border-t border-line pt-5">
          <span className="label block text-xs text-muted">{diff >= 0 ? "Difference per year" : "Extra per year"}</span>
          <span className="display text-[clamp(2.6rem,6vw,4.4rem)]">
            <Rolling value={Math.abs(diff)} />
          </span>
          {diff < 0 && (
            <span className="prose-body mt-2 block text-sm text-muted">
              At this size a hosted plan costs less. Self-hosting starts to pay as mailboxes are added.
            </span>
          )}
        </p>
      </div>
    </div>
  );
}
