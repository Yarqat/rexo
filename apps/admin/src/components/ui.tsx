"use client";

import Link from "next/link";
import { Check, Copy, Eye, EyeOff, Info, Loader2, Wand2, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { cx } from "@/lib/cx";
import { generatePassword } from "@/lib/validate";

export { cx };

export function Logo({ compact = false, className = "" }: { compact?: boolean; className?: string }) {
  return (
    <span className={cx("inline-flex items-center gap-2", className)}>
      <svg viewBox="0 0 64 64" className="size-7 shrink-0" aria-hidden>
        <rect width="64" height="64" rx="16" fill="var(--brand)" />
        <path d="M13 21h38v24a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3z" fill="#fff" />
        <path d="m13 21 19 15 19-15" fill="none" stroke="var(--brand)" strokeWidth="4" strokeLinejoin="round" />
      </svg>
      {!compact && (
        <span className="heading text-[1.1rem]">
          Rexo<span className="text-brand-text">.email</span>
        </span>
      )}
    </span>
  );
}

export function Spinner({ className = "size-4" }: { className?: string }) {
  return <Loader2 className={cx("animate-spin", className)} aria-hidden />;
}

/* Buttons */

export type ButtonVariant = "ink" | "outline" | "ghost" | "danger" | "danger-outline";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  ink: "bg-ink text-bg hover:bg-brand hover:text-white",
  outline: "border border-line-strong bg-surface text-ink hover:border-ink",
  ghost: "text-ink hover:bg-blush",
  danger: "bg-danger text-bg hover:opacity-90",
  "danger-outline": "border border-danger/40 bg-surface text-danger hover:bg-danger-tint",
};

const BUTTON_SIZES = { md: "h-10 px-4 text-sm", sm: "h-9 px-3.5 text-[0.8125rem]", lg: "h-12 px-6 text-[0.95rem]" };

/** The button look, for the rare link that cannot be a LinkButton (one outside the panel). */
export function buttonClass(variant: ButtonVariant, size: keyof typeof BUTTON_SIZES, className?: string) {
  return cx(
    "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full font-semibold transition-colors duration-200",
    "disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
    BUTTON_SIZES[size],
    BUTTON_VARIANTS[variant],
    className,
  );
}

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: keyof typeof BUTTON_SIZES;
  icon?: LucideIcon;
  /** Shows a spinner and blocks further presses while a request is running. */
  busy?: boolean;
};

export function Button({ variant = "ink", size = "md", icon: Icon, busy, children, className, disabled, type, ...rest }: ButtonProps) {
  return (
    <button
      type={type ?? "button"}
      className={buttonClass(variant, size, className)}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <Spinner /> : Icon ? <Icon className="size-4" aria-hidden /> : null}
      {children}
    </button>
  );
}

export function LinkButton({
  href,
  variant = "ink",
  size = "md",
  icon: Icon,
  children,
  className,
}: {
  href: string;
  variant?: ButtonVariant;
  size?: keyof typeof BUTTON_SIZES;
  icon?: LucideIcon;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Link href={href} className={buttonClass(variant, size, className)}>
      {Icon ? <Icon className="size-4" aria-hidden /> : null}
      {children}
    </Link>
  );
}

/** A square button that shows only an icon. `label` is what screen readers and the tooltip say. */
export function IconButton({
  icon: Icon,
  label,
  tone = "default",
  busy,
  className,
  ...rest
}: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  icon: LucideIcon;
  label: string;
  tone?: "default" | "danger";
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={rest.disabled || busy}
      className={cx(
        "grid size-9 shrink-0 place-items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        tone === "danger" ? "text-danger hover:bg-danger-tint" : "text-muted hover:bg-blush hover:text-ink",
        className,
      )}
      {...rest}
    >
      {busy ? <Spinner /> : <Icon className="size-[18px]" aria-hidden />}
    </button>
  );
}

/* Surfaces */

export function Card({ children, className = "", as: Tag = "div" }: { children: React.ReactNode; className?: string; as?: "div" | "section" | "li" }) {
  return <Tag className={cx("rounded-2xl border border-line bg-surface", className)}>{children}</Tag>;
}

export function CardHeader({ title, description, actions }: { title: string; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 border-b border-line px-5 py-4">
      <div className="min-w-0">
        <h2 className="heading text-base">{title}</h2>
        {description ? <p className="prose-body mt-1 text-sm text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export type Tone = "neutral" | "brand" | "pass" | "warn" | "danger" | "violet" | "mint" | "sky" | "sun" | "pink";

const TONES: Record<Tone, string> = {
  neutral: "bg-blush text-muted",
  brand: "bg-brand-tint text-brand-text",
  pass: "bg-pass-tint text-pass",
  warn: "bg-warn-tint text-warn",
  danger: "bg-danger-tint text-danger",
  violet: "bg-violet-tint text-violet",
  mint: "bg-mint-tint text-mint",
  sky: "bg-sky-tint text-sky",
  sun: "bg-sun-tint text-warn",
  pink: "bg-pink-tint text-pink",
};

/** A small status label. Always pairs colour with words, and an icon where it helps. */
export function Badge({ tone = "neutral", icon: Icon, children, className }: { tone?: Tone; icon?: LucideIcon; children: React.ReactNode; className?: string }) {
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold", TONES[tone], className)}>
      {Icon ? <Icon className="size-3.5" aria-hidden /> : null}
      {children}
    </span>
  );
}

export function IconTile({ icon: Icon, tone = "brand", className }: { icon: LucideIcon; tone?: Tone; className?: string }) {
  return (
    <span className={cx("grid size-10 shrink-0 place-items-center rounded-xl", TONES[tone], className)} aria-hidden>
      <Icon className="size-5" />
    </span>
  );
}

export function PageHeader({
  title,
  description,
  icon,
  tone = "brand",
  actions,
  back,
  badge,
}: {
  title: string;
  /** Shown beside the title, e.g. a status. */
  badge?: React.ReactNode;
  description?: React.ReactNode;
  icon?: LucideIcon;
  tone?: Tone;
  actions?: React.ReactNode;
  back?: { href: string; label: string };
}) {
  return (
    <header className="mb-6">
      {/* React moves this into <head>; client pages cannot export metadata. */}
      <title>{`${title} | Rexo.email admin`}</title>
      {back ? (
        <Link href={back.href} className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-ink">
          <span aria-hidden>←</span> {back.label}
        </Link>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 items-start gap-3.5">
          {icon ? <IconTile icon={icon} tone={tone} className="mt-0.5" /> : null}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <h1 className="heading break-all text-2xl sm:text-[1.75rem]">{title}</h1>
              {badge}
            </div>
            {description ? <p className="prose-body mt-1.5 max-w-[62ch] text-[0.95rem] text-muted">{description}</p> : null}
          </div>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </header>
  );
}

/** A banner inside a page or form: an error, a warning, or a note. */
export function Notice({ tone = "brand", icon: Icon, title, children, className }: { tone?: Tone; icon?: LucideIcon; title?: string; children?: React.ReactNode; className?: string }) {
  return (
    <div className={cx("flex gap-3 rounded-xl border border-line px-4 py-3 text-sm", TONES[tone], className)} role={tone === "danger" ? "alert" : undefined}>
      {Icon ? <Icon className="mt-0.5 size-4 shrink-0" aria-hidden /> : null}
      <div className="prose-body min-w-0">
        {title ? <p className="font-semibold">{title}</p> : null}
        {children ? <div className={cx("text-ink/85", title && "mt-0.5")}>{children}</div> : null}
      </div>
    </div>
  );
}

/* Form controls */

const CONTROL =
  "h-11 w-full min-w-0 rounded-xl border bg-surface px-3.5 text-base text-ink placeholder:text-muted/70 transition-colors sm:text-[0.95rem] disabled:cursor-not-allowed disabled:bg-blush disabled:text-muted";

function controlBorder(error?: string) {
  return error ? "border-danger" : "border-line-strong hover:border-ink/40";
}

function FieldFrame({
  id,
  label,
  hint,
  error,
  optional,
  children,
}: {
  id: string;
  label: string;
  hint?: React.ReactNode;
  error?: string;
  optional?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold">
        {label}
        {optional ? <span className="ml-1.5 font-normal text-muted">optional</span> : null}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-sm text-danger" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="prose-body mt-1.5 text-sm text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function describedBy(id: string, error?: string, hint?: React.ReactNode) {
  return error ? `${id}-error` : hint ? `${id}-hint` : undefined;
}

type TextFieldProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value" | "id"> & {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: React.ReactNode;
  error?: string;
  optional?: boolean;
  /** Fixed text shown inside the right edge, such as "@example.org" or "MB". */
  suffix?: string;
  mono?: boolean;
};

export function TextField({ label, value, onChange, hint, error, optional, suffix, mono, className, ...rest }: TextFieldProps) {
  const id = useId();
  const input = (
    <input
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-invalid={error ? true : undefined}
      aria-describedby={describedBy(id, error, hint)}
      className={cx(
        suffix ? "field-in-group h-full w-full min-w-0 bg-transparent px-3.5 text-base outline-none placeholder:text-muted/70 sm:text-[0.95rem]" : cx(CONTROL, controlBorder(error)),
        mono && "font-mono",
        !suffix && className,
      )}
      {...rest}
    />
  );
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error} optional={optional}>
      {suffix ? (
        <div
          className={cx(
            "field-group flex h-11 items-center overflow-hidden rounded-xl border bg-surface transition-[box-shadow,border-color]",
            controlBorder(error),
            className,
          )}
        >
          {input}
          <span className="max-w-[55%] shrink-0 truncate border-l border-line bg-blush px-3 py-2.5 text-sm text-muted">{suffix}</span>
        </div>
      ) : (
        input
      )}
    </FieldFrame>
  );
}

export function PasswordField({
  label,
  value,
  onChange,
  hint,
  error,
  autoComplete,
  canGenerate = false,
  ...rest
}: Omit<TextFieldProps, "type" | "suffix" | "mono"> & { canGenerate?: boolean }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error}>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <input
            id={id}
            type={shown ? "text" : "password"}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            autoComplete={autoComplete ?? "new-password"}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy(id, error, hint)}
            className={cx(CONTROL, controlBorder(error), "pr-11", shown && "font-mono")}
            {...rest}
          />
          <button
            type="button"
            onClick={() => setShown((s) => !s)}
            aria-label={shown ? "Hide password" : "Show password"}
            aria-pressed={shown}
            className="absolute right-1 top-1 grid size-9 place-items-center rounded-lg text-muted hover:text-ink"
          >
            {shown ? <EyeOff className="size-[18px]" aria-hidden /> : <Eye className="size-[18px]" aria-hidden />}
          </button>
        </div>
        {canGenerate ? (
          <Button
            variant="outline"
            icon={Wand2}
            className="h-11"
            onClick={() => {
              onChange(generatePassword());
              setShown(true);
            }}
          >
            <span className="max-sm:sr-only">Suggest</span>
          </Button>
        ) : null}
      </div>
    </FieldFrame>
  );
}

export function SelectField({
  label,
  value,
  onChange,
  options,
  hint,
  error,
  placeholder,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  hint?: React.ReactNode;
  error?: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error}>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        className={cx(CONTROL, controlBorder(error), "pr-9")}
      >
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </FieldFrame>
  );
}

export function TextAreaField({
  label,
  value,
  onChange,
  hint,
  error,
  rows = 3,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: React.ReactNode;
  error?: string;
  rows?: number;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error}>
      <textarea
        id={id}
        rows={rows}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        className={cx(CONTROL, controlBorder(error), "h-auto py-2.5 leading-relaxed")}
      />
    </FieldFrame>
  );
}

/**
 * A small "i" that shows a longer note on hover or keyboard focus. For detail
 * that matters to some people but would make the line it sits on too long.
 */
export function InfoTip({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  const id = useId();
  return (
    <span className={cx("group relative inline-flex align-middle", className)}>
      <button
        type="button"
        aria-label={label}
        aria-describedby={id}
        className="grid size-6 place-items-center rounded-full text-muted transition-colors hover:bg-blush hover:text-ink"
      >
        <Info className="size-3.5" aria-hidden />
      </button>
      <span
        id={id}
        role="tooltip"
        className={cx(
          "pointer-events-none invisible absolute left-1/2 top-full z-10 mt-1.5 w-64 -translate-x-1/2 rounded-xl border border-line bg-surface px-3 py-2",
          "text-[0.8125rem] font-normal leading-snug text-ink opacity-0 shadow-lift transition-opacity",
          "group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100",
        )}
      >
        {children}
      </span>
    </span>
  );
}

/** An on/off control with its explanation. Announces itself as a switch. */
export function Switch({
  label,
  description,
  info,
  checked,
  onChange,
  disabled,
  busy,
}: {
  label: string;
  description?: string;
  /** A longer note behind an "i" beside the label. */
  info?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="flex items-center gap-1 text-sm font-semibold">
          <span id={`${id}-label`}>{label}</span>
          {info ? <InfoTip label={`More about ${label.toLowerCase()}`}>{info}</InfoTip> : null}
        </p>
        {description ? (
          <p id={`${id}-description`} className="prose-body mt-0.5 text-sm text-muted">
            {description}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={description ? `${id}-description` : undefined}
        disabled={disabled || busy}
        onClick={() => onChange(!checked)}
        className={cx(
          "relative mt-0.5 h-7 w-12 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60",
          checked ? "bg-pass" : "bg-line-strong",
        )}
      >
        <span
          className={cx(
            "absolute left-1 top-1 grid size-5 place-items-center rounded-full bg-white shadow-sm transition-transform",
            checked && "translate-x-5",
          )}
        >
          {busy ? <Spinner className="size-3 text-[#0f1626]" /> : null}
        </span>
      </button>
    </div>
  );
}

/** Shows an API error above a form. Field-level messages are shown by the fields themselves. */
export function FormError({ error, known = [] }: { error?: { message: string; fields: Record<string, string> }; known?: string[] }) {
  if (!error) return null;
  // Field errors with no matching input on this form still need to be seen.
  const stray = Object.entries(error.fields).filter(([field]) => !known.includes(field));
  return (
    <Notice tone="danger" title={error.message}>
      {stray.length > 0 ? (
        <ul className="list-disc pl-4">
          {stray.map(([field, message]) => (
            <li key={field}>{message}</li>
          ))}
        </ul>
      ) : null}
    </Notice>
  );
}

/* Copying */

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older browsers and plain-http pages have no clipboard API.
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

export function CopyButton({ value, label, className }: { value: string; label: string; className?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return (
    <button
      type="button"
      onClick={async () => {
        const ok = await copyText(value);
        setState(ok ? "copied" : "failed");
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setState("idle"), 2000);
      }}
      aria-label={label}
      className={cx(
        "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 text-xs font-semibold text-ink transition-colors hover:border-ink",
        className,
      )}
    >
      {state === "copied" ? <Check className="size-3.5 text-pass" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Select and copy by hand" : "Copy"}</span>
    </button>
  );
}

/** A value meant to be copied exactly, such as a DNS record or a token. */
export function CopyValue({
  label,
  value,
  copyLabel,
  copy,
}: {
  label: string;
  value: string;
  copyLabel?: string;
  /** What lands on the clipboard, when it differs from what is shown (e.g. without spacing). */
  copy?: string;
}) {
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center justify-between gap-3">
        <span className="label text-[0.6875rem] text-muted">{label}</span>
        <CopyButton value={copy ?? value} label={copyLabel ?? `Copy ${label.toLowerCase()}`} />
      </div>
      <code className="block max-h-40 overflow-y-auto break-all rounded-xl border border-line bg-blush px-3 py-2.5 font-mono text-[0.8125rem] leading-relaxed">
        {value}
      </code>
    </div>
  );
}

/** A thin usage bar with its numbers written out beside it. */
export function Meter({ percent, tone = "brand", label }: { percent: number; tone?: "brand" | "warn" | "danger"; label: string }) {
  const fill = tone === "danger" ? "bg-danger" : tone === "warn" ? "bg-warn" : "bg-brand";
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="h-1.5 w-full overflow-hidden rounded-full bg-line"
    >
      <div className={cx("h-full rounded-full", fill)} style={{ width: `${Math.max(percent, percent > 0 ? 3 : 0)}%` }} />
    </div>
  );
}

export function DefinitionList({ items }: { items: { term: string; value: React.ReactNode }[] }) {
  return (
    <dl className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
      {items.map((item) => (
        <div key={item.term} className="min-w-0">
          <dt className="label text-[0.6875rem] text-muted">{item.term}</dt>
          <dd className="mt-1 break-words text-[0.95rem]">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
