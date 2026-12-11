import type { ImapFlow, ListResponse } from "imapflow";
import type { AllMailList, Folder, SearchQuery } from "@/lib/shared/types";
import { HttpError } from "../errors";
import { addPreviews, applyThreads, compileQuery, locked, sharedPrefixes, SUMMARY_QUERY, toFetched, toFolder, withAttachments, type FetchedSummary, type SearchContext } from "../imap";

/**
 * Search across every folder. Dovecot 2.4 has no multi-folder SEARCH
 * (MULTISEARCH, RFC 7377) without a virtual "all mail" folder set up on the
 * server, so each folder is searched on its own, over the session's few IMAP
 * connections in parallel, and the results are merged here by date.
 *
 * Each folder first returns only UIDs and arrival dates (cheap), so the merge
 * is exact; full summaries are then fetched for just the one page shown.
 */

type ImapRunner = <R>(fn: (client: ImapFlow) => Promise<R>) => Promise<R>;

/** Matches looked at per folder, newest first. Beyond this the result says it is incomplete. */
export const MAX_HITS_PER_FOLDER = 1000;

export interface Hit {
  folder: string;
  uid: number;
  /** Arrival time in milliseconds; what "newest first" is sorted by. */
  date: number;
}

export interface FolderHits {
  folder: string;
  hits: Hit[];
  /** All matches in the folder, including any beyond the ones looked at. */
  count: number;
}

/**
 * The folders "all mail" covers: every subscribed folder that can hold
 * messages, except Trash and Junk (and folders inside them) unless asked.
 */
export function searchableFolders(entries: Array<Folder & { subscribed: boolean }>, includeTrashAndJunk: boolean): string[] {
  const excluded = entries.filter((f) => f.role === "trash" || f.role === "junk");
  const inside = (f: Folder) => excluded.some((x) => f.path === x.path || (x.delimiter !== "" && f.path.startsWith(`${x.path}${x.delimiter}`)));
  return entries
    .filter((f) => f.selectable && (f.subscribed || f.role === "inbox"))
    .filter((f) => includeTrashAndJunk || !inside(f))
    .map((f) => f.path);
}

/** Newest first across all folders, with a stable order for equal dates. Returns one page and the total. */
export function mergeHits(perFolder: FolderHits[], page: number, pageSize: number): { items: Hit[]; total: number; truncated: boolean } {
  const all = perFolder.flatMap((f) => f.hits);
  all.sort((a, b) => b.date - a.date || a.folder.localeCompare(b.folder) || b.uid - a.uid);
  const total = perFolder.reduce((sum, f) => sum + f.count, 0);
  const truncated = perFolder.some((f) => f.count > f.hits.length);
  return { items: all.slice((page - 1) * pageSize, page * pageSize), total: truncated ? all.length : total, truncated };
}

async function searchOne(client: ImapFlow, folder: string, query: SearchQuery, ctx: SearchContext): Promise<FolderHits> {
  return locked(client, folder, async () => {
    const compiled = compileQuery(query, ctx);
    let found = (await client.search(Object.keys(compiled.search).length > 0 ? compiled.search : { all: true }, { uid: true })) || [];
    // has:attachment is decided from the structure of the newest candidates.
    if (compiled.attachments) found = await withAttachments(client, [...found].sort((a, b) => b - a), compiled.attachments);
    if (found.length === 0) return { folder, hits: [], count: 0 };
    const newest = [...found].sort((a, b) => b - a).slice(0, MAX_HITS_PER_FOLDER);
    const rows = await client.fetchAll(newest, { uid: true, internalDate: true }, { uid: true });
    const hits = rows.map((r) => {
      const d = r.internalDate instanceof Date ? r.internalDate.getTime() : r.internalDate ? new Date(r.internalDate).getTime() : 0;
      return { folder, uid: r.uid, date: Number.isFinite(d) ? d : 0 };
    });
    return { folder, hits, count: found.length };
  });
}

async function summaries(client: ImapFlow, folder: string, uids: number[]): Promise<FetchedSummary[]> {
  return locked(client, folder, async () => {
    const rows = await client.fetchAll(uids, SUMMARY_QUERY, { uid: true });
    const items = rows.map((row) => toFetched(folder, row));
    await addPreviews(client, items);
    return items;
  });
}

export async function searchAllMail(
  imap: ImapRunner,
  query: SearchQuery,
  page: number,
  pageSize: number,
  options: { includeTrashAndJunk: boolean; search?: SearchContext },
): Promise<AllMailList> {
  // Shared and delegated mailboxes are searched too; their prefixes keep their Trash and Junk recognisable.
  const { entries, prefixes } = await imap(async (client) => ({ entries: await client.list(), prefixes: sharedPrefixes(client) }));
  const folders = searchableFolders(
    entries.map((e: ListResponse) => ({ ...toFolder(e, prefixes), subscribed: e.subscribed })),
    options.includeTrashAndJunk,
  );

  // The pool hands each search its own connection as one becomes free, so these run a few at a time.
  const skipped: string[] = [];
  // A folder removed a moment ago, or one the server will not open, must not spoil the whole search.
  // Anything else (the server going away) is a real error.
  const refusedBy = (folder: string) => (err: unknown) => {
    if (err instanceof HttpError || (err as { responseStatus?: string })?.responseStatus) {
      if (!skipped.includes(folder)) skipped.push(folder);
      return null;
    }
    throw err;
  };
  const perFolder = (await Promise.all(folders.map((folder) => imap((client) => searchOne(client, folder, query, options.search ?? {})).catch(refusedBy(folder))))).filter(
    (f): f is FolderHits => f !== null,
  );

  const merged = mergeHits(perFolder, page, pageSize);
  const byFolder = new Map<string, number[]>();
  for (const hit of merged.items) byFolder.set(hit.folder, [...(byFolder.get(hit.folder) ?? []), hit.uid]);
  const fetched = (await Promise.all([...byFolder].map(([folder, uids]) => imap((client) => summaries(client, folder, uids)).catch(refusedBy(folder))))).flatMap((f) => f ?? []);

  // Conversations are grouped across folders, so a reply in Sent sits with the message it answers.
  applyThreads(fetched);
  const key = (folder: string, uid: number) => `${folder}\u0000${uid}`;
  const byKey = new Map(fetched.map((f) => [key(f.summary.folder, f.summary.uid), f.summary]));
  const items = merged.items.map((h) => byKey.get(key(h.folder, h.uid))).filter((s) => s !== undefined);

  return { folder: "*", items, total: merged.total, page, pageSize, truncated: merged.truncated, skipped: skipped.sort() };
}
