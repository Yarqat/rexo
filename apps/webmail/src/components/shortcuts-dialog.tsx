"use client";

import { Modal } from "./ui";

const GROUPS: Array<{ title: string; items: Array<[keys: string[], does: string]> }> = [
  {
    title: "Moving around",
    items: [
      [["Ctrl", "K"], "Command menu: do anything by typing"],
      [["J"], "Next conversation"],
      [["K"], "Previous conversation"],
      [["Enter"], "Open the highlighted conversation"],
      [["U"], "Back to the list"],
      [["/"], "Search"],
      [["G", "I"], "Go to Inbox"],
      [["G", "D"], "Go to Drafts"],
      [["G", "S"], "Go to Sent"],
      [["G", "A"], "Go to Archive"],
      [["G", "T"], "Go to Trash"],
      [["Ctrl", "1–9"], "Switch to another signed-in mailbox"],
    ],
  },
  {
    title: "Acting on messages",
    items: [
      [["X"], "Select or unselect"],
      [["E"], "Archive"],
      [["#"], "Delete"],
      [["S"], "Star or remove star"],
      [["B"], "Snooze"],
      [["L"], "Label"],
      [["Shift", "Click"], "Select a range of conversations"],
      [["Shift", "I"], "Mark as read"],
      [["Shift", "U"], "Mark as unread"],
      [["Z"], "Undo the last action or send"],
    ],
  },
  {
    title: "Writing",
    items: [
      [["C"], "Write a new message"],
      [["R"], "Reply"],
      [["A"], "Reply all"],
      [["F"], "Forward"],
      [["Ctrl", "Enter"], "Send (Cmd on a Mac)"],
      [["Esc"], "Save the draft and close"],
    ],
  },
];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title="Keyboard shortcuts" wide>
      <p className="prose-body text-sm text-muted">
        Shortcuts work when you are not typing in a box. Press <Key>?</Key> at any time to see this list. On a Mac, use Cmd for Ctrl. Single-key shortcuts can be turned off in Settings.
      </p>
      <div className="mt-4 grid gap-6 sm:grid-cols-2">
        {GROUPS.map((group) => (
          <section key={group.title} aria-label={group.title} className={group.title === "Moving around" ? "sm:row-span-2" : undefined}>
            <h3 className="text-sm font-semibold">{group.title}</h3>
            <dl className="mt-2 grid gap-1.5">
              {group.items.map(([keys, does]) => (
                <div key={does} className="flex items-center justify-between gap-4 text-sm">
                  <dt>{does}</dt>
                  <dd className="flex shrink-0 items-center gap-1">
                    {keys.map((k, i) => (
                      <span key={k} className="flex items-center gap-1">
                        {i > 0 && <span className="text-xs text-muted">{keys[0] === "G" ? "then" : "+"}</span>}
                        <Key>{k}</Key>
                      </span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}

function Key({ children }: { children: React.ReactNode }) {
  return <kbd className="inline-block min-w-6 rounded-md border border-line-strong bg-blush px-1.5 py-0.5 text-center font-mono text-xs">{children}</kbd>;
}
