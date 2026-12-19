"use client";

import { useId } from "react";
import { formatCount } from "@/lib/format";
import { labelEvery, niceScale } from "@/lib/campaign-analytics";
import { cx } from "../../ui";

/**
 * Small SVG charts for reports. Every series has its own colour and its own
 * line style (solid, dashed, dotted), named in the legend, so nothing
 * depends on colour alone; the numbers are always one click away in a table.
 */

export type SeriesStyle = "brand" | "violet" | "pink" | "mint" | "graphite" | "sun";

const STROKE: Record<SeriesStyle, string> = {
  brand: "stroke-brand",
  violet: "stroke-violet",
  pink: "stroke-pink",
  mint: "stroke-mint",
  graphite: "stroke-muted",
  sun: "stroke-sun",
};
const FILL: Record<SeriesStyle, string> = {
  brand: "bg-brand",
  violet: "bg-violet",
  pink: "bg-pink",
  mint: "bg-mint",
  graphite: "bg-muted",
  sun: "bg-sun",
};
const DASH = ["", "6 4", "2 4", "10 3 2 3"];

export interface Series {
  name: string;
  style: SeriesStyle;
  values: number[];
}

const W = 720;
const PAD = { top: 12, right: 12, bottom: 28, left: 44 };

export function LineChart({ title, labels, series, height = 200, compact = false }: { title: string; labels: string[]; series: Series[]; height?: number; compact?: boolean }) {
  const id = useId();
  const H = height;
  const max = Math.max(0, ...series.flatMap((s) => s.values));
  const { top, ticks } = niceScale(max);
  const count = labels.length;
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (count <= 1 ? innerW / 2 : (i / (count - 1)) * innerW);
  const y = (v: number) => PAD.top + innerH - (v / top) * innerH;
  const every = labelEvery(count, compact ? 4 : 8);
  const summary = series.map((s) => `${s.name}: ${formatCount(s.values.reduce((a, b) => a + b, 0))} in all`).join(", ");

  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="label text-[0.6875rem] text-muted" id={`${id}-title`}>
          {title}
        </span>
        <span className="flex flex-wrap gap-x-4 gap-y-1">
          {series.map((s, i) => (
            <span key={s.name} className="inline-flex items-center gap-1.5 text-xs text-muted">
              <svg width="22" height="8" aria-hidden className="shrink-0">
                <line x1="1" x2="21" y1="4" y2="4" className={STROKE[s.style]} strokeWidth="2.5" strokeDasharray={DASH[i % DASH.length]} strokeLinecap="round" />
              </svg>
              {s.name}
            </span>
          ))}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-labelledby={`${id}-title`} aria-describedby={`${id}-desc`}>
        <desc id={`${id}-desc`}>{summary}</desc>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} className="stroke-line" strokeWidth="1" />
            <text x={PAD.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="fill-muted text-[11px] tabular-nums">
              {formatCount(t)}
            </text>
          </g>
        ))}
        {labels.map((label, i) =>
          // Counted from the end, so the latest point always has a label and none overlap.
          (count - 1 - i) % every === 0 ? (
            <text key={i} x={x(i)} y={H - 8} textAnchor={i === 0 && count > 1 ? "start" : i === count - 1 && count > 1 ? "end" : "middle"} className="fill-muted text-[11px]">
              {label}
            </text>
          ) : null,
        )}
        {series.map((s, si) => (
          <polyline
            key={s.name}
            fill="none"
            className={STROKE[s.style]}
            strokeWidth="2.25"
            strokeLinejoin="round"
            strokeLinecap="round"
            strokeDasharray={DASH[si % DASH.length]}
            points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(" ")}
          />
        ))}
        {/* One hover target per point, with the figures as its tooltip. */}
        {labels.map((label, i) => (
          <rect key={i} x={x(i) - innerW / Math.max(1, count) / 2} y={PAD.top} width={innerW / Math.max(1, count)} height={innerH} fill="transparent">
            <title>{`${label}: ${series.map((s) => `${s.name} ${formatCount(s.values[i] ?? 0)}`).join(", ")}`}</title>
          </rect>
        ))}
      </svg>
      <details>
        <summary className="cursor-pointer text-xs font-semibold text-muted hover:text-ink">Show the numbers</summary>
        <div className="mt-2 max-h-64 overflow-auto rounded-xl border border-line">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="label px-3 py-2 text-[0.6875rem] text-muted">
                  When
                </th>
                {series.map((s) => (
                  <th key={s.name} scope="col" className="label px-3 py-2 text-right text-[0.6875rem] text-muted">
                    {s.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {labels.map((label, i) => (
                <tr key={i}>
                  <td className="whitespace-nowrap px-3 py-1.5">{label}</td>
                  {series.map((s) => (
                    <td key={s.name} className="px-3 py-1.5 text-right tabular-nums">
                      {formatCount(s.values[i] ?? 0)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

/** Horizontal bars with the label and figures written out. */
export function ShareBars({ rows, style = "brand", unit = "people", empty }: { rows: { key: string; label: string; value: number; share: number; note?: string }[]; style?: SeriesStyle; unit?: string; empty?: string }) {
  if (rows.length === 0) return <p className="text-sm text-muted">{empty ?? "Nothing yet."}</p>;
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((r) => (
        <li key={r.key} className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate">{r.label}</span>
            <span className="shrink-0 tabular-nums text-muted">
              <strong className="font-semibold text-ink">{r.share}%</strong> · {formatCount(r.value)} {unit}
              {r.note ? ` · ${r.note}` : ""}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-line" aria-hidden>
            <div className={cx("h-full rounded-full", FILL[style])} style={{ width: `${Math.max(r.share, r.value > 0 ? 2 : 0)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** One big number with a label and a line of context. */
export function Figure({ label, value, hint, note }: { label: string; value: React.ReactNode; hint?: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="bg-surface px-4 py-3.5">
      <dt className="label text-[0.6875rem] text-muted">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
      {hint ? <dd className="mt-0.5 text-xs text-muted">{hint}</dd> : null}
      {note ? <dd className="mt-1 text-xs text-muted">{note}</dd> : null}
    </div>
  );
}

export function FigureGrid({ children, className }: { children: React.ReactNode; className?: string }) {
  return <dl className={cx("grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line sm:grid-cols-3 lg:grid-cols-4", className)}>{children}</dl>;
}
