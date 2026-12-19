"use client";

import { Braces, Check } from "lucide-react";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { cx } from "../../ui";
import { Ctx } from "./canvas";
import { safeUrl } from "./email-design";

/** Compact controls for the designer's side panel, in the admin's visual language. */

const INPUT =
  "h-9 w-full min-w-0 rounded-lg border border-line-strong bg-surface px-2.5 text-sm text-ink placeholder:text-muted/70 transition-colors hover:border-ink/40 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20";

export function Field({ label, hint, error, children, htmlFor, aside }: { label: string; hint?: React.ReactNode; error?: string; children: React.ReactNode; htmlFor?: string; aside?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between gap-2">
        <label htmlFor={htmlFor} className="text-[0.8125rem] font-semibold text-ink">
          {label}
        </label>
        {aside}
      </div>
      {children}
      {error ? (
        <p className="mt-1 text-xs text-warn" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1 text-xs text-muted">{hint}</p>
      ) : null}
    </div>
  );
}

export function Section({ title, children, className }: { title?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cx("flex flex-col gap-3.5 border-t border-line px-4 py-4 first:border-t-0", className)}>
      {title ? <h3 className="text-[0.6875rem] font-semibold uppercase tracking-wide text-muted">{title}</h3> : null}
      {children}
    </section>
  );
}

// --- merge fields ----------------------------------------------------------------

export const MERGE_FIELDS: { tag: string; label: string }[] = [
  { tag: "{{ first_name | there }}", label: "First name, or “there”" },
  { tag: "{{ name }}", label: "Full name" },
  { tag: "{{ email }}", label: "Email address" },
  { tag: "{{ list_name }}", label: "List name" },
];

/** A small menu that inserts a merge field. Keeps focus where the text is. Not shown for automatic replies, which have no merge fields. */
export function MergeFieldMenu({ onInsert, compact = false }: { onInsert: (tag: string) => void; compact?: boolean }) {
  const reply = useContext(Ctx)?.kind === "reply";
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  const pick = (tag: string) => {
    onInsert(tag);
    setOpen(false);
    setCustom("");
  };
  const customName = custom.trim().replace(/\s+/g, "_");
  const customOk = /^[a-zA-Z_][a-zA-Z0-9_.-]{0,63}$/.test(customName);
  if (reply) return null;
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        // Keep the text field's selection: insertion happens where the caret was.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={menuId}
        title="Insert a merge field"
        className={cx(
          "inline-flex items-center gap-1 rounded-md text-xs font-semibold text-brand-text hover:bg-brand-tint",
          compact ? "h-7 px-1.5" : "h-7 px-2",
        )}
      >
        <Braces className="size-3.5" aria-hidden />
        {compact ? <span className="sr-only">Insert a merge field</span> : "Merge field"}
      </button>
      {open ? (
        <div id={menuId} className="absolute right-0 z-30 mt-1 w-64 rounded-xl border border-line bg-surface p-1.5 shadow-lift" onMouseDown={(e) => e.preventDefault()}>
          {MERGE_FIELDS.map((f) => (
            <button
              key={f.tag}
              type="button"
              onClick={() => pick(f.tag)}
              className="flex w-full flex-col items-start rounded-lg px-2.5 py-1.5 text-left hover:bg-blush"
            >
              <span className="text-sm">{f.label}</span>
              <code className="text-[0.6875rem] text-muted">{f.tag}</code>
            </button>
          ))}
          <div className="mt-1 border-t border-line px-1 pt-2">
            <p className="mb-1 px-1 text-xs text-muted">A column from your import</p>
            <div className="flex gap-1.5">
              <input
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                onMouseDown={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (customOk) pick(`{{ ${customName} }}`);
                  }
                }}
                placeholder="company"
                aria-label="Column name"
                className={cx(INPUT, "h-8")}
              />
              <button
                type="button"
                disabled={!customOk}
                onClick={() => pick(`{{ ${customName} }}`)}
                className="grid size-8 shrink-0 place-items-center rounded-lg bg-ink text-bg disabled:opacity-40"
                aria-label="Insert"
              >
                <Check className="size-4" aria-hidden />
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Inserts text at the caret of an input or textarea, then puts the caret after it. */
function insertAtCaret(element: HTMLInputElement | HTMLTextAreaElement | null, value: string, text: string, onChange: (v: string) => void) {
  if (!element) return onChange(value + text);
  const start = element.selectionStart ?? value.length;
  const end = element.selectionEnd ?? value.length;
  onChange(value.slice(0, start) + text + value.slice(end));
  requestAnimationFrame(() => {
    element.focus();
    element.setSelectionRange(start + text.length, start + text.length);
  });
}

export function TextInput({
  label,
  value,
  onChange,
  hint,
  error,
  placeholder,
  merge = false,
  multiline = false,
  rows = 3,
  mono = false,
  inputMode,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: React.ReactNode;
  error?: string;
  placeholder?: string;
  merge?: boolean;
  multiline?: boolean;
  rows?: number;
  mono?: boolean;
  inputMode?: React.HTMLAttributes<HTMLInputElement>["inputMode"];
}) {
  const id = useId();
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const aside = merge ? <MergeFieldMenu onInsert={(tag) => insertAtCaret(ref.current, value, tag, onChange)} /> : null;
  return (
    <Field label={label} hint={hint} error={error} htmlFor={id} aside={aside}>
      {multiline ? (
        <textarea
          ref={ref}
          id={id}
          rows={rows}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          spellCheck={!mono}
          className={cx(INPUT, "h-auto py-2 leading-relaxed", mono && "font-mono text-[0.8125rem]")}
        />
      ) : (
        <input
          ref={ref}
          id={id}
          value={value}
          placeholder={placeholder}
          inputMode={inputMode}
          onChange={(e) => onChange(e.target.value)}
          className={cx(INPUT, mono && "font-mono text-[0.8125rem]")}
        />
      )}
    </Field>
  );
}

/** A link address, checked as it is typed: http(s), mailto:, tel: or a merge field. */
export function UrlInput({ label, value, onChange, hint, placeholder = "https://" }: { label: string; value: string; onChange: (value: string) => void; hint?: string; placeholder?: string }) {
  const trimmed = value.trim();
  const problem =
    trimmed && !safeUrl(trimmed)
      ? /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(trimmed)
        ? `Add https:// at the start: https://${trimmed}`
        : "Use a full address starting with https://, or mailto: or tel:."
      : undefined;
  return (
    <TextInput
      label={label}
      value={value}
      onChange={(v) => onChange(v.replace(/^\s+/, ""))}
      placeholder={placeholder}
      inputMode="url"
      error={problem}
      hint={hint}
      merge
      mono
    />
  );
}

export function SelectInput<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (value: T) => void; options: { value: T; label: string }[] }) {
  const id = useId();
  return (
    <Field label={label} htmlFor={id}>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)} className={cx(INPUT, "pr-8")}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** A slider with its value beside it. */
export function RangeInput({ label, value, onChange, min, max, step = 1, unit = "px" }: { label: string; value: number; onChange: (value: number) => void; min: number; max: number; step?: number; unit?: string }) {
  const id = useId();
  return (
    <Field
      label={label}
      htmlFor={id}
      aside={
        <span className="text-xs tabular-nums text-muted">
          {value}
          {unit}
        </span>
      }
    >
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-9 w-full cursor-pointer accent-[var(--brand)]"
      />
    </Field>
  );
}

/** A colour: swatch picker plus the hex value. `allowDefault` adds a way back to "use the default". */
export function ColorInput({ label, value, onChange, fallback, allowDefault = false, defaultLabel = "Default" }: { label: string; value: string; onChange: (value: string) => void; fallback: string; allowDefault?: boolean; defaultLabel?: string }) {
  const id = useId();
  const shown = value || fallback;
  // What is being typed, until it is a whole colour (or the field is left).
  const [draft, setDraft] = useState<{ base: string; text: string } | null>(null);
  const text = draft && draft.base === shown ? draft.text : shown;
  const setText = (next: string | null) => setDraft(next === null ? null : { base: shown, text: next });
  return (
    <Field
      label={label}
      htmlFor={id}
      aside={
        allowDefault && value ? (
          <button type="button" onClick={() => onChange("")} className="text-xs font-semibold text-brand-text hover:underline">
            Use {defaultLabel.toLowerCase()}
          </button>
        ) : allowDefault ? (
          <span className="text-xs text-muted">{defaultLabel}</span>
        ) : null
      }
    >
      <div className="flex h-9 items-center gap-2 rounded-lg border border-line-strong bg-surface pl-1 pr-2 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20">
        <span className="relative size-7 shrink-0 overflow-hidden rounded-md border border-line" style={{ backgroundColor: shown }}>
          <input
            type="color"
            value={shown}
            onChange={(e) => onChange(e.target.value)}
            aria-label={`${label}: pick a colour`}
            className="absolute inset-0 size-full cursor-pointer opacity-0"
          />
        </span>
        <input
          id={id}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) onChange(e.target.value.toLowerCase());
          }}
          onBlur={() => setText(null)}
          spellCheck={false}
          className="h-full min-w-0 flex-1 bg-transparent font-mono text-[0.8125rem] uppercase outline-none"
        />
      </div>
    </Field>
  );
}

/** A row of exclusive choices, such as alignment. */
export function Segmented<T extends string | number>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; icon?: React.ComponentType<{ className?: string }> }[];
}) {
  const id = useId();
  return (
    <Field label={label}>
      <div role="radiogroup" aria-labelledby={id} className="flex rounded-lg border border-line-strong bg-blush p-0.5">
        <span id={id} className="sr-only">
          {label}
        </span>
        {options.map((o) => {
          const active = o.value === value;
          const Icon = o.icon;
          return (
            <button
              key={String(o.value)}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={o.label}
              title={o.label}
              onClick={() => onChange(o.value)}
              className={cx(
                "flex h-8 flex-1 items-center justify-center gap-1.5 rounded-md text-[0.8125rem] font-semibold transition-colors",
                active ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink",
              )}
            >
              {Icon ? <Icon className="size-4" aria-hidden /> : o.label}
            </button>
          );
        })}
      </div>
    </Field>
  );
}

export function Toggle({ label, checked, onChange, description }: { label: string; checked: boolean; onChange: (checked: boolean) => void; description?: string }) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p id={id} className="text-[0.8125rem] font-semibold">
          {label}
        </p>
        {description ? <p className="mt-0.5 text-xs text-muted">{description}</p> : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={id}
        onClick={() => onChange(!checked)}
        className={cx("relative mt-0.5 h-6 w-10 shrink-0 rounded-full transition-colors", checked ? "bg-brand" : "bg-line-strong")}
      >
        <span className={cx("absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow-sm transition-transform", checked && "translate-x-4")} />
      </button>
    </div>
  );
}
