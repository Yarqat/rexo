"use client";

import { CircleAlert, Code, LayoutTemplate, Pencil, Wand2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "@/lib/api";
import { Dialog } from "../../dialog";
import { Button, TextAreaField, cx } from "../../ui";
import { type DesignerImages, EmailDesigner } from "./designer";
import { type EmailDesign, designIssues, renderDesign } from "./email-design";
import { STARTERS } from "./starters";
import { makeId } from "./state";

/** A message body: HTML that is sent, and the design it was made from (null when written as HTML). */
export interface MessageBody {
  html: string;
  design: EmailDesign | null;
}

/**
 * The body of a campaign message or template: "Design visually" with the
 * email designer, or "Write HTML". Reusable wherever a message is written
 * (campaigns, templates, workflow emails).
 *
 * A designed message can be switched to HTML (the HTML is kept, the design
 * dropped); HTML cannot be turned back into a design, so starting the
 * designer from HTML starts from a layout.
 */
export function MessageBodyEditor({
  value,
  onChange,
  organizationId,
  label = "Message",
  error,
  hint,
}: {
  value: MessageBody;
  onChange: (body: MessageBody) => void;
  /** Where uploaded pictures are stored. */
  organizationId?: string;
  label?: string;
  error?: string;
  /** Shown under the HTML field, such as the list of merge fields. */
  hint?: React.ReactNode;
}) {
  const [designerOpen, setDesignerOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [confirmHtml, setConfirmHtml] = useState(false);
  const designed = value.design !== null;

  const images: DesignerImages = useMemo(
    () => ({
      upload: async (file: File) => {
        const image = await api.campaigns.images.upload(file, { organizationId: organizationId || undefined, fileName: file.name.slice(0, 200) });
        return { url: image.url, width: image.width, height: image.height };
      },
      recent: async () => {
        const page = await api.campaigns.images.list({ organizationId: organizationId || undefined, pageSize: 60 });
        return page.items.map((i) => ({ url: i.url, fileName: i.fileName, width: i.width, height: i.height }));
      },
    }),
    [organizationId],
  );

  const start = (design: EmailDesign) => {
    onChange({ design, html: renderDesign(design) });
    setChoosing(false);
    setDesignerOpen(true);
  };

  const issues = value.design ? designIssues(value.design) : [];
  const hasHtml = value.html.replace(/<[^>]+>/g, "").replace(/\{\{[^}]*\}\}/g, "").trim().length > 0 || /<img\b/i.test(value.html);

  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold">{label}</span>
        <div role="radiogroup" aria-label="How to write the message" className="flex rounded-full border border-line bg-blush p-0.5">
          <ModeButton active={designed} icon={Wand2} onClick={() => (designed ? setDesignerOpen(true) : setChoosing(true))}>
            Design visually
          </ModeButton>
          <ModeButton active={!designed} icon={Code} onClick={() => (designed ? setConfirmHtml(true) : undefined)}>
            Write HTML
          </ModeButton>
        </div>
      </div>

      {designed && value.design ? (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => setDesignerOpen(true)}
            className="group relative block w-full overflow-hidden rounded-xl border border-line text-left transition-colors hover:border-brand/60 focus-visible:outline-2 focus-visible:outline-brand"
            aria-label="Open the designer"
          >
            <DesignThumb html={value.html} width={value.design.style.contentWidth + 48} height={300} scale={0.55} background={value.design.style.pageBackground} />
            <span className="absolute bottom-3 right-3 inline-flex h-9 items-center gap-2 rounded-full bg-ink px-4 text-sm font-semibold text-bg shadow-lift transition-colors group-hover:bg-brand group-hover:text-white">
              <Pencil className="size-4" aria-hidden /> Edit design
            </span>
          </button>
          {issues.length > 0 ? (
            <p className="flex items-start gap-2 text-sm text-warn">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {issues.length === 1 ? issues[0]!.message : `${issues.length} things to check, such as: ${issues[0]!.message.charAt(0).toLowerCase()}${issues[0]!.message.slice(1)}`}
            </p>
          ) : null}
          {confirmHtml ? (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-warn-tint px-3 py-2.5 text-sm">
              <span className="mr-auto">The HTML is kept, but this message can&apos;t go back to the designer.</span>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  onChange({ html: value.html, design: null });
                  setConfirmHtml(false);
                }}
              >
                Switch to HTML
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmHtml(false)}>
                Keep designing
              </Button>
            </div>
          ) : null}
          {error ? (
            <p className="text-sm text-warn" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <TextAreaField label="HTML" rows={12} value={value.html} onChange={(html) => onChange({ html, design: null })} error={error} hint={hint} />
          <div>
            <Button variant="outline" size="sm" icon={LayoutTemplate} onClick={() => setChoosing(true)}>
              Design it visually instead
            </Button>
          </div>
        </div>
      )}

      <Dialog
        open={choosing}
        onClose={() => setChoosing(false)}
        title="Start designing"
        size="lg"
        description={hasHtml ? "Pick a layout to start from. It replaces the HTML written so far." : "Pick a layout to start from. You can change everything."}
      >
        <ul className="grid gap-3 sm:grid-cols-2">
          {STARTERS.map((starter) => (
            <StarterCard key={starter.id} name={starter.name} description={starter.description} build={starter.build} onPick={start} />
          ))}
        </ul>
      </Dialog>

      {designerOpen && value.design ? (
        <FullScreen onClose={() => setDesignerOpen(false)}>
          <EmailDesigner
            value={value.design}
            onChange={(design, html) => onChange({ design, html })}
            images={images}
            actions={<Button onClick={() => setDesignerOpen(false)}>Done</Button>}
          />
        </FullScreen>
      ) : null}
    </div>
  );
}

function ModeButton({ active, icon: Icon, onClick, children }: { active: boolean; icon: React.ComponentType<{ className?: string }>; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={cx("inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[0.8125rem] font-semibold transition-colors", active ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink")}
    >
      <Icon className="size-4" aria-hidden />
      {children}
    </button>
  );
}

function StarterCard({ name, description, build, onPick }: { name: string; description: string; build: (id: () => string) => EmailDesign; onPick: (design: EmailDesign) => void }) {
  const design = useMemo(() => build(makeId), [build]);
  const html = useMemo(() => renderDesign(design), [design]);
  return (
    <li>
      <button
        type="button"
        onClick={() => onPick(build(makeId))}
        className="group block w-full overflow-hidden rounded-xl border border-line text-left transition-[border-color,box-shadow] hover:border-brand/60 hover:shadow-[0_8px_24px_-12px_rgba(31,91,255,0.45)] focus-visible:outline-2 focus-visible:outline-brand"
      >
        <DesignThumb html={html} width={design.style.contentWidth + 48} height={150} scale={0.34} background={design.style.pageBackground} />
        <span className="block border-t border-line px-3 py-2.5">
          <span className="block text-sm font-semibold group-hover:text-brand-text">{name}</span>
          <span className="block text-xs text-muted">{description}</span>
        </span>
      </button>
    </li>
  );
}

/** A small picture of a message: its HTML in a frame that runs nothing, scaled down. */
export function DesignThumb({ html, width, height, scale, background }: { html: string; width: number; height: number; scale: number; background: string }) {
  return (
    <div className="relative overflow-hidden" style={{ height, backgroundColor: background }} aria-hidden>
      <iframe
        title="Message thumbnail"
        sandbox=""
        srcDoc={html}
        tabIndex={-1}
        className="pointer-events-none absolute left-1/2 top-0 border-0"
        style={{ width, height: height / scale, transform: `translateX(-50%) scale(${scale})`, transformOrigin: "top center" }}
      />
    </div>
  );
}

/**
 * The designer over the whole window, as a modal <dialog> on top of any
 * other (the template window). Rendered into <body> so the form around the
 * field is not its ancestor: Enter in a designer field never submits it.
 */
function FullScreen({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);
  if (typeof document === "undefined") return null;
  return createPortal(
    <dialog
      ref={ref}
      aria-label="Email designer"
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onKeyDown={(event) => {
        // Enter in a one-line field means nothing here.
        if (event.key === "Enter" && (event.target as HTMLElement).tagName === "INPUT") event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => event.stopPropagation()}
      className="fixed inset-0 m-0 h-dvh max-h-none w-dvw max-w-none overflow-hidden bg-bg p-0 text-ink backdrop:bg-ink/40"
    >
      {children}
    </dialog>,
    document.body,
  );
}
