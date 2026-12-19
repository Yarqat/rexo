import {
  Code,
  Columns2,
  Heading,
  Image as ImageIcon,
  LayoutPanelLeft,
  type LucideIcon,
  Minus,
  MousePointerClick,
  MoveVertical,
  PanelBottom,
  Quote,
  Share2,
  Signature,
  Type,
} from "lucide-react";
import type { BlockType, DesignKind } from "./email-design";

/** How each kind of block is named and pictured in the designer. */
export const BLOCK_META: Record<BlockType, { label: string; icon: LucideIcon; description: string }> = {
  heading: { label: "Heading", icon: Heading, description: "A title or section heading" },
  text: { label: "Text", icon: Type, description: "Paragraphs, lists and links" },
  image: { label: "Image", icon: ImageIcon, description: "A picture, with an optional link" },
  button: { label: "Button", icon: MousePointerClick, description: "A link that stands out" },
  divider: { label: "Divider", icon: Minus, description: "A thin line between parts" },
  spacer: { label: "Spacer", icon: MoveVertical, description: "Empty space" },
  columns: { label: "Columns", icon: Columns2, description: "Two or three side by side" },
  imageText: { label: "Image and text", icon: LayoutPanelLeft, description: "A picture beside a few lines" },
  social: { label: "Social links", icon: Share2, description: "Your website and profiles" },
  quote: { label: "Quote", icon: Quote, description: "Words from someone, set apart" },
  html: { label: "HTML", icon: Code, description: "Your own HTML, cleaned on save" },
  footer: { label: "Footer", icon: PanelBottom, description: "Unsubscribe link and postal address" },
  signature: { label: "Signature", icon: Signature, description: "Your saved email signature" },
};

/** The order of the palette. The footer is not in it: every design has exactly one. */
export const PALETTE: BlockType[] = ["heading", "text", "image", "button", "imageText", "columns", "divider", "spacer", "social", "quote", "html"];

/** An automatic reply: no footer, no HTML block, and the person's signature. */
export const REPLY_PALETTE: BlockType[] = ["heading", "text", "image", "button", "signature", "imageText", "columns", "divider", "spacer", "social", "quote"];

export function paletteFor(kind: DesignKind): BlockType[] {
  return kind === "reply" ? REPLY_PALETTE : PALETTE;
}
