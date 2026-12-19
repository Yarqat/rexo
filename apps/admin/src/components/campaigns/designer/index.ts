/**
 * The email designer for campaign messages and templates.
 *
 *   <EmailDesigner value={design} onChange={(design, html) => ...} images={...} />
 *     The drag-and-drop designer itself; fills its parent.
 *
 *   <MessageBodyEditor value={{ html, design }} onChange={...} organizationId={...} />
 *     A message body field: "Design visually" (thumbnail + full-screen
 *     designer) or "Write HTML". Use this in forms.
 *
 *   renderDesign(design): string
 *     The pure renderer, the same code the API runs on save
 *     (apps/api/src/campaigns/lib/email-design.ts is an identical copy).
 *
 * EmailDesign (email-design.ts) is the stored JSON: { version: 1, style, blocks }.
 */

export { type DesignerImages, EmailDesigner, type EmailDesignerProps } from "./designer";
export { DesignThumb, type MessageBody, MessageBodyEditor } from "./body-editor";
export {
  type Block,
  type BlockType,
  type DesignStyle,
  type EmailDesign,
  designIssues,
  emptyDesign,
  normalizeDesign,
  renderDesign,
} from "./email-design";
export { STARTERS } from "./starters";
