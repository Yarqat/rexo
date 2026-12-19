"use client";

import { AlertTriangle, Check, Info, Loader2, X } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/* -------------------------------- Buttons -------------------------------- */

type Variant = "primary" | "brand" | "outline" | "ghost" | "danger";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-ink text-bg hover:opacity-90",
  brand: "bg-brand text-white hover:bg-brand-deep",
  outline: "border border-line-strong bg-surface hover:bg-blush",
  ghost: "hover:bg-blush",
  // No red in this palette: destructive buttons are dark, and their words say what happens.
  danger: "bg-ink text-bg hover:opacity-90",
};

export function Button({
  variant = "outline",
  busy = false,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        "inline-flex h-10 items-center justify-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function IconButton({
  label,
  shortcut,
  active = false,
  className,
  children,
  type = "button",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; shortcut?: string; active?: boolean }) {
  return (
    <button
      type={type}
      aria-label={label}
      title={shortcut ? `${label} (${shortcut})` : label}
      className={cx(
        "inline-grid size-10 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-blush hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 md:size-9",
        active && "bg-brand-tint text-brand-text",
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/** With `className`, only the spinning icon in that size (the email designer uses it that way, as in the admin panel). */
export function Spinner({ label = "Loading", className }: { label?: string; className?: string }) {
  if (className) return <Loader2 className={cx("animate-spin", className)} aria-label={label} role="status" />;
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-muted">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {label}
    </span>
  );
}

/* --------------------------------- States -------------------------------- */

export function EmptyState({ icon, title, children }: { icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div className="grid place-items-center px-6 py-16 text-center">
      <div className="grid max-w-xs justify-items-center gap-3">
        <span className="grid size-12 place-items-center rounded-2xl bg-brand-tint text-brand-text">{icon}</span>
        <p className="heading text-base">{title}</p>
        {children && <div className="prose-body text-sm text-muted">{children}</div>}
      </div>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="grid place-items-center px-6 py-12 text-center">
      <div className="grid max-w-sm justify-items-center gap-3">
        <span className="grid size-12 place-items-center rounded-2xl bg-sun-tint text-warn">
          <AlertTriangle className="size-5" aria-hidden />
        </span>
        <p className="prose-body text-sm">{message}</p>
        {onRetry && <Button onClick={onRetry}>Try again</Button>}
      </div>
    </div>
  );
}

export function InlineError({ id, children }: { id?: string; children: React.ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="flex items-start gap-1.5 text-sm text-[var(--danger)]">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/* --------------------------------- Avatar -------------------------------- */

/** Soft tint and a readable ink of the same colour; one pair per sender, always the same. */
const TONES = [
  "bg-brand-tint text-brand-ink",
  "bg-violet-tint text-violet-ink",
  "bg-mint-tint text-mint-ink",
  "bg-sun-tint text-sun-ink",
  "bg-sky-tint text-sky-ink",
  "bg-pink-tint text-pink-ink",
  "bg-orange-tint text-orange-ink",
];

export function avatarTone(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.toLowerCase().charCodeAt(i)) >>> 0;
  return TONES[hash % TONES.length]!;
}

export function Avatar({ name, seed, className = "size-8 text-[0.65rem]" }: { name: string; seed: string; className?: string }) {
  const initials =
    name
      .replace(/[^\p{L}\p{N}\s@.]/gu, "")
      .split(/[\s@.]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?";
  return (
    <span aria-hidden className={cx("grid shrink-0 place-items-center rounded-full font-semibold tracking-tight", avatarTone(seed), className)}>
      {initials}
    </span>
  );
}

/* --------------------------------- Dialog -------------------------------- */

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  wide = false,
  fill = false,
  headerExtra,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** `xl` is for editors that need room on both sides (signatures); `lg` for windows with a side list (settings). */
  wide?: boolean | "lg" | "xl";
  /**
   * One fixed height (85dvh at most; the full screen on phones) and a body that
   * does not scroll: the children lay themselves out and scroll a part if they must.
   * Focus starts on the element marked `data-autofocus`, not the first control.
   */
  fill?: boolean;
  /** Shown in the header before the close button, e.g. a status. */
  headerExtra?: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  // The native dialog traps focus, closes on Escape and returns focus to the opener.
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      if (fill) dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open, fill]);

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className={cx(
        "rise m-auto overflow-hidden border border-line bg-surface p-0 shadow-lift",
        fill
          ? "h-dvh max-h-dvh w-full max-w-full rounded-none border-0 sm:h-[min(85dvh,46rem)] sm:max-h-[85dvh] sm:w-[calc(100vw-1.5rem)] sm:rounded-3xl sm:border"
          : "max-h-[92dvh] w-[calc(100vw-1.5rem)] rounded-3xl",
        wide === "xl" ? "sm:max-w-5xl" : wide === "lg" ? "sm:max-w-4xl" : wide ? "sm:max-w-2xl" : "sm:max-w-md",
        !fill && (wide === "xl" ? "max-w-5xl" : wide === "lg" ? "max-w-4xl" : wide ? "max-w-2xl" : "max-w-md"),
      )}
    >
      <div className={cx("flex flex-col", fill ? "h-full" : "max-h-[92dvh]")}>
        <header className="flex items-center gap-3 border-b border-line px-5 py-3.5">
          <h2 id={titleId} className="heading mr-auto text-lg">
            {title}
          </h2>
          {headerExtra}
          <IconButton label="Close" onClick={onClose}>
            <X className="size-4" aria-hidden />
          </IconButton>
        </header>
        {fill ? <div className="flex min-h-0 flex-1">{children}</div> : <div className="pane-scroll px-5 py-4">{children}</div>}
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3.5">{footer}</footer>}
      </div>
    </dialog>
  );
}

export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  danger = false,
  busy = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={danger ? "danger" : "primary"} busy={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="prose-body text-sm text-muted">{children}</div>
    </Modal>
  );
}

/* ---------------------------------- Menu --------------------------------- */

export interface MenuItem {
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** A short detail on the right, such as a time or a shortcut. */
  hint?: string;
}

/** A button that opens a short list of actions. Arrow keys move, Escape closes. */
export function Menu({
  label,
  icon,
  items,
  align = "right",
  buttonClassName,
  heading,
  up = false,
  narrow = false,
}: {
  label: string;
  icon: React.ReactNode;
  items: MenuItem[];
  align?: "left" | "right";
  buttonClassName?: string;
  heading?: string;
  /** Open above the button, for menus at the bottom of the screen. */
  up?: boolean;
  /** For menus inside the folder rail, which is not much wider than the menu itself. */
  narrow?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", outside);
    list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
      root.current?.querySelector<HTMLButtonElement>("button")?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.key === "ArrowDown" ? (index + 1) % buttons.length : (index - 1 + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <IconButton label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)} className={buttonClassName}>
        {icon}
      </IconButton>
      {open && (
        <div
          ref={list}
          role="menu"
          aria-label={label}
          className={cx(
            "rise pane-scroll absolute z-40 max-h-[60dvh] rounded-2xl border border-line bg-surface p-1.5 shadow-lift",
            narrow ? "w-48" : "w-60",
            up ? "bottom-full mb-1" : "top-full mt-1",
            align === "right" ? "right-0" : "left-0",
          )}
        >
          {heading && <p className="label px-2.5 pb-1 pt-1.5 text-[0.65rem] text-muted">{heading}</p>}
          {items.length === 0 && <p className="px-2.5 py-2 text-sm text-muted">Nothing here yet.</p>}
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              className={cx(
                "flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm hover:bg-blush disabled:opacity-40",
                item.danger && "text-[var(--danger)]",
              )}
            >
              {item.icon}
              <span className="truncate">{item.label}</span>
              {item.hint && <span className="ml-auto shrink-0 pl-2 text-xs tabular-nums text-muted">{item.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* --------------------------------- Toasts -------------------------------- */

interface ToastOptions {
  /** One button next to the message, such as "Undo". */
  action?: { label: string; onSelect: () => void };
  durationMs?: number;
}

interface Toast {
  id: number;
  message: string;
  tone: "info" | "error";
  action?: ToastOptions["action"];
}

/** Shows a toast and returns its id, for `useDismissToast`. */
const ToastContext = createContext<(message: string, tone?: Toast["tone"], options?: ToastOptions) => number>(() => 0);
const DismissContext = createContext<(id: number) => void>(() => {});

export function useToast() {
  return useContext(ToastContext);
}

export function useDismissToast() {
  return useContext(DismissContext);
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);
  const push = useCallback(
    (message: string, tone: Toast["tone"] = "info", options: ToastOptions = {}) => {
      const id = nextId.current++;
      setToasts((list) => [...list.slice(-2), { id, message, tone, action: options.action }]);
      // Errors stay longer: they usually say what to do next.
      window.setTimeout(() => dismiss(id), options.durationMs ?? (tone === "error" ? 9000 : 4000));
      return id;
    },
    [dismiss],
  );
  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      <DismissContext.Provider value={dismiss}>{children}</DismissContext.Provider>
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] grid justify-items-center gap-2 px-4 md:bottom-4">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role={toast.tone === "error" ? "alert" : "status"}
            className="slide-up pointer-events-auto flex max-w-md items-start gap-2.5 rounded-2xl bg-ink px-4 py-3 text-sm text-bg shadow-lift"
          >
            {toast.tone === "error" ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-sun" aria-hidden /> : <Check className="mt-0.5 size-4 shrink-0 text-mint" aria-hidden />}
            <span>{toast.message}</span>
            {toast.action && (
              <button
                type="button"
                className="-my-0.5 ml-1 shrink-0 rounded-full px-2 py-0.5 font-semibold underline underline-offset-2 hover:opacity-80"
                onClick={() => {
                  dismiss(toast.id);
                  toast.action?.onSelect();
                }}
              >
                {toast.action.label}
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss"
              className="-mr-1 ml-1 rounded-full p-0.5 opacity-70 hover:opacity-100"
              onClick={() => setToasts((list) => list.filter((t) => t.id !== toast.id))}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/* --------------------------------- Fields -------------------------------- */

export const inputClass =
  "h-10 w-full rounded-xl border border-line-strong bg-surface px-3 text-sm placeholder:text-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25";

export function Field({
  label,
  error,
  hint,
  info,
  children,
}: {
  label: string;
  error?: string;
  hint?: string;
  /** A longer note behind an "i" beside the label. */
  info?: string;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => React.ReactNode;
}) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="grid gap-1.5">
      {info ? (
        <div className="flex items-center gap-1">
          <label htmlFor={id} className="text-sm font-semibold">
            {label}
          </label>
          <InfoTip label={`More about ${label.toLowerCase()}`}>{info}</InfoTip>
        </div>
      ) : (
        <label htmlFor={id} className="text-sm font-semibold">
          {label}
        </label>
      )}
      {children({ id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {hint && !error && (
        <p id={`${id}-hint`} className="text-xs text-muted">
          {hint}
        </p>
      )}
      <InlineError id={`${id}-error`}>{error}</InlineError>
    </div>
  );
}

/**
 * A small "i" that shows a longer note on hover or keyboard focus, for detail
 * that matters to some people but would make its line too long.
 */
export function InfoTip({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  const id = useId();
  return (
    <span className={cx("group relative inline-flex align-middle", className)}>
      <button type="button" aria-label={label} aria-describedby={id} className="grid size-6 place-items-center rounded-full text-muted transition-colors hover:bg-blush hover:text-ink">
        <Info className="size-3.5" aria-hidden />
      </button>
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none invisible absolute left-1/2 top-full z-20 mt-1.5 w-64 -translate-x-1/2 rounded-xl border border-line bg-surface px-3 py-2 text-xs font-normal leading-snug text-ink opacity-0 shadow-lift transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
      >
        {children}
      </span>
    </span>
  );
}

/* --------------------------------- Popover -------------------------------- */

/**
 * A button that opens a small panel beside it (or a sheet at the bottom of
 * a phone screen). Closes on Escape, on a click outside, and when the panel
 * calls `close`. Focus moves into the panel and back to the button.
 */
export function Popover({
  label,
  icon,
  children,
  align = "right",
  up = false,
  width = "w-72",
  buttonClassName,
  trigger,
  open: controlledOpen,
  onOpenChange,
}: {
  label: string;
  icon?: React.ReactNode;
  children: (close: () => void) => React.ReactNode;
  align?: "left" | "right";
  up?: boolean;
  width?: string;
  buttonClassName?: string;
  /** A custom button; receives the props it must spread. */
  trigger?: (props: { "aria-expanded": boolean; "aria-haspopup": "dialog"; onClick: () => void }) => React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = controlledOpen ?? ownOpen;
  const setOpen = useCallback(
    (value: boolean) => {
      setOwnOpen(value);
      onOpenChange?.(value);
    },
    [onOpenChange],
  );
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Focus goes back to the button when the panel closes, unless a click elsewhere closed it.
  const wasOpen = useRef(false);
  const clickedAway = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open && !clickedAway.current) root.current?.querySelector<HTMLButtonElement>("button")?.focus();
    wasOpen.current = open;
    clickedAway.current = false;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: MouseEvent | TouchEvent) => {
      if (!root.current?.contains(e.target as Node)) {
        clickedAway.current = true;
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("touchstart", outside);
    panel.current?.querySelector<HTMLElement>("[data-autofocus], button:not(:disabled), input")?.focus();
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("touchstart", outside);
    };
  }, [open, setOpen]);

  const close = useCallback(() => setOpen(false), [setOpen]);

  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          e.preventDefault();
          close();
        }
      }}
    >
      {trigger ? (
        trigger({ "aria-expanded": open, "aria-haspopup": "dialog", onClick: () => setOpen(!open) })
      ) : (
        <IconButton label={label} aria-haspopup="dialog" aria-expanded={open} active={open} onClick={() => setOpen(!open)} className={buttonClassName}>
          {icon}
        </IconButton>
      )}
      {open && (
        <>
          <div className="fade-in fixed inset-0 z-40 bg-[#0a0f1a]/30 md:hidden" aria-hidden onClick={() => setOpen(false)} />
          <div
            ref={panel}
            role="dialog"
            aria-labelledby={titleId}
            className={cx(
              "z-50 border border-line bg-surface p-2 shadow-lift",
              // A sheet on a phone, a floating panel elsewhere.
              "slide-up max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:max-h-[80dvh] max-md:overflow-y-auto max-md:rounded-t-3xl max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))]",
              "md:rise md:absolute md:rounded-2xl",
              width,
              "max-md:w-auto",
              up ? "md:bottom-full md:mb-1.5" : "md:top-full md:mt-1.5",
              align === "right" ? "md:right-0" : "md:left-0",
            )}
          >
            <span id={titleId} className="sr-only">
              {label}
            </span>
            {children(close)}
          </div>
        </>
      )}
    </div>
  );
}

/** A keyboard key, as shown in hints. */
export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return <kbd className={cx("inline-grid min-w-5 place-items-center rounded-md border border-line-strong bg-surface px-1 font-mono text-[0.68rem] leading-[1.15rem] text-muted", className)}>{children}</kbd>;
}

/** The modifier key for shortcuts on this computer: ⌘ on a Mac, Ctrl elsewhere. */
export function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

export function ModKey({ className }: { className?: string }) {
  return <Kbd className={className}>{isMac() ? "⌘" : "Ctrl"}</Kbd>;
}
