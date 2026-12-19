/**
 * The command palette's list: what it can do, and how typing narrows it.
 * Matching is forgiving: every word typed must start a word in the title
 * (or its keywords), or appear in order as letters of it.
 */

export interface Command {
  id: string;
  title: string;
  /** Shown as a small heading: "Go to", "Actions", "Labels"… */
  group: string;
  /** Extra words that should find this command. */
  keywords?: string[];
  shortcut?: string;
  run: () => void;
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9@.]+/)
    .filter(Boolean);
}

/** True when `needle`'s letters appear in `hay` in order. */
function subsequence(needle: string, hay: string): boolean {
  let i = 0;
  for (const ch of hay) if (ch === needle[i]) i += 1;
  return i === needle.length;
}

/** Higher is better; 0 means no match. */
export function scoreCommand(command: Pick<Command, "title" | "keywords" | "group">, query: string): number {
  const terms = words(query);
  if (terms.length === 0) return 1;
  const title = words(command.title);
  const extra = (command.keywords ?? []).flatMap(words);
  const joined = title.join(" ");
  let score = 0;
  for (const term of terms) {
    if (title[0]?.startsWith(term)) score += 6;
    else if (title.some((w) => w.startsWith(term))) score += 4;
    else if (extra.some((w) => w.startsWith(term))) score += 2;
    else if (term.length > 1 && subsequence(term, joined)) score += 1;
    else return 0;
  }
  return score;
}

/** Commands that match, best first; ties keep their original order. */
export function filterCommands<T extends Pick<Command, "title" | "keywords" | "group">>(commands: T[], query: string, limit = 50): T[] {
  return commands
    .map((command, index) => ({ command, index, score: scoreCommand(command, query) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((c) => c.command);
}
