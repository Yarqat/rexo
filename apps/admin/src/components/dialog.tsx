"use client";

import { AlertTriangle, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { ApiError } from "@/lib/api/client";
import { toApiError } from "@/lib/api/client";
import { Button, FormError, TextField, cx } from "./ui";

/**
 * A modal window built on the browser's own <dialog>, which traps focus,
 * closes on Escape and returns focus to the button that opened it.
 */
export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
  busy = false,
  badge,
  actions,
  fill = false,
  focusField = true,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: React.ReactNode;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  /** While true the window cannot be dismissed, so a request is not lost halfway. */
  busy?: boolean;
  /** Shown beside the title, e.g. a status. */
  badge?: React.ReactNode;
  /** Shown in the header, before the close button. */
  actions?: React.ReactNode;
  /**
   * The window keeps one height and the body does not scroll: the children lay
   * themselves out (and scroll a part of themselves if they must). Full height on phones.
   */
  fill?: boolean;
  /**
   * Start in the first field. Turn off for windows that open on information
   * rather than a form: focus then goes to `[data-autofocus]`, or the window itself.
   */
  focusField?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // Start in the first field when there is one, rather than on the close button.
      // Failing that, on the control marked as the safe default (Cancel in a confirmation).
      const target =
        (focusField ? dialog.querySelector<HTMLElement>("[data-dialog-body] :is(input, select, textarea):not(:disabled)") : null) ??
        dialog.querySelector<HTMLElement>("[data-autofocus]") ??
        (focusField ? null : panelRef.current);
      target?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open, focusField]);

  const width = size === "sm" ? "sm:max-w-md" : size === "lg" ? "sm:max-w-2xl" : size === "xl" ? "sm:max-w-4xl" : "sm:max-w-lg";

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        // A click on the dimmed area lands on the dialog element itself.
        if (event.target === ref.current && !busy) onClose();
      }}
      className={cx(
        "m-auto w-full max-w-full bg-transparent p-0 text-ink max-sm:mb-0 sm:p-4",
        fill && "max-sm:mt-0 max-sm:h-dvh max-sm:max-h-dvh",
        "open:animate-rise",
        width,
      )}
    >
      {open ? (
        <div
          ref={panelRef}
          tabIndex={-1}
          className={cx(
            "flex flex-col border border-line bg-surface shadow-lift outline-none sm:rounded-3xl",
            fill ? "h-dvh max-sm:border-0 sm:h-[min(85dvh,40rem)]" : "max-h-[92dvh] rounded-t-3xl sm:max-h-[88dvh]",
          )}
        >
          <div className={cx("flex items-start justify-between gap-4 px-5 pt-5 sm:px-6", fill ? "border-b border-line pb-4" : "pb-1")}>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <h2 id={titleId} className="heading min-w-0 break-words text-lg">
                  {title}
                </h2>
                {badge}
              </div>
              {description ? <div className="prose-body mt-1 text-sm text-muted">{description}</div> : null}
            </div>
            <div className="-mr-1.5 -mt-1 flex shrink-0 items-center gap-1.5">
              {actions}
              <button
                type="button"
                onClick={onClose}
                disabled={busy}
                aria-label="Close"
                className="grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-blush hover:text-ink disabled:opacity-50"
              >
                <X className="size-[18px]" aria-hidden />
              </button>
            </div>
          </div>
          <div data-dialog-body className={cx("min-h-0 flex-1", fill ? "flex flex-col" : "overflow-y-auto px-5 py-4 sm:px-6")}>
            {children}
          </div>
          {footer ? (
            <div className="flex flex-wrap-reverse justify-end gap-2 border-t border-line px-5 py-4 sm:px-6">{footer}</div>
          ) : null}
        </div>
      ) : null}
    </dialog>
  );
}

/** A dialog whose body is a form: Enter submits, the footer holds Cancel and the main action. */
export function FormDialog({
  open,
  onClose,
  onSubmit,
  title,
  description,
  submitLabel,
  busy,
  children,
  size,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: () => void;
  title: string;
  description?: React.ReactNode;
  submitLabel: string;
  busy?: boolean;
  children: React.ReactNode;
  size?: "sm" | "md" | "lg";
}) {
  const formId = useId();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      busy={busy}
      size={size}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} busy={busy}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit();
        }}
      >
        {children}
      </form>
    </Dialog>
  );
}

/**
 * Asks before something destructive. The title and body name the exact
 * thing affected; for the most serious actions the person must type its name.
 */
export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  children,
  confirmLabel,
  danger = true,
  typeToConfirm,
}: {
  open: boolean;
  onClose: () => void;
  /** Throw (or reject) to keep the dialog open and show the error. */
  onConfirm: () => Promise<void>;
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** When set, the confirm button stays off until this exact text is typed. */
  typeToConfirm?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | undefined>();
  const [typed, setTyped] = useState("");
  const matches = !typeToConfirm || typed.trim().toLowerCase() === typeToConfirm.toLowerCase();

  // Clear what was typed and any old error so the next opening starts clean.
  const close = () => {
    setTyped("");
    setError(undefined);
    onClose();
  };

  const confirm = async () => {
    if (!matches || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onConfirm();
      setBusy(false);
      close();
    } catch (caught) {
      setError(toApiError(caught));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      busy={busy}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy} data-autofocus>
            Cancel
          </Button>
          <Button variant={danger ? "danger" : "ink"} onClick={confirm} busy={busy} disabled={!matches}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void confirm();
        }}
      >
        <div className="flex gap-3">
          {danger ? (
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-danger-tint text-danger" aria-hidden>
              <AlertTriangle className="size-[18px]" />
            </span>
          ) : null}
          <div className="prose-body min-w-0 break-words text-[0.95rem] text-ink/85 [&_strong]:font-semibold [&_strong]:text-ink">
            {children}
          </div>
        </div>
        {typeToConfirm ? (
          <TextField
            label={`Type ${typeToConfirm} to confirm`}
            value={typed}
            onChange={setTyped}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        ) : null}
        <FormError error={error} />
      </form>
    </Dialog>
  );
}
