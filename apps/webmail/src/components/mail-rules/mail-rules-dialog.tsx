"use client";

import { ArrowDown, ArrowUp, Filter, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher } from "@/lib/client/api";
import type { FilterRule, MailRulesState } from "@/lib/shared/mail-rules";
import type { Folder, MessageSummary } from "@/lib/shared/types";
import { Button, ConfirmDialog, cx, EmptyState, ErrorState, IconButton, InlineError, Modal, Spinner } from "../ui";
import { FilterEditor } from "./filter-editor";
import { VacationForm } from "./vacation-form";

export type MailRulesTab = "vacation" | "filters";

export interface MailRulesRequest {
  tab: MailRulesTab;
  /** A filter to start editing straight away, e.g. made from a message. */
  draft?: FilterRule;
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** A filter for messages like this one: from the same sender, to a folder the person picks. */
export function filterFromMessage(message: MessageSummary): FilterRule {
  const sender = message.from[0];
  const address = sender?.address ?? "";
  return {
    id: newId(),
    name: sender ? `From ${sender.name || address}`.slice(0, 80) : "New filter",
    enabled: true,
    match: "all",
    conditions: address ? [{ field: "from", match: "is", value: address }] : [{ field: "subject", match: "contains", value: message.subject.slice(0, 200) }],
    actions: [{ type: "move", folder: "" }],
  };
}

function describeRule(rule: FilterRule): string {
  const conditions = rule.conditions.map((c) => {
    switch (c.field) {
      case "attachment":
        return "has an attachment";
      case "size":
        return `is ${c.comparison === "over" ? "larger" : "smaller"} than ${Math.round((c.kb / 1024) * 10) / 10} MB`;
      default: {
        const what = c.field === "header" ? c.name : c.field === "to" ? "To or Cc" : c.field === "from" ? "From" : "Subject";
        const how = c.match === "is" ? "is" : c.match === "contains" ? "contains" : "does not contain";
        return `${what} ${how} “${c.value}”`;
      }
    }
  });
  const actions = rule.actions.map((a) => {
    switch (a.type) {
      case "move":
        return `move to ${a.folder}`;
      case "markRead":
        return "mark as read";
      case "flag":
        return "star";
      case "forward":
        return `forward to ${a.to}${a.keepCopy ? "" : " (no copy kept)"}`;
      case "discard":
        return "delete";
      case "stop":
        return "stop";
    }
  });
  return `${conditions.join(rule.match === "all" ? " and " : " or ")}: ${actions.join(", ")}`;
}

export function MailRulesDialog({ request, folders, onClose }: { request: MailRulesRequest | null; folders: Folder[]; onClose: () => void }) {
  // Remounted on each open, so a half-edited filter never lingers.
  return request ? <MailRulesPanel key={`${request.tab}:${request.draft?.id ?? ""}`} request={request} folders={folders} onClose={onClose} /> : null;
}

function MailRulesPanel({ request, folders, onClose }: { request: MailRulesRequest; folders: Folder[]; onClose: () => void }) {
  const [tab, setTab] = useState<MailRulesTab>(request.tab);
  const state = useSWR<MailRulesState, ApiError>("/mailapi/mail-rules", fetcher, { revalidateOnFocus: false });

  return (
    <Modal open wide onClose={onClose} title="Filters and automatic reply">
      <div role="tablist" aria-label="Choose a section" className="mb-5 inline-flex rounded-full border border-line-strong p-1">
        {(
          [
            ["vacation", "Automatic reply"],
            ["filters", "Filters"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={cx("h-8 rounded-full px-4 text-sm font-semibold", tab === value ? "bg-ink text-bg" : "text-muted hover:text-ink")}
          >
            {label}
          </button>
        ))}
      </div>
      {state.error && !state.data ? (
        <ErrorState message={state.error.message} onRetry={() => void state.mutate()} />
      ) : !state.data ? (
        <div className="grid place-items-center py-10">
          <Spinner label="Loading your filters" />
        </div>
      ) : (
        <div className="grid gap-5">
          <Notices state={state.data} />
          {tab === "vacation" ? (
            <VacationForm state={state.data} onSaved={(s) => void state.mutate(s, { revalidate: false })} />
          ) : (
            <FilterList state={state.data} folders={folders} draft={request.draft} onSaved={(s) => void state.mutate(s, { revalidate: false })} />
          )}
        </div>
      )}
    </Modal>
  );
}

function Notices({ state }: { state: MailRulesState }) {
  const notes: string[] = [];
  if (!state.active) {
    notes.push("Another app has switched on its own filters, so these filters and the automatic reply are not running. Saving here switches them back on; the other app’s filters keep running after them.");
  }
  if (state.modifiedElsewhere) {
    notes.push("These filters were changed in another app. Saving here replaces those changes; a copy of the changed version is kept on the mail server as “rexo-webmail-previous”.");
  }
  const paused = state.rules.filter((r) => !r.enabled && r.actions.some((a) => a.type === "forward"));
  if (!state.forwardingAllowed && paused.length > 0) {
    notes.push(`Forwarding is turned off for your organisation, so ${paused.length === 1 ? "one filter that forwards mail is" : `${paused.length} filters that forward mail are`} paused.`);
  }
  const included = state.otherScripts.filter((s) => s.included).map((s) => `“${s.name}”`);
  if (included.length > 0) notes.push(`Filters you made in another app (${included.join(", ")}) keep running after these.`);
  if (notes.length === 0) return null;
  return (
    <ul className="grid gap-2">
      {notes.map((n) => (
        <li key={n} className="rounded-2xl border border-line bg-blush/60 px-3.5 py-2.5 text-sm">
          {n}
        </li>
      ))}
    </ul>
  );
}

function FilterList({ state, folders, draft, onSaved }: { state: MailRulesState; folders: Folder[]; draft?: FilterRule; onSaved: (s: MailRulesState) => void }) {
  // Index being edited: -1 for a new filter, null when only the list shows.
  const [editing, setEditing] = useState<{ index: number; rule: FilterRule } | null>(draft ? { index: -1, rule: draft } : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);

  async function save(rules: FilterRule[]): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api<MailRulesState>("/mailapi/mail-rules", { method: "PUT", body: { rules } }));
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError(0, "unexpected", "Something went wrong. Try again."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const rules = state.rules;
  if (editing) {
    const index = editing.index === -1 ? rules.length : editing.index;
    return (
      <FilterEditor
        initial={editing.rule}
        folders={folders}
        forwardingAllowed={state.forwardingAllowed}
        busy={busy}
        error={error?.fields ?? {}}
        fieldPrefix={`rules.${index}`}
        onCancel={() => {
          setError(null);
          setEditing(null);
        }}
        onSave={async (rule) => {
          const next = editing.index === -1 ? [...rules, rule] : rules.map((r, i) => (i === editing.index ? rule : r));
          if (await save(next)) setEditing(null);
        }}
      />
    );
  }

  const move = (from: number, to: number) => {
    const next = [...rules];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item!);
    void save(next);
  };

  return (
    <div className="grid gap-4">
      <p className="prose-body text-sm text-muted">Filters run from top to bottom on every message that arrives, after spam has been moved to Junk.</p>
      {rules.length === 0 ? (
        <EmptyState icon={<Filter className="size-5" aria-hidden />} title="No filters yet">
          <p>A filter can move messages into a folder, mark them as read, star or forward them. You can also make one from any message you are reading.</p>
        </EmptyState>
      ) : (
        <ol className="grid gap-2" aria-label="Filters, in the order they run">
          {rules.map((rule, i) => (
            <li key={rule.id} className={cx("flex items-start gap-2 rounded-2xl border border-line p-3", !rule.enabled && "opacity-70")}>
              <input
                type="checkbox"
                aria-label={`${rule.name}: ${rule.enabled ? "on" : "off"}`}
                checked={rule.enabled}
                disabled={busy || (!rule.enabled && !state.forwardingAllowed && rule.actions.some((a) => a.type === "forward"))}
                onChange={(e) => void save(rules.map((r, j) => (j === i ? { ...r, enabled: e.target.checked } : r)))}
                className="mt-1 size-4 accent-[var(--brand)]"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{rule.name}</p>
                <p className="line-clamp-2 text-xs text-muted">{describeRule(rule)}</p>
              </div>
              <IconButton label={`Move ${rule.name} up`} disabled={busy || i === 0} onClick={() => move(i, i - 1)}>
                <ArrowUp className="size-4" aria-hidden />
              </IconButton>
              <IconButton label={`Move ${rule.name} down`} disabled={busy || i === rules.length - 1} onClick={() => move(i, i + 1)}>
                <ArrowDown className="size-4" aria-hidden />
              </IconButton>
              <IconButton label={`Edit ${rule.name}`} disabled={busy} onClick={() => setEditing({ index: i, rule })}>
                <Pencil className="size-4" aria-hidden />
              </IconButton>
              <IconButton label={`Delete ${rule.name}`} disabled={busy} onClick={() => setDeleting(i)}>
                <Trash2 className="size-4" aria-hidden />
              </IconButton>
            </li>
          ))}
        </ol>
      )}
      {error && <InlineError>{error.message}</InlineError>}
      <ConfirmDialog
        open={deleting !== null}
        danger
        title="Delete this filter?"
        confirmLabel="Delete filter"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          const index = deleting;
          setDeleting(null);
          if (index !== null) void save(rules.filter((_, j) => j !== index));
        }}
      >
        <p>“{deleting !== null ? rules[deleting]?.name : ""}” will stop running. Messages it already moved stay where they are.</p>
      </ConfirmDialog>
      <div>
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => setEditing({ index: -1, rule: { id: newId(), name: "", enabled: true, match: "all", conditions: [{ field: "from", match: "contains", value: "" }], actions: [{ type: "move", folder: "" }] } })}
        >
          <Plus className="size-4" aria-hidden /> New filter
        </Button>
      </div>
    </div>
  );
}
