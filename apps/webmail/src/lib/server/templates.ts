import { randomToken } from "./crypto";
import { HttpError } from "./errors";
import { KEY_PREFIX, redis } from "./redis";
import { sanitizeComposeHtml } from "./sanitize";

/**
 * Saved replies, kept per mailbox in Redis. The HTML goes through the same
 * sanitiser as a message being written. Pictures are dropped: the uploads
 * they would point at are removed after a day.
 */

export interface Template {
  id: string;
  name: string;
  subject?: string;
  html: string;
  /** ISO time of the last change. */
  updatedAt: string;
}

export const MAX_TEMPLATES = 100;
export const MAX_TEMPLATE_NAME = 60;
export const MAX_TEMPLATE_SUBJECT = 200;
export const MAX_TEMPLATE_HTML_BYTES = 20 * 1024;
const ID_PATTERN = /^[A-Za-z0-9_-]{12}$/;

const key = (address: string) => `${KEY_PREFIX}templates:${address.toLowerCase()}`;

export function isTemplateId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

function cleanName(value: unknown): string {
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > MAX_TEMPLATE_NAME || /[\u0000-\u001f\u007f‪-‮⁦-⁩]/.test(name)) {
    throw new HttpError(400, "invalid_name", `Give the saved reply a name of 1 to ${MAX_TEMPLATE_NAME} characters.`, { name: "Enter a shorter name." });
  }
  return name;
}

function cleanSubject(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new HttpError(400, "invalid_subject", "The subject must be text.", { subject: "Enter a subject." });
  const subject = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (subject.length > MAX_TEMPLATE_SUBJECT) {
    throw new HttpError(400, "invalid_subject", `Keep the subject under ${MAX_TEMPLATE_SUBJECT} characters.`, { subject: "Enter a shorter subject." });
  }
  return subject || undefined;
}

export function cleanTemplateHtml(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "invalid_html", "The saved reply needs some text.", { html: "Write the reply." });
  const tooLarge = () => new HttpError(413, "too_large", "That saved reply is too long. Keep it under 20 KB.", { html: "Make the reply shorter." });
  if (Buffer.byteLength(value, "utf8") > MAX_TEMPLATE_HTML_BYTES) throw tooLarge();
  const html = sanitizeComposeHtml(value, { imageSrc: () => null }).trim();
  if (Buffer.byteLength(html, "utf8") > MAX_TEMPLATE_HTML_BYTES) throw tooLarge();
  return html;
}

function parse(raw: string | null | undefined): Template | null {
  if (!raw) return null;
  try {
    const t = JSON.parse(raw) as Template;
    return isTemplateId(t.id) && typeof t.name === "string" && typeof t.html === "string" ? t : null;
  } catch {
    return null;
  }
}

export async function listTemplates(address: string): Promise<Template[]> {
  return (await redis().hvals(key(address)))
    .map(parse)
    .filter((t): t is Template => t !== null)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id));
}

// KEYS: hash.  ARGV: id, json, max.
const CREATE = `
if redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[3]) then return 0 end
return redis.call('HSETNX', KEYS[1], ARGV[1], ARGV[2])
`;

export async function createTemplate(address: string, input: { name?: unknown; subject?: unknown; html?: unknown }, now = Date.now()): Promise<Template> {
  const name = cleanName(input.name);
  const subject = cleanSubject(input.subject);
  const html = cleanTemplateHtml(input.html);
  const template: Template = { id: randomToken(9), name, ...(subject ? { subject } : {}), html, updatedAt: new Date(now).toISOString() };
  const added = Number(await redis().eval(CREATE, 1, key(address), template.id, JSON.stringify(template), String(MAX_TEMPLATES)));
  if (added !== 1) throw new HttpError(409, "too_many_templates", `You can keep at most ${MAX_TEMPLATES} saved replies. Delete one first.`);
  return template;
}

// KEYS: hash.  ARGV: id, json.
const UPDATE = `
if redis.call('HEXISTS', KEYS[1], ARGV[1]) == 0 then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return 1
`;

export async function updateTemplate(address: string, id: string, input: { name?: unknown; subject?: unknown; html?: unknown }, now = Date.now()): Promise<Template> {
  const current = isTemplateId(id) ? parse(await redis().hget(key(address), id)) : null;
  if (!current) throw new HttpError(404, "template_not_found", "That saved reply no longer exists.");
  if (input.name === undefined && input.subject === undefined && input.html === undefined) {
    throw new HttpError(400, "invalid_request", "Change the name, subject or text.");
  }
  const name = input.name === undefined ? current.name : cleanName(input.name);
  // `subject: null` or "" clears it.
  const subject = input.subject === undefined ? current.subject : cleanSubject(input.subject);
  const html = input.html === undefined ? current.html : cleanTemplateHtml(input.html);
  const next: Template = { id, name, ...(subject ? { subject } : {}), html, updatedAt: new Date(now).toISOString() };
  if (Number(await redis().eval(UPDATE, 1, key(address), id, JSON.stringify(next))) !== 1) {
    throw new HttpError(404, "template_not_found", "That saved reply no longer exists.");
  }
  return next;
}

export async function deleteTemplate(address: string, id: string): Promise<boolean> {
  if (!isTemplateId(id)) return false;
  return (await redis().hdel(key(address), id)) === 1;
}
