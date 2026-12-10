import { createHash } from "node:crypto";

/**
 * Conversation grouping from the standard headers (RFC 5322 Message-ID,
 * In-Reply-To, References). Two messages share a thread when one names the
 * other, or both name a common ancestor. Subjects are never used: "Re: Hello"
 * from two unrelated people is not one conversation.
 */

export interface Threadable {
  /** Unique handle for the message, e.g. "INBOX:42". */
  key: string;
  messageId: string;
  inReplyTo: string;
  references: string[];
}

/** Pulls every `<id@host>` out of a header value, lowercased, without the brackets. */
export function parseMessageIds(value: string | undefined | null): string[] {
  if (!value) return [];
  const ids: string[] = [];
  const pattern = /<([^<>\s]+)>/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    const id = match[1]!.toLowerCase();
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

export function normaliseMessageId(value: string | undefined | null): string {
  return parseMessageIds(value)[0] ?? "";
}

/** Returns key → thread id. Thread ids are stable for the same set of linked message ids. */
export function assignThreads(messages: Threadable[]): Map<string, string> {
  const parent = new Map<string, string>();

  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root)!;
    // Path compression keeps long reply chains cheap.
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const add = (x: string) => {
    if (!parent.has(x)) parent.set(x, x);
  };
  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    // The lexically smaller node wins so the result does not depend on input order.
    if (ra < rb) parent.set(rb, ra);
    else parent.set(ra, rb);
  };

  const nodeOf = new Map<string, string>();
  for (const m of messages) {
    // A message without a Message-ID still needs a node of its own.
    const self = m.messageId ? `id:${m.messageId}` : `key:${m.key}`;
    nodeOf.set(m.key, self);
    add(self);
    const linked = [...m.references, ...(m.inReplyTo ? [m.inReplyTo] : [])];
    for (const ref of linked) {
      if (!ref || ref === m.messageId) continue;
      const node = `id:${ref}`;
      add(node);
      union(self, node);
    }
  }

  const result = new Map<string, string>();
  for (const m of messages) {
    const root = find(nodeOf.get(m.key)!);
    result.set(m.key, createHash("sha1").update(root).digest("hex").slice(0, 16));
  }
  return result;
}
