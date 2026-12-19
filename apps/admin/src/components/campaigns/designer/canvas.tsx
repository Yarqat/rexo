"use client";

import { ChevronDown, ChevronUp, Copy, GripVertical, ImagePlus, Share2, Signature, Trash2 } from "lucide-react";
import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState } from "react";
import { cx } from "../../ui";
import { BLOCK_META } from "./blocks";
import { type Block, type BlockType, type ColumnsBlock, type DesignKind, type DesignStyle, type EmailDesign, FONTS, columnWidths, renderBlockContent, sanitizeHtml } from "./email-design";
import { type Action, type ContainerRef, ROOT, canDrop, containerKey } from "./state";

/** What is being dragged: a new block from the palette, a block already in the message, or a picture file. */
export type DragInfo = { kind: "new"; blockType: BlockType } | { kind: "move"; id: string; blockType: BlockType } | { kind: "file" };

export interface DesignerContext {
  design: EmailDesign;
  selectedId: string | null;
  select: (id: string | null) => void;
  dispatch: (action: Action) => void;
  drag: DragInfo | null;
  setDrag: (drag: DragInfo | null) => void;
  /** Adds a new block of a type at a place (palette drop or click). */
  addBlock: (type: BlockType, at: { container: ContainerRef; index: number }) => void;
  duplicate: (id: string) => void;
  remove: (id: string) => void;
  /** A picture file dropped on the canvas. */
  dropFile: (file: File, at: { container: ContainerRef; index: number }) => void;
  /** Ids of image blocks whose picture is uploading. */
  uploading: Set<string>;
  announce: (message: string) => void;
  device: "desktop" | "mobile";
  /** "campaign" (merge fields, the footer) or "reply" (an automatic reply: the person's signature instead). */
  kind: DesignKind;
  /** Automatic replies: the person's saved signatures, for the signature block. */
  signatures: (() => Promise<SavedSignature[]>) | null;
}

/** A signature the person saved (webmail), offered by the signature block. */
export interface SavedSignature {
  id: string;
  name: string;
  html: string;
  /**
   * Makes the HTML that goes into the block, for example with its pictures
   * moved to addresses anyone can load. Without it, `html` is used as it is.
   */
  prepare?: () => Promise<string>;
}

export const Ctx = createContext<DesignerContext | null>(null);

export function useDesigner(): DesignerContext {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useDesigner outside the designer");
  return ctx;
}

const MOBILE_WIDTH = 375;

/** Stacks columns in the canvas's phone view the way the media query does in mail apps. */
const CANVAS_CSS = `
.rx-canvas-mobile .rx-col{display:block!important;width:100%!important;max-width:100%!important;padding-left:0!important;padding-right:0!important}
.rx-canvas-mobile .rx-col-next{padding-top:16px!important}
.rx-canvas-mobile .rx-col img,.rx-canvas-mobile .rx-stacked img{max-width:100%!important}
.rx-canvas a{cursor:default}
`;

export function Canvas() {
  const { design, select, setDrag, device } = useDesigner();
  const s = design.style;
  const mobile = device === "mobile";
  const width = mobile ? MOBILE_WIDTH : s.contentWidth;
  const pad = mobile ? Math.min(s.padding, 20) : s.padding;
  const blocks = design.blocks.filter((b) => b.type !== "footer");
  const footer = design.blocks.find((b) => b.type === "footer");
  const [dropKey, setDropKey] = useState<string | null>(null);

  return (
    <div
      className={cx("rx-canvas min-h-full px-3 py-8 sm:px-6", mobile && "rx-canvas-mobile")}
      style={{ backgroundColor: s.pageBackground }}
      onClick={() => select(null)}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropKey(null);
      }}
      onDrop={() => {
        setDropKey(null);
        setDrag(null);
      }}
    >
      <style>{CANVAS_CSS}</style>
      <div
        className={cx("mx-auto shadow-[0_1px_2px_rgba(15,22,38,0.06),0_12px_32px_-12px_rgba(15,22,38,0.18)] transition-[max-width] duration-300", mobile && "rounded-[1.25rem] ring-8 ring-ink/85")}
        style={{ maxWidth: width, backgroundColor: s.contentBackground, fontFamily: FONTS[s.fontFamily].stack, color: s.textColor }}
      >
        <BlockList container={ROOT} blocks={blocks} width={width - 2 * pad} pad={pad} dropKey={dropKey} setDropKey={setDropKey} root>
          {footer ? <CanvasBlock block={footer} index={blocks.length} count={blocks.length} width={width - 2 * pad} pad={pad} /> : null}
        </BlockList>
      </div>
    </div>
  );
}

function DropLine({ active }: { active: boolean }) {
  return (
    <div aria-hidden className={cx("pointer-events-none relative z-20 h-0 transition-opacity", active ? "opacity-100" : "opacity-0")}>
      <div className="absolute inset-x-1 -top-[2px] h-[4px] rounded-full bg-brand shadow-[0_0_0_3px_rgba(31,91,255,0.15)]">
        <span className="absolute -left-1 -top-[3px] size-2.5 rounded-full border-2 border-brand bg-surface" />
        <span className="absolute -right-1 -top-[3px] size-2.5 rounded-full border-2 border-brand bg-surface" />
      </div>
    </div>
  );
}

function BlockList({
  container,
  blocks,
  width,
  pad,
  dropKey,
  setDropKey,
  root = false,
  children,
}: {
  container: ContainerRef;
  blocks: Block[];
  width: number;
  pad: number;
  dropKey: string | null;
  setDropKey: (key: string | null) => void;
  root?: boolean;
  children?: React.ReactNode;
}) {
  const { drag, dispatch, setDrag, addBlock, dropFile } = useDesigner();
  const ref = useRef<HTMLDivElement>(null);
  const key = containerKey(container);
  const accepts = (info: DragInfo | null) => {
    if (!info) return false;
    if (info.kind === "file") return canDrop("image", container);
    if (info.kind === "move" && container.kind === "column" && container.blockId === info.id) return false;
    return canDrop(info.blockType, container);
  };

  const indexAt = (clientY: number): number => {
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(":scope > [data-drop-item]") ?? []);
    for (let i = 0; i < items.length; i++) {
      const rect = items[i]!.getBoundingClientRect();
      if (clientY < rect.top + rect.height / 2) return i;
    }
    return items.length;
  };

  const activeIndex = dropKey?.startsWith(`${key}@`) ? Number(dropKey.slice(key.length + 1)) : -1;
  const empty = blocks.length === 0;

  return (
    <div
      ref={ref}
      className={cx("relative", !root && "min-h-full")}
      onDragOver={(e) => {
        const info: DragInfo | null = drag ?? (e.dataTransfer.types.includes("Files") ? { kind: "file" } : null);
        if (!accepts(info)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = info?.kind === "move" ? "move" : "copy";
        const next = `${key}@${indexAt(e.clientY)}`;
        if (next !== dropKey) setDropKey(next);
      }}
      onDrop={(e) => {
        const info: DragInfo | null = drag ?? (e.dataTransfer.types.includes("Files") ? { kind: "file" } : null);
        if (!accepts(info) || !info) return;
        e.preventDefault();
        e.stopPropagation();
        const at = { container, index: indexAt(e.clientY) };
        if (info.kind === "new") addBlock(info.blockType, at);
        else if (info.kind === "move") dispatch({ type: "move", id: info.id, to: at });
        else {
          const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/"));
          if (file) dropFile(file, at);
        }
        setDropKey(null);
        setDrag(null);
      }}
    >
      {blocks.map((block, i) => (
        <Fragment key={block.id}>
          <DropLine active={activeIndex === i} />
          <CanvasBlock block={block} index={i} count={blocks.length} width={width} pad={pad} dropKey={dropKey} setDropKey={setDropKey} />
        </Fragment>
      ))}
      <DropLine active={activeIndex === blocks.length && !(empty && !root)} />
      {empty && root ? (
        <div className="mx-4 my-6 rounded-xl border-2 border-dashed border-[#0f162633] px-4 py-10 text-center text-sm text-[#5b6577]">
          Drag blocks here from the left, or click a block to add it.
        </div>
      ) : null}
      {empty && !root ? (
        <div
          className={cx(
            "flex min-h-24 items-center justify-center rounded-lg border-2 border-dashed px-3 py-6 text-center text-xs transition-colors",
            activeIndex === 0 ? "border-[#1f5bff] bg-[#1f5bff14] text-[#1a4fe0]" : "border-[#0f162633] text-[#5b6577]",
          )}
        >
          Drop blocks here
        </div>
      ) : null}
      {children}
    </div>
  );
}

function Placeholder({ icon: Icon, children }: { icon: React.ComponentType<{ className?: string }>; children: React.ReactNode }) {
  return (
    // Fixed light colours: this sits on the message, which is light whatever the panel's theme.
    <div className="flex min-h-28 flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-[#0f162633] bg-[#0f162608] px-4 py-6 text-center text-xs font-medium text-[#5b6577]">
      <Icon className="size-5" />
      {children}
    </div>
  );
}

const IMAGE_PLACEHOLDER =
  '<div style="display:flex;min-height:120px;align-items:center;justify-content:center;border:2px dashed rgba(15,22,38,0.2);border-radius:8px;font:500 12px/1.4 system-ui,sans-serif;color:#5b6577;text-align:center;padding:12px">Add a picture</div>';

/** The HTML block, shown in a frame that runs nothing, so pasted HTML cannot touch the panel. */
function HtmlPreview({ html, style }: { html: string; style: DesignStyle }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(40);
  const doc = useMemo(
    () =>
      `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;overflow:hidden;display:flow-root}</style></head><body>${renderBlockContent({ id: "x", type: "html", html, paddingTop: 0, paddingBottom: 0, background: "" }, style, 600)}</body></html>`,
    [html, style],
  );
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let observer: ResizeObserver | null = null;
    const measure = () => {
      const body = frame.contentDocument?.body;
      if (!body) return;
      setHeight(Math.max(24, body.scrollHeight));
      // Pictures and fonts can arrive after load; follow the content's real height.
      if (typeof ResizeObserver !== "undefined") {
        observer?.disconnect();
        observer = new ResizeObserver(() => setHeight(Math.max(24, body.scrollHeight)));
        observer.observe(body);
      }
    };
    frame.addEventListener("load", measure);
    measure();
    return () => {
      frame.removeEventListener("load", measure);
      observer?.disconnect();
    };
  }, [doc]);
  return <iframe ref={ref} title="HTML block" sandbox="allow-same-origin" srcDoc={doc} className="pointer-events-none block w-full border-0" style={{ height }} />;
}

function BlockContent({ block, width }: { block: Block; width: number }) {
  const { design, uploading } = useDesigner();
  const style = design.style;
  const html = useMemo(
    () => (block.type === "columns" || block.type === "html" || block.type === "signature" ? "" : renderBlockContent(block, style, width)),
    [block, style, width],
  );
  if (block.type === "html") return <HtmlPreview html={block.html} style={style} />;
  if (block.type === "signature") {
    // Cleaned like the HTML block, and shown the same way.
    return sanitizeHtml(block.html, "block").trim() ? <HtmlPreview html={block.html} style={style} /> : <Placeholder icon={Signature}>Insert one of your signatures in the settings</Placeholder>;
  }
  if (block.type === "image" && !html) {
    return <Placeholder icon={ImagePlus}>{uploading.has(block.id) ? "Uploading the picture…" : block.src ? "This address cannot be used for a picture" : "Add a picture in the settings, or drop a file here"}</Placeholder>;
  }
  if (block.type === "social" && !html) return <Placeholder icon={Share2}>Add the addresses of your pages in the settings</Placeholder>;
  if (block.type === "imageText" && !block.src) {
    // The first column is the picture's; show where it goes.
    const withSlot = html.replace(/(<td class="rx-col"[^>]*>)&nbsp;(<\/td>)/, `$1${IMAGE_PLACEHOLDER}$2`);
    return <div dangerouslySetInnerHTML={{ __html: withSlot }} />;
  }
  if (block.type === "text" && !sanitizeHtml(block.html, "inline").replace(/<[^>]+>/g, "").trim()) {
    return <p className="text-sm italic text-[#5b6577]">Empty text. Write something in the settings.</p>;
  }
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}

function ColumnsView({ block, width, dropKey, setDropKey }: { block: ColumnsBlock; width: number; dropKey: string | null; setDropKey: (k: string | null) => void }) {
  const widths = columnWidths(block);
  const n = block.columns.length;
  const { selectedId, drag, device } = useDesigner();
  const outline = selectedId === block.id || drag !== null;
  return (
    <div className={cx("flex", device === "mobile" ? "flex-col gap-4" : "flex-row")} style={device === "mobile" ? undefined : { columnGap: block.gap }}>
      {block.columns.map((children, i) => {
        const colWidth = Math.round(((width - block.gap * (n - 1)) * (widths[i] ?? 50)) / 100);
        return (
          <div
            key={i}
            className={cx("min-w-0 rounded-md transition-[outline-color]", device === "mobile" && "rx-stacked", outline ? "outline-1 outline-dashed outline-offset-2 outline-brand/40" : "outline-0")}
            style={{ flex: `${widths[i] ?? 50} 1 0%` }}
          >
            <BlockList container={{ kind: "column", blockId: block.id, column: i }} blocks={children} width={colWidth} pad={0} dropKey={dropKey} setDropKey={setDropKey} />
          </div>
        );
      })}
    </div>
  );
}

function CanvasBlock({
  block,
  index,
  count,
  width,
  pad,
  dropKey = null,
  setDropKey = () => undefined,
}: {
  block: Block;
  index: number;
  count: number;
  width: number;
  pad: number;
  dropKey?: string | null;
  setDropKey?: (key: string | null) => void;
}) {
  const { selectedId, select, dispatch, drag, setDrag, duplicate, remove, announce } = useDesigner();
  const selected = selectedId === block.id;
  const footer = block.type === "footer";
  const meta = BLOCK_META[block.type];
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (selected && ref.current && document.activeElement !== ref.current && !ref.current.contains(document.activeElement)) {
      ref.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [selected]);

  const move = (delta: -1 | 1) => {
    dispatch({ type: "moveBy", id: block.id, delta });
    announce(`${meta.label} moved ${delta === -1 ? "up" : "down"}.`);
    requestAnimationFrame(() => ref.current?.focus());
  };
  const focusSibling = (delta: -1 | 1) => {
    const all = Array.from(document.querySelectorAll<HTMLElement>("[data-block-wrapper]"));
    const at = all.indexOf(ref.current as HTMLElement);
    all[at + delta]?.focus();
  };

  const canUp = !footer && index > 0;
  const canDown = !footer && index < count - 1;
  const align = "align" in block ? block.align : undefined;

  return (
    <div
      ref={ref}
      data-drop-item={footer ? undefined : ""}
      data-block-wrapper=""
      tabIndex={0}
      role="group"
      aria-roledescription="block"
      aria-label={`${meta.label}${footer ? "" : `, ${index + 1} of ${count}`}${selected ? ", selected" : ""}`}
      draggable={!footer}
      onDragStart={(e) => {
        e.stopPropagation();
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", meta.label);
        setDrag({ kind: "move", id: block.id, blockType: block.type });
      }}
      onDragEnd={() => {
        setDrag(null);
        setDropKey(null);
      }}
      onClick={(e) => {
        e.stopPropagation();
        if ((e.target as Element).closest("a")) e.preventDefault();
        select(block.id);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        const mod = e.metaKey || e.ctrlKey;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          select(block.id);
        } else if (e.altKey && e.key === "ArrowUp") {
          e.preventDefault();
          if (canUp) move(-1);
        } else if (e.altKey && e.key === "ArrowDown") {
          e.preventDefault();
          if (canDown) move(1);
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          focusSibling(e.key === "ArrowUp" ? -1 : 1);
        } else if ((e.key === "Delete" || e.key === "Backspace") && !footer) {
          e.preventDefault();
          focusSibling(1);
          remove(block.id);
        } else if (mod && e.key.toLowerCase() === "d" && !footer) {
          e.preventDefault();
          duplicate(block.id);
        } else if (e.key === "Escape") {
          select(null);
        }
      }}
      className={cx(
        "group/block relative outline-none transition-[box-shadow,opacity]",
        selected ? "z-10 shadow-[inset_0_0_0_2px_var(--brand)]" : "hover:shadow-[inset_0_0_0_1px_rgba(31,91,255,0.55)]",
        "focus-visible:shadow-[inset_0_0_0_2px_var(--brand)]",
        drag?.kind === "move" && drag.id === block.id && "opacity-35",
        !footer && "cursor-grab active:cursor-grabbing",
      )}
      style={{
        padding: `${block.paddingTop}px ${pad}px ${block.paddingBottom}px`,
        backgroundColor: block.background || undefined,
        textAlign: align,
      }}
    >
      {selected ? (
        <span className="pointer-events-none absolute -top-[22px] left-0 z-20 inline-flex h-[22px] items-center gap-1 rounded-t-md bg-brand px-2 text-[0.6875rem] font-semibold text-white">
          {!footer ? <GripVertical className="size-3" aria-hidden /> : null}
          {meta.label}
          {footer ? " · always included" : ""}
        </span>
      ) : (
        <span className="pointer-events-none absolute -top-[20px] left-0 z-20 hidden h-5 items-center rounded-t-md bg-brand/80 px-1.5 text-[0.625rem] font-semibold text-white group-hover/block:inline-flex">
          {meta.label}
        </span>
      )}
      {selected && !footer ? (
        <div className="absolute -top-[17px] right-2 z-30 flex items-center gap-0.5 rounded-lg border border-line bg-surface p-0.5 shadow-lift" onClick={(e) => e.stopPropagation()}>
          <ToolbarButton label="Move up (Alt+Up)" icon={ChevronUp} disabled={!canUp} onClick={() => move(-1)} />
          <ToolbarButton label="Move down (Alt+Down)" icon={ChevronDown} disabled={!canDown} onClick={() => move(1)} />
          <ToolbarButton label="Duplicate (Ctrl+D)" icon={Copy} onClick={() => duplicate(block.id)} />
          <ToolbarButton label="Delete (Delete)" icon={Trash2} onClick={() => remove(block.id)} />
        </div>
      ) : null}
      {block.type === "columns" ? <ColumnsView block={block} width={width} dropKey={dropKey} setDropKey={setDropKey} /> : <BlockContent block={block} width={width} />}
    </div>
  );
}

function ToolbarButton({ label, icon: Icon, onClick, disabled }: { label: string; icon: React.ComponentType<{ className?: string }>; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-7 place-items-center rounded-md text-muted transition-colors hover:bg-blush hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent"
    >
      <Icon className="size-4" aria-hidden />
    </button>
  );
}
