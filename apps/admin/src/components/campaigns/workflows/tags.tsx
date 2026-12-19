"use client";

import { Plus, Tag, X } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Subscriber } from "@/lib/api/campaigns-types";
import { useAction } from "@/lib/hooks";
import { useToast } from "../../toast";
import { FormError, cx } from "../../ui";

/** A subscriber's tags as small chips; nothing when there are none. */
export function TagChips({ tags, className }: { tags: string[] | undefined; className?: string }) {
  if (!tags || tags.length === 0) return null;
  const shown = tags.slice(0, 4);
  return (
    <span className={cx("mt-1 flex max-w-[60vw] flex-wrap gap-1 sm:max-w-xs", className)}>
      {shown.map((t) => (
        <span key={t} className="inline-flex items-center gap-1 rounded-full bg-brand-tint px-2 py-0.5 text-[0.6875rem] font-semibold text-brand-text">
          <Tag className="size-3" aria-hidden />
          {t}
        </span>
      ))}
      {tags.length > shown.length ? <span className="text-[0.6875rem] text-muted">+{tags.length - shown.length} more</span> : null}
    </span>
  );
}

/** Shows a subscriber's tags and lets you add and remove them. Unknown names are created. */
export function SubscriberTagsEditor({ subscriber, onSaved }: { subscriber: Subscriber; onSaved?: (s: Subscriber) => void }) {
  const toast = useToast();
  const [tags, setTags] = useState<string[]>(subscriber.tags ?? []);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const save = useAction(api.tags.setOnSubscriber);

  const change = async (input: { add?: string[]; remove?: string[] }) => {
    const result = await save.run(subscriber.id, input);
    if (result.ok) {
      setTags(result.value.tags ?? []);
      onSaved?.(result.value);
      toast(input.add ? `Tag ${input.add.join(", ")} added.` : "Tag removed.");
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {tags.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-label="Tags">
          {tags.map((t) => (
            <li key={t} className="inline-flex items-center gap-1 rounded-full bg-brand-tint py-0.5 pl-2.5 pr-1 text-xs font-semibold text-brand-text">
              {t}
              <button
                type="button"
                className="grid size-5 place-items-center rounded-full hover:bg-surface"
                aria-label={`Remove the tag ${t}`}
                disabled={save.busy}
                onClick={() => change({ remove: [t] })}
              >
                <X className="size-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No tags yet.</p>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const name = draft.trim().replace(/\s+/g, " ");
          if (!name) return;
          if (name.length > 50) {
            setProblem("Tag names are at most 50 characters.");
            return;
          }
          setProblem(null);
          setDraft("");
          void change({ add: [name] });
        }}
      >
        <label className="sr-only" htmlFor={`tag-${subscriber.id}`}>
          Add a tag
        </label>
        <input
          id={`tag-${subscriber.id}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Add a tag, such as customer"
          maxLength={60}
          className="h-9 min-w-0 flex-1 rounded-full border border-line-strong bg-surface px-3.5 text-sm outline-none focus:border-brand"
        />
        <button
          type="submit"
          disabled={save.busy || !draft.trim()}
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line-strong px-3 text-[0.8125rem] font-semibold hover:border-ink disabled:opacity-50"
        >
          <Plus className="size-4" aria-hidden /> Add
        </button>
      </form>
      {problem ? <p className="text-sm text-warn">{problem}</p> : null}
      <FormError error={save.error} />
    </div>
  );
}
