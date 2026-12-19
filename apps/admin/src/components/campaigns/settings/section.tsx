"use client";

import type { LucideIcon } from "lucide-react";
import { Card, IconTile, cx } from "../../ui";

export type EditorSection = "recipients" | "message" | "sender" | "schedule" | "delivery" | "tracking" | "send";

export const EDITOR_SECTIONS: { id: EditorSection; label: string }[] = [
  { id: "recipients", label: "Recipients" },
  { id: "message", label: "Message" },
  { id: "sender", label: "Sender" },
  { id: "schedule", label: "Schedule" },
  { id: "delivery", label: "Delivery" },
  { id: "tracking", label: "Tracking" },
  { id: "send", label: "Check and send" },
];

/** The editor's table of contents: links to each section, sticky under the top bar on wide screens. */
export function SectionNav({ problems }: { problems: Partial<Record<EditorSection, boolean>> }) {
  return (
    <nav aria-label="Campaign sections" className="sticky top-16 z-10 -mx-1 mb-2 overflow-x-auto bg-bg/90 px-1 py-2 backdrop-blur">
      <ol className="flex gap-1.5">
        {EDITOR_SECTIONS.map((s, i) => (
          <li key={s.id} className="shrink-0">
            <a
              href={`#campaign-${s.id}`}
              className={cx(
                "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-sm font-semibold transition-colors hover:border-ink/40",
                problems[s.id] ? "border-warn text-warn" : "border-line text-muted hover:text-ink",
              )}
            >
              <span className="tabular-nums text-xs opacity-70">{i + 1}</span>
              {s.label}
              {problems[s.id] ? <span className="sr-only">(needs attention)</span> : null}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** One section of the editor: a card with a heading, an explanation and its fields. */
export function Section({
  id,
  icon,
  title,
  description,
  children,
  actions,
}: {
  id: EditorSection;
  icon: LucideIcon;
  title: string;
  description?: React.ReactNode;
  children: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <Card as="section">
      <div id={`campaign-${id}`} className="scroll-mt-32" />
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line px-5 py-4">
        <div className="flex min-w-0 items-start gap-3">
          <IconTile icon={icon} tone="brand" className="size-9" />
          <div className="min-w-0">
            <h2 className="heading text-base">{title}</h2>
            {description ? <p className="prose-body mt-0.5 max-w-[68ch] text-sm text-muted">{description}</p> : null}
          </div>
        </div>
        {actions}
      </div>
      <div className="flex max-w-3xl flex-col gap-5 p-5">{children}</div>
    </Card>
  );
}

/** A choice between a few options shown as cards; keyboard-friendly radio buttons. */
export function ChoiceGroup<T extends string>({
  legend,
  value,
  onChange,
  options,
  hint,
}: {
  legend: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; description?: string }[];
  hint?: React.ReactNode;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 block text-sm font-semibold">{legend}</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {options.map((o) => (
          <label
            key={o.value}
            className={cx(
              "flex cursor-pointer gap-2.5 rounded-xl border px-3.5 py-3 text-sm transition-colors",
              value === o.value ? "border-brand bg-brand-tint" : "border-line-strong hover:border-ink/40",
            )}
          >
            <input type="radio" className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]" checked={value === o.value} onChange={() => onChange(o.value)} />
            <span className="min-w-0">
              <span className="block font-semibold">{o.label}</span>
              {o.description ? <span className="mt-0.5 block text-[0.8125rem] text-muted">{o.description}</span> : null}
            </span>
          </label>
        ))}
      </div>
      {hint ? <div className="prose-body mt-1.5 text-sm text-muted">{hint}</div> : null}
    </fieldset>
  );
}

/** Whole numbers typed into a text field: "" becomes null, anything else that is not a number NaN (caught by the checks). */
export function numberOrNull(text: string): number | null {
  return text.trim() === "" ? null : Number(text);
}
