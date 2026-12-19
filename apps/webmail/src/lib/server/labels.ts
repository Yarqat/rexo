import { randomBytes } from "node:crypto";
import type { ImapFlow } from "imapflow";
import type { Label, LabelColor } from "@/lib/shared/types";
import { HttpError } from "./errors";
import { labelKeyword, listFolders, locked } from "./imap";
import { KEY_PREFIX, redis } from "./redis";

/**
 * Labels are kept per mailbox in Redis (name and colour) and put on messages
 * as the IMAP keyword `$rexo_<id>`, so they travel with the message between
 * folders and stay on the mail server.
 */

export type { Label };

interface StoredLabel extends Label {
  createdAt: number;
}

export const LABEL_COLORS: readonly LabelColor[] = ["blue", "violet", "mint", "sun", "sky", "pink", "orange", "slate"];
/**
 * Dovecot's Maildir keeps at most 26 keywords per folder. Twenty labels leave
 * room for $RexoPinned, $RexoSnoozed and the keywords other mail apps set
 * ($Forwarded, $MDNSent, Junk, NonJunk, $Junk, $NotJunk, $label1 to 5).
 */
export const MAX_LABELS = 20;
export const MAX_LABEL_NAME = 40;
const ID_PATTERN = /^[a-z0-9]{8}$/;
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

const key = (address: string) => `${KEY_PREFIX}labels:${address.toLowerCase()}`;

export function isLabelId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

/** Eight characters from a-z and 0-9, without bias (bytes past the last whole alphabet are skipped). */
export function newLabelId(): string {
  let id = "";
  while (id.length < 8) {
    for (const byte of randomBytes(16)) {
      if (byte >= 252) continue;
      id += ALPHABET[byte % 36];
      if (id.length === 8) break;
    }
  }
  return id;
}

export function cleanLabelName(value: unknown): string {
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > MAX_LABEL_NAME || /[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(name)) {
    throw new HttpError(400, "invalid_name", `Give the label a name of 1 to ${MAX_LABEL_NAME} characters.`, { name: "Enter a shorter name." });
  }
  return name;
}

export function cleanLabelColor(value: unknown): LabelColor {
  const color = LABEL_COLORS.find((c) => c === value);
  if (!color) throw new HttpError(400, "invalid_color", "Choose one of the label colours.", { color: "Choose a colour." });
  return color;
}

function parse(raw: string | null | undefined): StoredLabel | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as StoredLabel;
    if (!isLabelId(v.id) || typeof v.name !== "string" || !LABEL_COLORS.includes(v.color)) return null;
    return v;
  } catch {
    return null;
  }
}

const toLabel = ({ id, name, color }: StoredLabel): Label => ({ id, name, color });

async function stored(address: string): Promise<StoredLabel[]> {
  const all = await redis().hvals(key(address));
  return all
    .map(parse)
    .filter((l): l is StoredLabel => l !== null)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

/** The mailbox's labels, oldest first. */
export async function listLabels(address: string): Promise<Label[]> {
  return (await stored(address)).map(toLabel);
}

/** The label ids that exist, and `label:<name>` lookups for the search syntax, from one Redis read. */
export async function labelSearchContext(address: string): Promise<{ ids: Set<string>; context: { labelId: (name: string) => string | null } }> {
  const labels = await listLabels(address);
  const byName = new Map(labels.map((l) => [l.name.toLowerCase(), l.id]));
  return { ids: new Set(labels.map((l) => l.id)), context: { labelId: (name) => byName.get(name.trim().toLowerCase()) ?? null } };
}

export async function labelIds(address: string): Promise<Set<string>> {
  return new Set((await redis().hkeys(key(address))).filter(isLabelId));
}

export async function getLabel(address: string, id: string): Promise<Label | null> {
  if (!isLabelId(id)) return null;
  const label = parse(await redis().hget(key(address), id));
  return label ? toLabel(label) : null;
}

function assertUniqueName(existing: StoredLabel[], name: string, except?: string): void {
  if (existing.some((l) => l.id !== except && l.name.toLowerCase() === name.toLowerCase())) {
    throw new HttpError(409, "label_exists", "You already have a label with that name.", { name: "Choose a different name." });
  }
}

// KEYS: hash.  ARGV: id, json, max.  The limit is checked and the label added in one step.
const CREATE = `
if redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
return redis.call('HSETNX', KEYS[1], ARGV[1], ARGV[2])
`;

export async function createLabel(address: string, input: { name?: unknown; color?: unknown }): Promise<Label> {
  const name = cleanLabelName(input.name);
  const color = cleanLabelColor(input.color);
  const existing = await stored(address);
  assertUniqueName(existing, name);
  if (existing.length >= MAX_LABELS) throw new HttpError(409, "too_many_labels", `You can have at most ${MAX_LABELS} labels. Delete one first.`);
  const label: StoredLabel = { id: newLabelId(), name, color, createdAt: Date.now() };
  const added = Number(await redis().eval(CREATE, 1, key(address), label.id, JSON.stringify(label), String(MAX_LABELS)));
  if (added !== 1) throw new HttpError(409, "too_many_labels", `You can have at most ${MAX_LABELS} labels. Delete one first.`);
  return toLabel(label);
}

// KEYS: hash.  ARGV: id, json.  Only changes a label that still exists.
const UPDATE = `
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return 1
`;

export async function updateLabel(address: string, id: string, input: { name?: unknown; color?: unknown }): Promise<Label> {
  const existing = await stored(address);
  const current = existing.find((l) => l.id === id);
  if (!current) throw new HttpError(404, "label_not_found", "That label no longer exists.");
  if (input.name === undefined && input.color === undefined) throw new HttpError(400, "invalid_request", "Change the name or the colour.");
  const name = input.name === undefined ? current.name : cleanLabelName(input.name);
  const color = input.color === undefined ? current.color : cleanLabelColor(input.color);
  assertUniqueName(existing, name, id);
  const next: StoredLabel = { ...current, name, color };
  if (Number(await redis().eval(UPDATE, 1, key(address), id, JSON.stringify(next))) !== 1) {
    throw new HttpError(404, "label_not_found", "That label no longer exists.");
  }
  return toLabel(next);
}

export async function deleteLabel(address: string, id: string): Promise<boolean> {
  if (!isLabelId(id)) return false;
  return (await redis().hdel(key(address), id)) === 1;
}

/** Keeps only the ids of labels that still exist; a deleted label's keyword may linger on old messages. */
export function knownLabels(ids: string[] | undefined, known: Set<string>): string[] {
  return (ids ?? []).filter((id) => known.has(id));
}

/** Keeps only the labels the mailbox still has, in `labels` and among the `$rexo_<id>` keywords. */
export function keepKnownLabels(item: { labels?: string[]; keywords?: string[] }, known: Set<string>): void {
  item.labels = knownLabels(item.labels, known);
  if (!item.keywords) return;
  const kept = item.keywords.filter((k) => !k.startsWith("$rexo_") || known.has(k.slice("$rexo_".length)));
  if (kept.length > 0) item.keywords = kept;
  else delete item.keywords;
}

/**
 * Takes a deleted label's keyword off the messages in the person's own
 * folders. Best effort: the label is already gone from the list, and a
 * keyword left behind is never shown, because lists only show known labels.
 */
export async function removeLabelKeyword(client: ImapFlow, id: string, budgetMs = 15_000): Promise<number> {
  if (!isLabelId(id)) return 0;
  const keyword = labelKeyword(id);
  const started = Date.now();
  let changed = 0;
  const folders = (await listFolders(client)).filter((f) => f.owner === null && f.ownerRoot === null && f.selectable);
  for (const folder of folders) {
    if (Date.now() - started > budgetMs) break;
    await locked(client, folder.path, async () => {
      const uids = (await client.search({ keyword }, { uid: true })) || [];
      if (uids.length === 0) return;
      await client.messageFlagsRemove(uids, [keyword], { uid: true });
      changed += uids.length;
    }).catch(() => {});
  }
  return changed;
}
