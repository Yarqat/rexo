/**
 * Layouts a new design can start from. Plain and original: placeholder text
 * that says what to write, and image blocks left empty for your own pictures.
 */

import { type Block, type BlockType, type DesignKind, type DesignStyle, type EmailDesign, defaultStyle, newBlock } from "./email-design";

type Make = () => string;

function b<T extends BlockType>(type: T, id: Make, patch: Partial<Extract<Block, { type: T }>> = {}): Extract<Block, { type: T }> {
  return { ...(newBlock(type, id()) as Extract<Block, { type: T }>), ...patch };
}

function design(blocks: Block[], id: Make, style: Partial<DesignStyle> = {}): EmailDesign {
  return { version: 1, style: { ...defaultStyle(), ...style }, blocks: [...blocks, newBlock("footer", id())] };
}

export interface Starter {
  id: string;
  name: string;
  description: string;
  build: (id: Make) => EmailDesign;
}

export const STARTERS: Starter[] = [
  {
    id: "blank",
    name: "Blank",
    description: "Only the footer. Add blocks from the left.",
    build: (id) => design([], id),
  },
  {
    id: "announcement",
    name: "Announcement",
    description: "One big message and one button.",
    build: (id) =>
      design(
        [
          b("image", id, { paddingTop: 0, paddingBottom: 8 }),
          b("heading", id, { text: "Something new is here", level: 1, align: "center", paddingTop: 24 }),
          b("text", id, {
            align: "center",
            html: "<p>Hello {{ first_name | there }},</p><p>Say in two or three sentences what is new and why it matters to the reader.</p>",
          }),
          b("button", id, { label: "See what is new", align: "center", paddingTop: 20, paddingBottom: 28 }),
        ],
        id,
      ),
  },
  {
    id: "newsletter",
    name: "Newsletter",
    description: "An introduction, two stories side by side and a quote.",
    build: (id) =>
      design(
        [
          b("heading", id, { text: "{{ list_name }}", level: 3, align: "left", color: "#5b6577", paddingTop: 24, paddingBottom: 0 }),
          b("heading", id, { text: "This month in short", level: 1, paddingTop: 8 }),
          b("text", id, { html: "<p>Hello {{ first_name | there }},</p><p>A short note on what is in this issue.</p>" }),
          b("divider", id),
          {
            ...b("columns", id),
            columns: [
              [
                b("image", id, { paddingTop: 0 }),
                b("heading", id, { text: "First story", level: 3 }),
                b("text", id, { html: "<p>Two or three lines that make people want to read on.</p>" }),
                b("button", id, { label: "Read more", paddingTop: 4 }),
              ],
              [
                b("image", id, { paddingTop: 0 }),
                b("heading", id, { text: "Second story", level: 3 }),
                b("text", id, { html: "<p>Two or three lines that make people want to read on.</p>" }),
                b("button", id, { label: "Read more", paddingTop: 4 }),
              ],
            ],
          },
          b("divider", id),
          b("quote", id, { text: "A line from a reader, a customer or someone on the team.", cite: "Their name" }),
          b("social", id, { paddingTop: 20 }),
        ],
        id,
      ),
  },
  {
    id: "product-update",
    name: "Product update",
    description: "What changed, with a picture for each change.",
    build: (id) =>
      design(
        [
          b("heading", id, { text: "What changed this month", level: 1, paddingTop: 28 }),
          b("text", id, { html: "<p>Hello {{ first_name | there }}, here is what is new and improved.</p>" }),
          b("imageText", id, { html: "<p><strong>The first change</strong></p><p>What it does and who it helps.</p>" }),
          b("imageText", id, { imageSide: "right", html: "<p><strong>The second change</strong></p><p>What it does and who it helps.</p>" }),
          b("text", id, { html: "<p>Smaller fixes:</p><ul><li>One small improvement</li><li>Another small improvement</li></ul>" }),
          b("button", id, { label: "Read the full notes", paddingBottom: 28 }),
        ],
        id,
      ),
  },
  {
    id: "plain-letter",
    name: "Plain letter",
    description: "Reads like a personal email: text only.",
    build: (id) =>
      design(
        [
          b("text", id, {
            paddingTop: 28,
            html: "<p>Hello {{ first_name | there }},</p><p>Write the way you would write to one person. Short paragraphs, one idea each.</p><p>If there is something you would like the reader to do, say it plainly and add a <a href=\"https://example.com\">link</a>.</p><p>Thank you,<br>Your name</p>",
          }),
        ],
        id,
        { pageBackground: "#ffffff", padding: 24, contentWidth: 560 },
      ),
  },
];

/** An automatic reply has no footer. */
function reply(blocks: Block[], style: Partial<DesignStyle> = {}): EmailDesign {
  return { version: 1, style: { ...defaultStyle(), ...style }, blocks };
}

/** Layouts for an automatic reply (designer kind "reply"). */
export const REPLY_STARTERS: Starter[] = [
  {
    id: "reply-simple",
    name: "Simple note",
    description: "A heading, a few lines and your signature.",
    build: (id) =>
      reply([
        b("heading", id, { text: "Thanks for your message", level: 2, paddingTop: 24 }),
        b("text", id, { html: "<p>I am away at the moment and will reply when I am back.</p>" }),
        b("signature", id, { paddingTop: 16, paddingBottom: 24 }),
      ]),
  },
  {
    id: "reply-away",
    name: "Away, with a contact",
    description: "When you are back, and who to write to meanwhile.",
    build: (id) =>
      reply([
        b("heading", id, { text: "I am out of the office", level: 2, paddingTop: 24 }),
        b("text", id, { html: "<p>Thank you for writing. I am away until <strong>the date you return</strong> and will answer when I am back.</p>" }),
        b("divider", id),
        b("text", id, { html: "<p>If it cannot wait, please write to my colleague.</p>" }),
        b("button", id, { label: "Write to my colleague", paddingBottom: 20 }),
        b("signature", id, { paddingBottom: 24 }),
      ]),
  },
  {
    id: "reply-branded",
    name: "With a picture",
    description: "Your logo or a photo on top, then the message.",
    build: (id) =>
      reply([
        b("image", id, { width: 40, paddingTop: 24 }),
        b("heading", id, { text: "Thanks for getting in touch", level: 2, align: "center" }),
        b("text", id, { align: "center", html: "<p>We have your message and will reply within one working day.</p>" }),
        b("signature", id, { paddingBottom: 24 }),
      ]),
  },
];

export function startersFor(kind: DesignKind): Starter[] {
  return kind === "reply" ? REPLY_STARTERS : STARTERS;
}
