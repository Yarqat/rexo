/**
 * A minimal XML reader for DMARC aggregate reports.
 *
 * Reports are plain element trees, so this reads elements, text and CDATA
 * and nothing more. Anything that could make a parser fetch, expand or
 * recurse is refused outright: a document type declaration (and with it
 * every external or internal entity) is an error, only the five predefined
 * entities and numeric character references are understood, and depth,
 * element count and input size are capped.
 */

export class XmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'XmlError';
  }
}

export interface XmlNode {
  /** Local name, without any namespace prefix. */
  name: string;
  children: XmlNode[];
  text: string;
}

export const XML_LIMITS = {
  maxDepth: 20,
  maxElements: 1_000_000,
  maxChars: 25 * 1024 * 1024,
};

const PREDEFINED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const NAME = /^[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?/;

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  if (/&(?![^;\s&]{1,10};)/.test(text)) throw new XmlError('A bare "&" is not valid XML.');
  return text.replace(/&([^;\s&]{1,10});/g, (whole, ref: string) => {
    if (ref.startsWith('#x') || ref.startsWith('#X')) {
      const code = Number.parseInt(ref.slice(2), 16);
      if (!Number.isFinite(code) || code > 0x10ffff) throw new XmlError('A character reference is not valid.');
      return String.fromCodePoint(code);
    }
    if (ref.startsWith('#')) {
      const code = Number.parseInt(ref.slice(1), 10);
      if (!Number.isFinite(code) || code > 0x10ffff) throw new XmlError('A character reference is not valid.');
      return String.fromCodePoint(code);
    }
    const value = PREDEFINED[ref];
    if (value === undefined) throw new XmlError(`The entity ${whole} is not allowed.`);
    return value;
  });
}

/** Picks the text encoding from the XML declaration (UTF-8 when there is none). */
export function decodeXmlBytes(data: Buffer): string {
  if (data.length >= 2 && ((data[0] === 0xfe && data[1] === 0xff) || (data[0] === 0xff && data[1] === 0xfe))) {
    return new TextDecoder(data[0] === 0xfe ? 'utf-16be' : 'utf-16le').decode(data);
  }
  const head = data.subarray(0, 200).toString('latin1');
  const declared = /^\s*<\?xml[^>]*encoding\s*=\s*["']([A-Za-z0-9._-]+)["']/i.exec(head)?.[1]?.toLowerCase();
  let label = 'utf-8';
  if (declared) {
    try {
      new TextDecoder(declared);
      label = declared;
    } catch {
      label = 'utf-8';
    }
  }
  return new TextDecoder(label, { fatal: false }).decode(data).replace(/^\uFEFF/, '');
}

export function parseXml(input: string): XmlNode {
  if (input.length > XML_LIMITS.maxChars) throw new XmlError('The XML document is too large.');
  if (/<!DOCTYPE/i.test(input) || /<!ENTITY/i.test(input)) {
    throw new XmlError('XML with a document type declaration is not accepted.');
  }
  const root: XmlNode = { name: '#document', children: [], text: '' };
  const stack: XmlNode[] = [root];
  let elements = 0;
  let i = 0;
  const len = input.length;

  while (i < len) {
    const lt = input.indexOf('<', i);
    const textEnd = lt === -1 ? len : lt;
    if (textEnd > i) {
      const text = input.slice(i, textEnd);
      const current = stack[stack.length - 1] as XmlNode;
      if (stack.length === 1) {
        if (text.trim()) throw new XmlError('Text outside the root element.');
      } else {
        current.text += decodeEntities(text);
      }
    }
    if (lt === -1) break;
    i = lt;

    if (input.startsWith('<?', i)) {
      const end = input.indexOf('?>', i + 2);
      if (end === -1) throw new XmlError('An unfinished processing instruction.');
      i = end + 2;
      continue;
    }
    if (input.startsWith('<!--', i)) {
      const end = input.indexOf('-->', i + 4);
      if (end === -1) throw new XmlError('An unfinished comment.');
      i = end + 3;
      continue;
    }
    if (input.startsWith('<![CDATA[', i)) {
      const end = input.indexOf(']]>', i + 9);
      if (end === -1) throw new XmlError('An unfinished CDATA section.');
      if (stack.length === 1) throw new XmlError('CDATA outside the root element.');
      (stack[stack.length - 1] as XmlNode).text += input.slice(i + 9, end);
      i = end + 3;
      continue;
    }
    if (input.startsWith('<!', i)) throw new XmlError('This kind of XML declaration is not accepted.');

    if (input.startsWith('</', i)) {
      const end = input.indexOf('>', i + 2);
      if (end === -1) throw new XmlError('An unfinished closing tag.');
      const name = localName(input.slice(i + 2, end).trim());
      const open = stack.pop();
      if (!open || stack.length === 0 || open.name !== name) {
        throw new XmlError(`The closing tag </${name}> does not match.`);
      }
      i = end + 1;
      continue;
    }

    const end = findTagEnd(input, i + 1);
    if (end === -1) throw new XmlError('An unfinished tag.');
    const body = input.slice(i + 1, end);
    const selfClosing = body.endsWith('/');
    const match = NAME.exec(body);
    if (!match) throw new XmlError('A tag has no valid name.');
    elements += 1;
    if (elements > XML_LIMITS.maxElements) throw new XmlError('The XML document has too many elements.');
    if (stack.length === 1 && root.children.length > 0) throw new XmlError('More than one root element.');
    const node: XmlNode = { name: localName(match[0]), children: [], text: '' };
    (stack[stack.length - 1] as XmlNode).children.push(node);
    if (!selfClosing) {
      if (stack.length > XML_LIMITS.maxDepth) throw new XmlError('The XML document is nested too deeply.');
      stack.push(node);
    }
    i = end + 1;
  }

  if (stack.length !== 1) throw new XmlError('The XML document ends before every element is closed.');
  const top = root.children[0];
  if (!top) throw new XmlError('The XML document is empty.');
  return top;
}

/** The end of a start tag, skipping ">" inside quoted attribute values. */
function findTagEnd(input: string, from: number): number {
  let quote: string | null = null;
  for (let j = from; j < input.length; j += 1) {
    const ch = input[j];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return j;
    } else if (ch === '<') {
      return -1;
    }
  }
  return -1;
}

function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon === -1 ? name : name.slice(colon + 1);
}

export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((c) => c.name === name);
}

export function childrenNamed(node: XmlNode | undefined, name: string): XmlNode[] {
  return node ? node.children.filter((c) => c.name === name) : [];
}

/** Trimmed text of the element at `path` below `node`, or ''. */
export function textAt(node: XmlNode | undefined, ...path: string[]): string {
  let current = node;
  for (const name of path) current = child(current, name);
  return current ? current.text.trim() : '';
}
