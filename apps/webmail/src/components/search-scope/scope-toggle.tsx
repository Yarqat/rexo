"use client";

import type { SearchScope } from "../mail-app";
import { cx } from "../ui";

/** Switches a search between the open folder and all mail, shown above the results. */
export function ScopeToggle({
  folderName,
  scope,
  includeTrash,
  truncated,
  onChange,
}: {
  folderName: string;
  scope: SearchScope;
  includeTrash: boolean;
  truncated: boolean;
  onChange: (scope: SearchScope, includeTrash: boolean) => void;
}) {
  const option = (value: SearchScope, label: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={scope === value}
      onClick={() => scope !== value && onChange(value, includeTrash)}
      className={cx("h-7 max-w-40 truncate rounded-full px-3 text-xs font-semibold transition-colors", scope === value ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink")}
    >
      {label}
    </button>
  );

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-3 py-2">
      <div role="radiogroup" aria-label="Search in" className="inline-flex rounded-full bg-blush p-0.5">
        {option("folder", folderName)}
        {option("all", "All mail")}
      </div>
      {scope === "all" && (
        <label className="inline-flex items-center gap-1.5 text-xs text-muted">
          <input type="checkbox" checked={includeTrash} onChange={(e) => onChange("all", e.target.checked)} className="size-3.5 accent-[var(--brand)]" />
          Include Trash and Junk
        </label>
      )}
      {scope === "all" && truncated && <p className="w-full text-xs text-muted">Showing the newest matches. Add more words to narrow the search.</p>}
    </div>
  );
}
