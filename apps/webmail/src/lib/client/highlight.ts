/**
 * Search matches are marked with the Rexo highlighter in the list and in
 * the open message. These helpers find the words to mark and split text
 * around them; nothing here builds HTML from strings.
 */
import type { SearchQuery } from "@/lib/shared/types";

/** The words a search looked for, longest first so "harbour hall" wins over "hall". */
export function searchTerms(search: SearchQuery): string[] {
  const raw = [search.text, search.subject, search.body, search.from, search.to].filter((x): x is string => !!x);
  const terms = new Set<string>();
  for (const part of raw) {
    for (const m of part.matchAll(/"([^"]+)"|(\S+)/g)) {
      const term = (m[1] ?? m[2] ?? "").trim();
      // Single letters would paint every line yellow.
      if (term.length >= 2) terms.add(term.toLowerCase());
    }
  }
  return [...terms].sort((a, b) => b.length - a.length).slice(0, 12);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function termPattern(terms: string[]): RegExp | null {
  if (terms.length === 0) return null;
  return new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
}

export interface Segment {
  text: string;
  match: boolean;
}

/** Splits text into plain and matching pieces, in order. */
export function splitMatches(text: string, terms: string[]): Segment[] {
  const pattern = termPattern(terms);
  if (!pattern || !text) return [{ text, match: false }];
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    const start = m.index ?? 0;
    if (start > last) out.push({ text: text.slice(last, start), match: false });
    out.push({ text: m[0], match: true });
    last = start + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), match: false });
  return out;
}

/**
 * Marks matches inside a rendered message (the reading frame's document).
 * Works on text nodes only, so the message's own markup is left as it is.
 * Returns how many matches were marked.
 */
export function highlightDocument(doc: Document, terms: string[], style: string): number {
  const pattern = termPattern(terms);
  if (!pattern || !doc.body) return 0;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      if (!parent || ["SCRIPT", "STYLE", "MARK", "TEXTAREA"].includes(parent.tagName)) return NodeFilter.FILTER_REJECT;
      pattern.lastIndex = 0;
      return pattern.test(node.nodeValue ?? "") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  const nodes: Text[] = [];
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  let count = 0;
  for (const node of nodes) {
    const fragment = doc.createDocumentFragment();
    for (const seg of splitMatches(node.nodeValue ?? "", terms)) {
      if (!seg.match) {
        fragment.appendChild(doc.createTextNode(seg.text));
        continue;
      }
      const mark = doc.createElement("mark");
      mark.setAttribute("style", style);
      mark.textContent = seg.text;
      fragment.appendChild(mark);
      count += 1;
    }
    node.parentNode?.replaceChild(fragment, node);
  }
  return count;
}
