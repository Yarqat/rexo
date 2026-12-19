/**
 * AI drafting in compose: the pure parts, shared by the browser and the
 * server and tested without either. Nothing here talks to the network.
 */

export type DraftAction = "draft" | "improve" | "shorter" | "formal";

/** What GET /mailapi/ai/status answers. */
export interface AiStatus {
  enabled: boolean;
  provider: { name: string; kind: string; label: string; selfHosted: boolean } | null;
  model: string | null;
  /** How many of the person's own sent emails are sent along; 0 when the domain does not allow it. */
  learnFromSent: number;
  savedAnswers: Array<{ id: string; title: string; body: string }>;
  notice: string | null;
}

/** One line of the streamed answer. */
export type DraftEvent =
  | { type: "text"; text: string }
  | { type: "done"; stopReason: "end" | "length" | "refused" | "other"; message: string | null; usage?: unknown }
  | { type: "error"; code: string; message: string };

/** What the browser sends to /mailapi/ai/draft. */
export interface DraftBody {
  action: DraftAction;
  instruction?: string;
  subject?: string;
  draft?: string;
  /** The message being answered; the server reads it from the mailbox itself. */
  original?: { folder: string; uid: number };
}

/** Sizes the API accepts (apps/api/src/ai/ai.dto.ts AI_LIMITS). */
export const AI_TEXT_LIMITS = { instruction: 2000, subject: 1000, draft: 12000, originalText: 16000, sentExample: 2000, from: 500 } as const;

/** Lines where the person's own writing ends: a signature marker, a quote header, a forwarded block, or quoted lines. */
const PLAIN_BOUNDARY = /^(-- ?|On .+ wrote:|-{5,} ?Forwarded message ?-{5,}|>.*)$/;

/**
 * Splits plain compose text into what the person wrote and everything after
 * it (their signature, the quoted message), so a rewrite touches only theirs.
 */
export function splitPlainText(text: string): { own: string; rest: string } {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const index = lines.findIndex((line) => PLAIN_BOUNDARY.test(line.trimEnd()));
  if (index === -1) return { own: text.trim(), rest: "" };
  return { own: lines.slice(0, index).join("\n").trim(), rest: lines.slice(index).join("\n") };
}

/** Puts new own text back in front of the rest, with a blank line between. */
export function joinPlainText(own: string, rest: string): string {
  if (!rest) return own;
  return `${own.trimEnd()}\n\n${rest}`;
}

/** A top-level block of the rich-text editor: its tag and its text. */
export interface EditorBlock {
  tag: string;
  text: string;
  /** signatures: the block is the person's signature (it carries the signature marker). */
  signature?: boolean;
}

/**
 * Index of the first editor block that is not the person's own writing (the
 * signature, the "On ... wrote:" line, a forwarded block or a quote), or the
 * number of blocks when everything is theirs.
 */
export function ownBlockCount(blocks: EditorBlock[]): number {
  const index = blocks.findIndex((block) => {
    if (block.tag.toUpperCase() === "BLOCKQUOTE" || block.signature) return true;
    const text = block.text.replace(/ /g, " ").trim();
    return /^--(\s|$)/.test(text) || /^On [\s\S]+ wrote:$/.test(text) || /^-{5,} ?Forwarded message/.test(text);
  });
  return index === -1 ? blocks.length : index;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Plain text from the model as editor HTML: one block per line, blank lines kept. Everything is escaped. */
export function draftToHtml(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => `<div>${line.trim() ? escapeHtml(line) : "<br>"}</div>`)
    .join("");
}

/** Reads newline-delimited JSON as it arrives in pieces, calling `onEvent` once per complete line. */
export function createEventReader(onEvent: (event: DraftEvent) => void): { push: (chunk: string) => void; end: () => void } {
  let buffer = "";
  const flush = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as DraftEvent;
      if (parsed && typeof parsed === "object" && typeof parsed.type === "string") onEvent(parsed);
    } catch {
      // A line that is not JSON cannot be shown; the "done" or "error" event decides the outcome.
    }
  };
  return {
    push(chunk) {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        flush(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
      }
    },
    end() {
      flush(buffer);
      buffer = "";
    },
  };
}

/** What webmail sends to the API for one draft. */
export interface ApiDraftPayload {
  action: DraftAction;
  instruction?: string;
  subject?: string;
  draft?: string;
  original?: { from: string; subject: string; text: string };
  sentExamples?: string[];
}

const CUT = "\n[The rest of this message was left out.]";

function byteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/**
 * Keeps one request under the API's body limit (100 KB, measured in bytes, so
 * text in many scripts counts two or three times). The person's own sent
 * emails go first, then the end of the message being answered; the person's
 * own draft and instruction are never shortened.
 */
export function fitPayload(payload: ApiDraftPayload, maxBytes = 90_000): ApiDraftPayload {
  const out: ApiDraftPayload = { ...payload, sentExamples: payload.sentExamples ? [...payload.sentExamples] : undefined, original: payload.original ? { ...payload.original } : undefined };
  while (byteLength(out) > maxBytes && out.sentExamples && out.sentExamples.length > 0) out.sentExamples.pop();
  if (out.sentExamples?.length === 0) delete out.sentExamples;
  if (out.original) {
    let text = out.original.text;
    while (byteLength(out) > maxBytes && text.length > 200) {
      text = text.slice(0, Math.floor(text.length * 0.8));
      out.original = { ...out.original, text: text + CUT };
    }
  }
  return out;
}

/** Shortens text to `max` characters at a line or word break where possible, saying that it did. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = max - CUT.length;
  const slice = text.slice(0, room);
  const breakAt = Math.max(slice.lastIndexOf("\n"), slice.lastIndexOf(" "));
  return `${breakAt > room * 0.8 ? slice.slice(0, breakAt) : slice}${CUT}`;
}
