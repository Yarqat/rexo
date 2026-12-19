"use client";

import { LayoutTemplate } from "lucide-react";
import { useState } from "react";
import { cx } from "../../ui";
import { BLOCK_META, paletteFor } from "./blocks";
import { useDesigner } from "./canvas";
import type { BlockType } from "./email-design";
import { type Starter, startersFor } from "./starters";

/** Blocks to drag (or click) into the message, and starter layouts. */
export function Palette({ onAdd, onLayout, compact = false }: { onAdd: (type: BlockType) => void; onLayout: (starterId: string) => void; compact?: boolean }) {
  const { setDrag, kind } = useDesigner();
  const [layoutsOpen, setLayoutsOpen] = useState(false);
  const PALETTE = paletteFor(kind);
  const STARTERS = startersFor(kind);

  const tile = (type: BlockType) => {
    const meta = BLOCK_META[type];
    const Icon = meta.icon;
    return (
      <button
        key={type}
        type="button"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "copy";
          e.dataTransfer.setData("text/plain", meta.label);
          setDrag({ kind: "new", blockType: type });
        }}
        onDragEnd={() => setDrag(null)}
        onClick={() => onAdd(type)}
        title={`${meta.label}: ${meta.description}. Drag into the message, or click to add.`}
        aria-label={`Add ${meta.label.toLowerCase()} block`}
        className={cx(
          "group flex cursor-grab items-center gap-2 rounded-xl border border-line bg-surface text-left transition-[border-color,box-shadow,transform] hover:border-brand/50 hover:shadow-[0_6px_16px_-8px_rgba(31,91,255,0.45)] active:cursor-grabbing active:scale-[0.98]",
          compact ? "h-10 shrink-0 px-3" : "flex-col justify-center px-2 py-3",
        )}
      >
        <span className={cx("grid place-items-center rounded-lg bg-blush text-ink transition-colors group-hover:bg-brand-tint group-hover:text-brand-text", compact ? "size-6" : "size-8")} aria-hidden>
          <Icon className={compact ? "size-3.5" : "size-4"} />
        </span>
        <span className={cx("font-semibold", compact ? "whitespace-nowrap text-[0.8125rem]" : "text-center text-xs leading-tight")}>{meta.label}</span>
      </button>
    );
  };

  if (compact) {
    return (
      <div className="flex items-center gap-2 overflow-x-auto border-b border-line bg-surface px-3 py-2" role="toolbar" aria-label="Blocks">
        {PALETTE.map(tile)}
        <LayoutMenu starters={STARTERS} onLayout={onLayout} open={layoutsOpen} setOpen={setLayoutsOpen} compact />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 p-4">
      <div>
        <h2 className="mb-2.5 text-[0.6875rem] font-semibold uppercase tracking-wide text-muted">Blocks</h2>
        <div className="grid grid-cols-2 gap-2">{PALETTE.map(tile)}</div>
        <p className="mt-2.5 text-xs text-muted">Drag a block into the message, or click it to add it below the one you selected.</p>
      </div>
      <div>
        <h2 className="mb-2.5 text-[0.6875rem] font-semibold uppercase tracking-wide text-muted">Start from a layout</h2>
        <ul className="flex flex-col gap-1">
          {STARTERS.map((s) => (
            <li key={s.id}>
              <button type="button" onClick={() => onLayout(s.id)} className="w-full rounded-lg px-2.5 py-2 text-left hover:bg-blush">
                <span className="block text-[0.8125rem] font-semibold">{s.name}</span>
                <span className="block text-xs text-muted">{s.description}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="mt-1.5 px-2.5 text-xs text-muted">Replaces the current design. Undo brings it back.</p>
      </div>
    </div>
  );
}

function LayoutMenu({
  starters: STARTERS,
  onLayout,
  open,
  setOpen,
  compact,
}: {
  starters: Starter[];
  onLayout: (id: string) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  compact?: boolean;
}) {
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className={cx("inline-flex items-center gap-1.5 rounded-xl border border-line px-3 text-[0.8125rem] font-semibold hover:border-ink/40", compact ? "h-10" : "h-9")}
      >
        <LayoutTemplate className="size-4" aria-hidden /> Layouts
      </button>
      {open ? (
        <ul className="fixed z-40 mt-1 w-64 rounded-xl border border-line bg-surface p-1.5 shadow-lift">
          {STARTERS.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => {
                  onLayout(s.id);
                  setOpen(false);
                }}
                className="w-full rounded-lg px-2.5 py-2 text-left hover:bg-blush"
              >
                <span className="block text-[0.8125rem] font-semibold">{s.name}</span>
                <span className="block text-xs text-muted">{s.description}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
