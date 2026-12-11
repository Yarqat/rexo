"use client";

import { CornerDownLeft, Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { filterCommands, type Command } from "@/lib/client/palette";
import { cx, Kbd } from "./ui";

export interface PaletteCommand extends Command {
  icon?: React.ReactNode;
}

/**
 * Do anything by typing: go to a folder or label, act on the selection,
 * search, write, switch mailbox or theme. Opened with Ctrl/Cmd+K.
 */
export function CommandPalette({
  open,
  onClose,
  getCommands,
  onSearch,
  initialQuery = "",
}: {
  open: boolean;
  onClose: () => void;
  /** What can be done right now; asked for when the menu opens. */
  getCommands: () => PaletteCommand[];
  onSearch: (text: string) => void;
  /** Words already typed, for the B (snooze) and L (label) shortcuts. */
  initialQuery?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState(initialQuery);
  const [index, setIndex] = useState(0);
  const listId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const [commands] = useState(() => (open ? getCommands() : []));
  const matches = useMemo(() => filterCommands(commands, query, 60), [commands, query]);
  // Typing words that are no command offers a search for them, last.
  const items: PaletteCommand[] = useMemo(
    () => (query.trim() ? [...matches, { id: "search", title: `Search mail for “${query.trim()}”`, group: "Search", icon: <Search className="size-4" aria-hidden />, run: () => onSearch(query.trim()) }] : matches),
    [matches, query, onSearch],
  );
  const active = Math.min(index, Math.max(0, items.length - 1));

  if (!open) return null;

  const run = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    onClose();
    setQuery("");
    setIndex(0);
    // After the dialog has closed, so focus and keyboard handling are back on the page.
    window.setTimeout(cmd.run, 0);
  };

  return (
    <dialog
      ref={ref}
      aria-label="Command menu"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="slide-up mx-auto mt-[12vh] w-[calc(100vw-1.5rem)] max-w-xl overflow-hidden rounded-3xl border border-line bg-surface p-0 shadow-lift"
    >
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search className="size-4 shrink-0 text-muted" aria-hidden />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={items[active] ? `cmd-${items[active].id}` : undefined}
          aria-label="Type a command or search"
          placeholder="Type a command, a folder, a label or words to search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setIndex((i) => Math.min(items.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setIndex((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter") {
              e.preventDefault();
              run(items[active]);
            }
          }}
          className="h-14 min-w-0 flex-1 bg-transparent text-[0.95rem] outline-none placeholder:text-muted"
        />
        <Kbd>Esc</Kbd>
      </div>
      <ul id={listId} role="listbox" aria-label="Commands" className="pane-scroll max-h-[min(26rem,60dvh)] p-2">
        {items.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted">Type to search, or try “inbox”, “snooze” or “dark”.</li>}
        {items.map((cmd, i) => {
          // Headings only for the full list; a filtered list is ordered by how well it matches.
          const heading = !query.trim() && (i === 0 || items[i - 1]!.group !== cmd.group) ? cmd.group : null;
          return (
            <li key={cmd.id} role="presentation">
              {heading && <p className="px-3 pb-1 pt-2.5 text-xs font-semibold text-muted">{heading}</p>}
              <div
                id={`cmd-${cmd.id}`}
                role="option"
                aria-selected={i === active}
                onMouseMove={() => setIndex(i)}
                onClick={() => run(cmd)}
                className={cx("flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-sm", i === active ? "bg-brand-tint text-ink" : "text-ink/85")}
              >
                <span className="grid size-5 shrink-0 place-items-center text-muted">{cmd.icon}</span>
                <span className="min-w-0 flex-1 truncate">{cmd.title}</span>
                {query.trim() && cmd.id !== "search" && <span className="shrink-0 text-xs text-muted">{cmd.group}</span>}
                {cmd.shortcut && <Kbd>{cmd.shortcut}</Kbd>}
                {i === active && <CornerDownLeft className="size-3.5 text-muted" aria-hidden />}
              </div>
            </li>
          );
        })}
      </ul>
    </dialog>
  );
}
