import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { UploadInfo } from "@/lib/shared/types";
import { randomToken } from "./crypto";
import { uploadDir } from "./env";
import { HttpError } from "./errors";

/**
 * Attachments wait here between being picked in the compose window and the
 * message being sent or saved. Files are private to the server process, tied
 * to one mailbox, and removed after a day, unless a message to be sent
 * later needs them until then (pinUpload).
 */

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
let lastSweep = 0;

interface Meta extends UploadInfo {
  owner: string;
  createdAt: number;
  /** Kept until then for a message that is sent later (ms since 1970). */
  keepUntil?: number;
}

function isFresh(meta: Pick<Meta, "createdAt" | "keepUntil">, now: number): boolean {
  return now - meta.createdAt < MAX_AGE_MS || (typeof meta.keepUntil === "number" && now < meta.keepUntil);
}

async function dir(): Promise<string> {
  const d = uploadDir();
  await fs.mkdir(d, { recursive: true, mode: 0o700 });
  return d;
}

/** Keeps a name a person will recognise, without anything a file system or a header could trip on. */
export function cleanFilename(input: string): string {
  const base = input
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/[\\/]/g, "_")
    .trim()
    .replace(/^\.+/, "");
  return base.slice(-200) || "attachment";
}

export function cleanContentType(input: string | null | undefined): string {
  const type = (input ?? "").split(";")[0]!.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/.test(type) ? type : "application/octet-stream";
}

async function sweep(d: string): Promise<void> {
  const now = Date.now();
  if (now - lastSweep < 10 * 60 * 1000) return;
  lastSweep = now;
  for (const name of await fs.readdir(d).catch(() => [] as string[])) {
    const file = path.join(d, name);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat || now - stat.mtimeMs <= MAX_AGE_MS) continue;
    // A pinned upload stays as long as its metadata says.
    const id = name.replace(/\.(bin|json)$/, "");
    const meta = ID_PATTERN.test(id) ? await fs.readFile(path.join(d, `${id}.json`), "utf8").then((t) => JSON.parse(t) as Meta).catch(() => null) : null;
    if (meta && isFresh(meta, now)) continue;
    await fs.rm(file, { force: true });
  }
}

async function writeMeta(d: string, meta: Meta): Promise<void> {
  await fs.writeFile(path.join(d, `${meta.id}.json`), JSON.stringify(meta), { mode: 0o600 });
}

/** Streams an upload to disk, stopping as soon as it is larger than allowed. */
export async function saveUploadStream(
  owner: string,
  filename: string,
  contentType: string | null,
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<UploadInfo> {
  const d = await dir();
  void sweep(d);
  const id = randomToken(16);
  const file = path.join(d, `${id}.bin`);
  const out = createWriteStream(file, { mode: 0o600 });
  let size = 0;
  try {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new HttpError(413, "attachment_too_large", `That file is too large. Attachments can total ${Math.floor(maxBytes / 1024 / 1024)} MB per message.`);
      }
      if (!out.write(value)) await new Promise<void>((resolve) => out.once("drain", resolve));
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
  } catch (err) {
    out.destroy();
    await fs.rm(file, { force: true });
    throw err;
  }
  const meta: Meta = { id, owner, filename: cleanFilename(filename), contentType: cleanContentType(contentType), size, createdAt: Date.now() };
  await writeMeta(d, meta);
  return { id, filename: meta.filename, contentType: meta.contentType, size };
}

export async function saveUploadBuffer(owner: string, filename: string, contentType: string, body: Buffer): Promise<UploadInfo> {
  const d = await dir();
  void sweep(d);
  const id = randomToken(16);
  await fs.writeFile(path.join(d, `${id}.bin`), body, { mode: 0o600 });
  const meta: Meta = { id, owner, filename: cleanFilename(filename), contentType: cleanContentType(contentType), size: body.length, createdAt: Date.now() };
  await writeMeta(d, meta);
  return { id, filename: meta.filename, contentType: meta.contentType, size: meta.size };
}

async function readMeta(owner: string, id: string): Promise<Meta | null> {
  // The id is used in a file path, so its shape is checked before anything else.
  if (!ID_PATTERN.test(id)) return null;
  try {
    const meta = JSON.parse(await fs.readFile(path.join(uploadDir(), `${id}.json`), "utf8")) as Meta;
    // Another mailbox's upload is treated exactly like one that does not exist.
    return meta.owner === owner && isFresh(meta, Date.now()) ? meta : null;
  } catch {
    return null;
  }
}

export async function getUpload(owner: string, id: string): Promise<UploadInfo | null> {
  const meta = await readMeta(owner, id);
  return meta ? { id: meta.id, filename: meta.filename, contentType: meta.contentType, size: meta.size } : null;
}

export async function readUpload(owner: string, id: string): Promise<{ info: UploadInfo; body: Buffer } | null> {
  const info = await getUpload(owner, id);
  if (!info) return null;
  try {
    return { info, body: await fs.readFile(path.join(uploadDir(), `${id}.bin`)) };
  } catch {
    return null;
  }
}

export async function deleteUpload(owner: string, id: string): Promise<void> {
  if (!(await readMeta(owner, id))) return;
  const d = uploadDir();
  await Promise.all([fs.rm(path.join(d, `${id}.bin`), { force: true }), fs.rm(path.join(d, `${id}.json`), { force: true })]);
}

/** Keeps an upload until `until` (a message sent later needs it then). Never shortens an earlier pin. */
export async function pinUpload(owner: string, id: string, until: number): Promise<boolean> {
  const meta = await readMeta(owner, id);
  if (!meta) return false;
  if ((meta.keepUntil ?? 0) >= until) return true;
  await writeMeta(uploadDir(), { ...meta, keepUntil: until });
  return true;
}
