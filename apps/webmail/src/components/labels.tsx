"use client";

import { Check, Plus, Search, Tag } from "lucide-react";
import { useState } from "react";
import { ApiError, messageOf } from "@/lib/client/api";
import { createLabel, deleteLabel, updateLabel } from "@/lib/client/mail-api";
import { LABEL_COLOR_NAMES, LABEL_COLORS, type Label } from "@/lib/client/mail-types";
import type { LabelColor } from "@/lib/shared/types";
import { Button, cx, Field, InlineError, inputClass, Modal, Popover, useToast } from "./ui";

/** Tint, ink and dot classes for each label colour. Written out in full so Tailwind keeps them. */
export const LABEL_TONE: Record<LabelColor, { pill: string; dot: string; ring: string }> = {
  blue: { pill: "bg-brand-tint text-brand-ink", dot: "bg-brand", ring: "ring-brand" },
  violet: { pill: "bg-violet-tint text-violet-ink", dot: "bg-violet", ring: "ring-violet" },
  mint: { pill: "bg-mint-tint text-mint-ink", dot: "bg-mint", ring: "ring-mint" },
  sun: { pill: "bg-sun-tint text-sun-ink", dot: "bg-sun", ring: "ring-sun" },
  sky: { pill: "bg-sky-tint text-sky-ink", dot: "bg-sky", ring: "ring-sky" },
  pink: { pill: "bg-pink-tint text-pink-ink", dot: "bg-pink", ring: "ring-pink" },
  orange: { pill: "bg-orange-tint text-orange-ink", dot: "bg-orange", ring: "ring-orange" },
  slate: { pill: "bg-slate-tint text-slate-ink", dot: "bg-slate", ring: "ring-slate" },
};

/** The most labels a mailbox can hold: the mail store keeps a limited number of keywords per folder. */
export const MAX_LABELS = 20;

export function LabelPill({ label, className }: { label: Label; className?: string }) {
  return (
    <span className={cx("inline-flex h-5 max-w-36 shrink-0 items-center rounded-full px-2 text-[0.7rem] font-medium leading-none", LABEL_TONE[label.color].pill, className)}>
      <span className="truncate">{label.name}</span>
    </span>
  );
}

export function LabelDot({ color, className }: { color: LabelColor; className?: string }) {
  return <span aria-hidden className={cx("inline-block size-2.5 shrink-0 rounded-full", LABEL_TONE[color].dot, className)} />;
}

/** Labels of a message, in the mailbox's own order. Unknown ids (a label deleted elsewhere) are skipped. */
export function labelsOf(ids: string[] | undefined, labels: Label[]): Label[] {
  if (!ids || ids.length === 0) return [];
  return labels.filter((l) => ids.includes(l.id));
}

/**
 * Apply or remove labels. Each label shows whether all, some or none of
 * the chosen messages carry it; choosing one toggles it for all of them.
 */
export function LabelMenu({
  labels,
  applied,
  onToggle,
  onCreate,
  disabled,
  align = "right",
  up,
  trigger,
}: {
  labels: Label[];
  /** For each label id: "all", "some" or absent. */
  applied: Map<string, "all" | "some">;
  onToggle: (label: Label, add: boolean) => void;
  onCreate: () => void;
  disabled?: boolean;
  align?: "left" | "right";
  up?: boolean;
  trigger?: Parameters<typeof Popover>[0]["trigger"];
}) {
  const [query, setQuery] = useState("");
  const shown = labels.filter((l) => l.name.toLowerCase().includes(query.trim().toLowerCase()));
  if (disabled) return null;
  return (
    <Popover label="Label" icon={<Tag className="size-4" aria-hidden />} align={align} up={up} width="w-64" trigger={trigger}>
      {(close) => (
        <div className="grid gap-1">
          <p className="px-2 pb-1 pt-1 text-xs font-semibold text-muted">Label as</p>
          {labels.length > 6 && (
            <div className="relative px-1 pb-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 size-3.5 -translate-y-1/2 text-muted" aria-hidden />
              <input data-autofocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a label" aria-label="Find a label" className={cx(inputClass, "h-8 pl-8 text-sm")} />
            </div>
          )}
          <div className="pane-scroll grid max-h-64 gap-0.5" role="group" aria-label="Labels">
            {shown.length === 0 && <p className="px-2.5 py-2 text-sm text-muted">{labels.length === 0 ? "No labels yet." : "No label has that name."}</p>}
            {shown.map((label) => {
              const state = applied.get(label.id);
              return (
                <button
                  key={label.id}
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={state === "all" ? true : state === "some" ? "mixed" : false}
                  onClick={() => onToggle(label, state !== "all")}
                  className="flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm hover:bg-blush"
                >
                  <LabelDot color={label.color} />
                  <span className="min-w-0 flex-1 truncate">{label.name}</span>
                  <span className={cx("grid size-4 place-items-center rounded border", state ? "border-ink bg-ink text-bg" : "border-line-strong")}>
                    {state === "all" ? <Check className="size-3" aria-hidden /> : state === "some" ? <span className="h-0.5 w-2 rounded bg-bg" /> : null}
                  </span>
                </button>
              );
            })}
          </div>
          {labels.length >= MAX_LABELS ? (
            <p className="mt-1 border-t border-line px-2.5 py-2 text-xs text-muted">You have {MAX_LABELS} labels, the most a mailbox can hold. Delete one to make another.</p>
          ) : (
            <button
              type="button"
              onClick={() => {
                close();
                onCreate();
              }}
              className="mt-1 flex items-center gap-2.5 rounded-xl border-t border-line px-2.5 py-2 text-left text-sm text-muted hover:bg-blush hover:text-ink"
            >
              <Plus className="size-4" aria-hidden /> New label
            </button>
          )}
        </div>
      )}
    </Popover>
  );
}

export type LabelEditing = { mode: "create"; then?: (label: Label) => void } | { mode: "edit"; label: Label } | null;

/** Create, rename, recolour or delete a label. */
export function LabelDialog({ editing, onClose, onDone }: { editing: LabelEditing; onClose: () => void; onDone: (message: string) => void }) {
  const initial = editing?.mode === "edit" ? editing.label : null;
  const [name, setName] = useState(initial?.name ?? "");
  const [color, setColor] = useState<LabelColor>(initial?.color ?? "blue");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const toast = useToast();

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setError("");
    try {
      onDone(await work());
    } catch (err) {
      // The mailbox's limits are worth a toast: they explain why nothing changed even after the dialog closes.
      if (err instanceof ApiError && (err.code === "too_many_labels" || err.code === "label_not_stored")) toast(err.message, "error");
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return setError("Give the label a name.");
    if (editing?.mode === "edit") {
      void run(async () => {
        await updateLabel(editing.label.id, { name: trimmed, color });
        return "Label saved.";
      });
    } else if (editing?.mode === "create") {
      void run(async () => {
        const label = await createLabel(trimmed, color);
        editing.then?.(label);
        return `Label "${label.name}" created.`;
      });
    }
  };

  return (
    <Modal
      open={editing !== null}
      onClose={onClose}
      title={editing?.mode === "edit" ? "Edit label" : "New label"}
      footer={
        <>
          {editing?.mode === "edit" &&
            (confirmDelete ? (
              <Button
                variant="danger"
                className="mr-auto"
                busy={busy}
                onClick={() =>
                  void run(async () => {
                    await deleteLabel(editing.label.id);
                    return `Label "${editing.label.name}" deleted. Messages keep everything else.`;
                  })
                }
              >
                Delete for good
              </Button>
            ) : (
              <Button variant="ghost" className="mr-auto" onClick={() => setConfirmDelete(true)}>
                Delete label
              </Button>
            ))}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="label-form" busy={busy}>
            {editing?.mode === "edit" ? "Save label" : "Create label"}
          </Button>
        </>
      }
    >
      <form id="label-form" onSubmit={submit} className="grid gap-4">
        <Field label="Name">{(p) => <input {...p} autoFocus value={name} maxLength={40} onChange={(e) => setName(e.target.value)} className={inputClass} placeholder="For example: Waiting on" />}</Field>
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Colour</legend>
          <div className="flex flex-wrap gap-2">
            {LABEL_COLORS.map((c) => (
              <label key={c} className="cursor-pointer" title={LABEL_COLOR_NAMES[c]}>
                <input type="radio" name="label-color" value={c} checked={color === c} onChange={() => setColor(c)} className="peer sr-only" />
                <span className={cx("grid size-9 place-items-center rounded-full ring-offset-2 ring-offset-surface peer-checked:ring-2 peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-brand", LABEL_TONE[c].pill, LABEL_TONE[c].ring)}>
                  <span className={cx("size-3.5 rounded-full", LABEL_TONE[c].dot)} />
                </span>
                <span className="sr-only">{LABEL_COLOR_NAMES[c]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex items-center gap-2 text-sm text-muted">
          Preview <LabelPill label={{ id: "preview", name: name.trim() || "Label", color }} />
        </div>
        {confirmDelete && <p className="text-sm text-muted">The label is removed from every message. The messages themselves stay where they are.</p>}
        <InlineError>{error}</InlineError>
      </form>
    </Modal>
  );
}
