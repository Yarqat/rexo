"use client";

import { CircleAlert, Eye, Monitor, Pencil, Redo2, Smartphone, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { cx } from "../../ui";
import { BLOCK_META } from "./blocks";
import { Canvas, Ctx, type DesignerContext, type DragInfo, type SavedSignature } from "./canvas";
import { type Block, type BlockType, type DesignKind, type EmailDesign, designIssues, newBlock, normalizeDesign, renderDesign } from "./email-design";
import { Inspector, type InspectorImages, type RecentImage } from "./inspector";
import { Palette } from "./palette";
import { startersFor } from "./starters";
import { type Action, type ContainerRef, ROOT, canDrop, cloneBlock, findBlock, historyReducer, initialHistory, makeId } from "./state";

/** Where pictures go. The designer itself knows nothing about the API. */
export interface DesignerImages {
  /** Stores the file and resolves with an address recipients can load. */
  upload: (file: File) => Promise<{ url: string; width: number | null; height: number | null }>;
  /** Pictures uploaded before, newest first. */
  recent?: () => Promise<RecentImage[]>;
}

export interface EmailDesignerProps {
  /** The design to edit. A new object from outside (not one this component emitted) starts over with it. */
  value: EmailDesign;
  /** Called after every change with the design and the HTML rendered from it (renderDesign). */
  onChange: (design: EmailDesign, html: string) => void;
  /** Picture uploads; without it, pictures can only be added by address. */
  images?: DesignerImages;
  /** Shown at the right end of the toolbar, for example a Done button. */
  actions?: React.ReactNode;
  title?: string;
  /** "campaign" (the default) or "reply" for an automatic reply (no footer or merge fields; a signature block). */
  kind?: DesignKind;
  /** Automatic replies: the person's saved signatures, offered by the signature block. */
  signatures?: () => Promise<SavedSignature[]>;
}

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_IMAGE = 2 * 1024 * 1024;

export function checkImageFile(file: File): string | null {
  if (!IMAGE_TYPES.includes(file.type)) return "Use a PNG, JPEG, GIF or WebP picture.";
  if (file.size > MAX_IMAGE) return `That picture is ${(file.size / 1024 / 1024).toFixed(1)} MB. Pictures can be at most 2 MB.`;
  return null;
}

/**
 * The drag-and-drop email designer. Fills its parent (give it a height);
 * from tablet width up it shows blocks, the message and settings side by side.
 */
export function EmailDesigner({ value, onChange, images, actions, title = "Design the message", kind = "campaign", signatures }: EmailDesignerProps) {
  const options = useMemo(() => ({ kind }), [kind]);
  const [history, dispatch] = useReducer((state: ReturnType<typeof initialHistory>, action: Action) => historyReducer(state, action), value, (v) =>
    initialHistory(normalizeDesign(v, { kind })),
  );
  const design = history.present;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drag, setDrag] = useState<DragInfo | null>(null);
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");
  const [view, setView] = useState<"edit" | "preview">("edit");
  const [uploading, setUploading] = useState<Set<string>>(() => new Set());
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  // Report changes up; take a new design from outside.
  const emitted = useRef<EmailDesign>(design);
  const received = useRef<EmailDesign>(value);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  useEffect(() => {
    if (design === emitted.current) return;
    emitted.current = design;
    onChangeRef.current(design, renderDesign(design, options));
  }, [design, options]);
  useEffect(() => {
    if (value === received.current || value === emitted.current) {
      received.current = value;
      return;
    }
    received.current = value;
    const fresh = normalizeDesign(value, options);
    emitted.current = fresh;
    dispatch({ type: "reset", design: fresh });
  }, [value, options]);

  // A selected block that no longer exists (undo, removal) is let go.
  const selected = selectedId && findBlock(design, selectedId) ? selectedId : null;

  const announce = useCallback((message: string) => setAnnouncement(message), []);

  /** Where a block added by click goes: after the selected block when it may sit there, else at the end. */
  const placeAfterSelection = useCallback(
    (type: BlockType): { container: ContainerRef; index: number } => {
      const found = selected ? findBlock(design, selected) : null;
      if (found && found.block.type !== "footer" && canDrop(type, found.container)) return { container: found.container, index: found.index + 1 };
      return { container: ROOT, index: design.blocks.length };
    },
    [design, selected],
  );

  const addBlock = useCallback(
    (type: BlockType, at: { container: ContainerRef; index: number }) => {
      const block = newBlock(type, makeId());
      dispatch({ type: "insert", block, at });
      setSelectedId(block.id);
      announce(`${BLOCK_META[type].label} block added.`);
    },
    [announce],
  );

  const duplicate = useCallback(
    (id: string) => {
      const found = findBlock(design, id);
      if (!found || found.block.type === "footer") return;
      const copy = cloneBlock(found.block, makeId);
      dispatch({ type: "duplicate", id, copy });
      setSelectedId(copy.id);
      announce(`${BLOCK_META[found.block.type].label} block duplicated.`);
    },
    [design, announce],
  );

  const remove = useCallback(
    (id: string) => {
      const found = findBlock(design, id);
      if (!found || found.block.type === "footer") return;
      dispatch({ type: "remove", id });
      setSelectedId(null);
      announce(`${BLOCK_META[found.block.type].label} block deleted. Press Ctrl+Z to undo.`);
    },
    [design, announce],
  );

  const uploadInto = useCallback(
    async (blockId: string, file: File) => {
      if (!images) return;
      const problem = checkImageFile(file);
      setUploadError(problem);
      if (problem) return;
      setUploading((s) => new Set(s).add(blockId));
      try {
        const result = await images.upload(file);
        dispatch({ type: "update", id: blockId, patch: { src: result.url } as Partial<Block> });
        announce("Picture uploaded.");
      } catch (error) {
        setUploadError(error instanceof Error && error.message ? error.message : "The picture could not be uploaded. Try again.");
      } finally {
        setUploading((s) => {
          const next = new Set(s);
          next.delete(blockId);
          return next;
        });
      }
    },
    [images, announce],
  );

  const dropFile = useCallback(
    (file: File, at: { container: ContainerRef; index: number }) => {
      const problem = checkImageFile(file);
      if (problem) {
        setUploadError(problem);
        announce(problem);
        return;
      }
      const block = newBlock("image", makeId());
      dispatch({ type: "insert", block, at });
      setSelectedId(block.id);
      void uploadInto(block.id, file);
    },
    [uploadInto, announce],
  );

  const applyLayout = (starterId: string) => {
    const starter = startersFor(kind).find((s) => s.id === starterId);
    if (!starter) return;
    dispatch({ type: "replace", design: starter.build(makeId) });
    setSelectedId(null);
    announce(`${starter.name} layout applied. Press Ctrl+Z to go back.`);
  };

  const ctx: DesignerContext = useMemo(
    () => ({
      design,
      selectedId: selected,
      select: setSelectedId,
      dispatch,
      drag,
      setDrag,
      addBlock,
      duplicate,
      remove,
      dropFile,
      uploading,
      announce,
      device,
      kind,
      signatures: signatures ?? null,
    }),
    [design, selected, drag, addBlock, duplicate, remove, dropFile, uploading, announce, device, kind, signatures],
  );

  const inspectorImages: InspectorImages | null = images ? { upload: uploadInto, recent: images.recent, error: uploadError } : null;
  const issues = designIssues(design);
  const previewHtml = useMemo(() => (view === "preview" ? renderDesign(design, options) : ""), [view, design, options]);

  return (
    <Ctx.Provider value={ctx}>
      <div
        className="flex h-full min-h-0 flex-col bg-bg text-ink"
        onKeyDown={(e) => {
          const mod = e.metaKey || e.ctrlKey;
          const key = e.key.toLowerCase();
          if (mod && key === "z") {
            e.preventDefault();
            dispatch({ type: e.shiftKey ? "redo" : "undo" });
          } else if (mod && key === "y") {
            e.preventDefault();
            dispatch({ type: "redo" });
          } else if (e.key === "Escape" && selected) {
            // Let go of the block first; a second Escape closes whatever holds the designer.
            e.preventDefault();
            setSelectedId(null);
          }
        }}
      >
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-3 py-2 sm:px-4">
          <h2 className="heading mr-auto truncate text-base">{title}</h2>
          <div className="flex items-center gap-2">
            <Toggle2
              label="Mode"
              value={view}
              onChange={setView}
              options={[
                { value: "edit", label: "Edit", icon: Pencil },
                { value: "preview", label: "Preview", icon: Eye },
              ]}
            />
            <Toggle2
              label="Screen"
              value={device}
              onChange={setDevice}
              iconOnly
              options={[
                { value: "desktop", label: "Desktop", icon: Monitor },
                { value: "mobile", label: "Phone", icon: Smartphone },
              ]}
            />
          </div>
          <div className="flex items-center gap-1">
            <IconAction label="Undo (Ctrl+Z)" icon={Undo2} disabled={history.past.length === 0} onClick={() => dispatch({ type: "undo" })} />
            <IconAction label="Redo (Ctrl+Shift+Z)" icon={Redo2} disabled={history.future.length === 0} onClick={() => dispatch({ type: "redo" })} />
            {issues.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setView("edit");
                  setSelectedId(null);
                }}
                className="ml-1 inline-flex h-8 items-center gap-1.5 rounded-full bg-warn-tint px-2.5 text-xs font-semibold text-warn"
                title="Things worth fixing before sending"
              >
                <CircleAlert className="size-3.5" aria-hidden />
                {issues.length} to check
              </button>
            ) : null}
          </div>
          {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
        </header>

        <p className="border-b border-line bg-sky-tint px-4 py-2 text-xs text-ink md:hidden">Designing works best on a larger screen. You can still make changes here.</p>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
          {view === "edit" ? (
            <aside className="hidden w-60 shrink-0 overflow-y-auto border-r border-line bg-surface lg:block" aria-label="Blocks">
              <Palette onAdd={(type) => addBlock(type, placeAfterSelection(type))} onLayout={applyLayout} />
            </aside>
          ) : null}
          <main className="flex min-h-[60vh] min-w-0 flex-1 flex-col bg-blush md:min-h-0">
            {view === "edit" ? (
              <div className="lg:hidden">
                <Palette compact onAdd={(type) => addBlock(type, placeAfterSelection(type))} onLayout={applyLayout} />
              </div>
            ) : null}
            <div className="min-h-0 flex-1 overflow-auto" aria-label="Message">
              {view === "edit" ? (
                <Canvas />
              ) : (
                <div className="flex min-h-full justify-center px-3 py-6" style={{ backgroundColor: design.style.pageBackground }}>
                  <iframe
                    title="Preview of the message"
                    // Runs nothing and loads nothing into the panel: a mail app's view of the HTML.
                    sandbox=""
                    srcDoc={previewHtml}
                    className={cx(
                      "block border-0 bg-white transition-[width] duration-300",
                      device === "mobile" ? "h-[44rem] w-[375px] rounded-[1.25rem] ring-8 ring-ink/85" : "min-h-[44rem] w-full max-w-[60rem]",
                    )}
                  />
                </div>
              )}
            </div>
          </main>
          {view === "edit" ? (
            <aside className="w-full shrink-0 border-t border-line bg-surface md:w-80 md:overflow-y-auto md:border-l md:border-t-0" aria-label="Settings">
              <Inspector images={inspectorImages} />
            </aside>
          ) : null}
        </div>
        <div aria-live="polite" className="sr-only">
          {announcement}
        </div>
      </div>
    </Ctx.Provider>
  );
}

function Toggle2<T extends string>({
  label,
  value,
  onChange,
  options,
  iconOnly = false,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; icon: React.ComponentType<{ className?: string }> }[];
  iconOnly?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-full border border-line bg-blush p-0.5">
      {options.map((o) => {
        const Icon = o.icon;
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={iconOnly ? o.label : undefined}
            title={o.label}
            onClick={() => onChange(o.value)}
            className={cx(
              "inline-flex h-8 items-center gap-1.5 rounded-full text-[0.8125rem] font-semibold transition-colors",
              iconOnly ? "w-8 justify-center" : "px-3",
              active ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink",
            )}
          >
            <Icon className="size-4" aria-hidden />
            {iconOnly ? null : <span className="max-sm:sr-only">{o.label}</span>}
          </button>
        );
      })}
    </div>
  );
}

function IconAction({ label, icon: Icon, onClick, disabled }: { label: string; icon: React.ComponentType<{ className?: string }>; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className="grid size-8 place-items-center rounded-full text-muted transition-colors hover:bg-blush hover:text-ink disabled:opacity-35 disabled:hover:bg-transparent"
    >
      <Icon className="size-[18px]" aria-hidden />
    </button>
  );
}
