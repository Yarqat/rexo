"use client";

import { AlignCenter, AlignLeft, AlignRight, ArrowLeft, Check, CircleAlert, ImagePlus, Plus, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Spinner, cx } from "../../ui";
import { BLOCK_META } from "./blocks";
import { type SavedSignature, useDesigner } from "./canvas";
import {
  type Align,
  type Block,
  type DesignStyle,
  FONTS,
  type FontKey,
  MUTED,
  SOCIAL_NETWORKS,
  type SocialNetwork,
  designIssues,
  htmlToText,
  safeImageSrc,
} from "./email-design";
import { ColorInput, Field, RangeInput, Section, Segmented, SelectInput, TextInput, Toggle, UrlInput } from "./fields";
import { RichTextEditor } from "./rich-text";
import { findBlock } from "./state";

export interface RecentImage {
  url: string;
  fileName: string;
  width: number | null;
  height: number | null;
}

export interface InspectorImages {
  /** Uploads a picture into an image block; resolves when done. */
  upload: (blockId: string, file: File) => Promise<void>;
  recent?: () => Promise<RecentImage[]>;
  error: string | null;
}

const ALIGN_OPTIONS: { value: Align; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { value: "left", label: "Left", icon: AlignLeft },
  { value: "center", label: "Centre", icon: AlignCenter },
  { value: "right", label: "Right", icon: AlignRight },
];

export function Inspector({ images }: { images: InspectorImages | null }) {
  const { design, selectedId, select } = useDesigner();
  const found = selectedId ? findBlock(design, selectedId) : null;
  if (!found) return <StylePanel />;
  const block = found.block;
  const meta = BLOCK_META[block.type];
  const Icon = meta.icon;
  return (
    <div className="flex min-h-full flex-col">
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-line bg-surface px-3 py-2.5">
        <button
          type="button"
          onClick={() => select(null)}
          className="grid size-8 place-items-center rounded-lg text-muted hover:bg-blush hover:text-ink"
          aria-label="Back to message style"
          title="Back to message style"
        >
          <ArrowLeft className="size-4" aria-hidden />
        </button>
        <span className="grid size-7 place-items-center rounded-lg bg-brand-tint text-brand-text" aria-hidden>
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold">{meta.label}</h2>
          <p className="truncate text-xs text-muted">{meta.description}</p>
        </div>
      </div>
      <BlockSettings key={block.id} block={block} images={images} />
      <SpacingSection key={`${block.id}-spacing`} block={block} />
    </div>
  );
}

function useSet(block: Block) {
  const { dispatch } = useDesigner();
  return (patch: Partial<Block>, field?: string) =>
    dispatch({ type: "update", id: block.id, patch, group: `${block.id}.${field ?? Object.keys(patch).join(",")}` });
}

function BlockSettings({ block, images }: { block: Block; images: InspectorImages | null }) {
  const { design, dispatch } = useDesigner();
  const set = useSet(block);
  const s = design.style;
  switch (block.type) {
    case "heading":
      return (
        <Section>
          <TextInput label="Text" value={block.text} onChange={(text) => set({ text })} merge multiline rows={2} />
          <Segmented
            label="Size"
            value={block.level}
            onChange={(level) => set({ level })}
            options={[
              { value: 1, label: "Large" },
              { value: 2, label: "Medium" },
              { value: 3, label: "Small" },
            ]}
          />
          <Segmented label="Alignment" value={block.align} onChange={(align) => set({ align })} options={ALIGN_OPTIONS} />
          <ColorInput label="Colour" value={block.color} fallback={s.headingColor} onChange={(color) => set({ color })} allowDefault defaultLabel="Message heading colour" />
        </Section>
      );
    case "text":
      return (
        <Section>
          <RichTextEditor label="Text" value={block.html} onChange={(html) => set({ html })} minHeight={160} />
          <Segmented label="Alignment" value={block.align} onChange={(align) => set({ align })} options={ALIGN_OPTIONS} />
        </Section>
      );
    case "image":
      return (
        <Section>
          <ImagePicker blockId={block.id} src={block.src} onChange={(src) => set({ src })} images={images} />
          <TextInput
            label="Alt text"
            value={block.alt}
            onChange={(alt) => set({ alt })}
            hint="What the picture shows, for people who cannot see it and for mail apps that block pictures."
            error={block.src && !block.alt.trim() ? "Describe the picture in a few words." : undefined}
          />
          <RangeInput label="Width" value={block.width} min={10} max={100} unit="%" onChange={(width) => set({ width })} />
          <Segmented label="Alignment" value={block.align} onChange={(align) => set({ align })} options={ALIGN_OPTIONS} />
          <UrlInput label="Link" value={block.link} onChange={(link) => set({ link })} hint="Optional. Where a click on the picture goes." />
        </Section>
      );
    case "button":
      return (
        <Section>
          <TextInput label="Label" value={block.label} onChange={(label) => set({ label })} merge />
          <UrlInput label="Link" value={block.url} onChange={(url) => set({ url })} />
          <Segmented label="Alignment" value={block.align} onChange={(align) => set({ align })} options={ALIGN_OPTIONS} />
          <Toggle label="Full width" checked={block.fullWidth} onChange={(fullWidth) => set({ fullWidth })} description="Stretches across the message column." />
          <div className="grid grid-cols-2 gap-3">
            <ColorInput label="Colour" value={block.color} fallback={s.buttonColor} onChange={(color) => set({ color })} allowDefault />
            <ColorInput label="Text" value={block.textColor} fallback={s.buttonTextColor} onChange={(textColor) => set({ textColor })} allowDefault />
          </div>
          <RangeInput label="Corners" value={block.radius >= 0 ? block.radius : s.buttonRadius} min={0} max={30} onChange={(radius) => set({ radius })} />
        </Section>
      );
    case "divider":
      return (
        <Section>
          <ColorInput label="Colour" value={block.color} fallback="#e5e7eb" onChange={(color) => set({ color })} />
          <RangeInput label="Thickness" value={block.thickness} min={1} max={8} onChange={(thickness) => set({ thickness })} />
          <RangeInput label="Width" value={block.width} min={10} max={100} unit="%" onChange={(width) => set({ width })} />
        </Section>
      );
    case "spacer":
      return (
        <Section>
          <RangeInput label="Height" value={block.height} min={4} max={160} onChange={(height) => set({ height })} />
        </Section>
      );
    case "columns":
      return (
        <Section>
          <Segmented
            label="Columns"
            value={block.columns.length as 2 | 3}
            onChange={(count) => dispatch({ type: "columns", id: block.id, count })}
            options={[
              { value: 2, label: "Two" },
              { value: 3, label: "Three" },
            ]}
          />
          {block.columns.length === 2 ? (
            <Segmented
              label="Widths"
              value={block.layout}
              onChange={(layout) => set({ layout })}
              options={[
                { value: "equal", label: "Equal" },
                { value: "wide-left", label: "Wide left" },
                { value: "wide-right", label: "Wide right" },
              ]}
            />
          ) : null}
          <RangeInput label="Space between" value={block.gap} min={0} max={48} onChange={(gap) => set({ gap })} />
          <p className="text-xs text-muted">Columns sit side by side on wider screens and one above the other on phones. Drag blocks into each column.</p>
        </Section>
      );
    case "imageText":
      return (
        <>
          <Section>
            <ImagePicker blockId={block.id} src={block.src} onChange={(src) => set({ src })} images={images} />
            <TextInput label="Alt text" value={block.alt} onChange={(alt) => set({ alt })} error={block.src && !block.alt.trim() ? "Describe the picture in a few words." : undefined} />
            <UrlInput label="Picture link" value={block.link} onChange={(link) => set({ link })} hint="Optional." />
            <Segmented
              label="Picture on the"
              value={block.imageSide}
              onChange={(imageSide) => set({ imageSide })}
              options={[
                { value: "left", label: "Left" },
                { value: "right", label: "Right" },
              ]}
            />
            <RangeInput label="Picture width" value={block.imageWidth} min={25} max={60} unit="%" onChange={(imageWidth) => set({ imageWidth })} />
            <Segmented
              label="Line up"
              value={block.verticalAlign}
              onChange={(verticalAlign) => set({ verticalAlign })}
              options={[
                { value: "top", label: "Top" },
                { value: "middle", label: "Middle" },
              ]}
            />
          </Section>
          <Section title="Text">
            <RichTextEditor label="Text beside the picture" value={block.html} onChange={(html) => set({ html })} />
          </Section>
        </>
      );
    case "social":
      return (
        <Section>
          <SocialLinks links={block.links} onChange={(links) => set({ links }, "links")} />
          <Segmented
            label="Look"
            value={block.look}
            onChange={(look) => set({ look })}
            options={[
              { value: "badges", label: "Round badges" },
              { value: "text", label: "Text links" },
            ]}
          />
          <Segmented label="Alignment" value={block.align} onChange={(align) => set({ align })} options={ALIGN_OPTIONS} />
          <ColorInput label="Colour" value={block.color} fallback={s.textColor} onChange={(color) => set({ color })} allowDefault defaultLabel="Text colour" />
        </Section>
      );
    case "quote":
      return (
        <Section>
          <TextInput label="Quote" value={block.text} onChange={(text) => set({ text })} merge multiline rows={4} />
          <TextInput label="Who said it" value={block.cite} onChange={(cite) => set({ cite })} placeholder="Optional" />
          <ColorInput label="Line colour" value={block.accent} fallback={s.linkColor} onChange={(accent) => set({ accent })} allowDefault defaultLabel="Link colour" />
        </Section>
      );
    case "html":
      return (
        <Section>
          <TextInput label="HTML" value={block.html} onChange={(html) => set({ html })} multiline rows={14} mono merge />
          <p className="flex gap-2 rounded-lg bg-blush px-3 py-2 text-xs text-muted">
            <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            Scripts, forms, embedded frames, event handlers, web fonts and links that are not http, https, mailto or tel are removed when the message is saved.
          </p>
        </Section>
      );
    case "signature":
      return (
        <Section>
          <SignaturePicker html={block.html} onChange={(html) => set({ html }, "html")} />
        </Section>
      );
    case "footer":
      return (
        <Section>
          <RichTextEditor label="Text above the address" value={block.html} onChange={(html) => set({ html })} minHeight={80} />
          <TextInput label="Unsubscribe link text" value={block.unsubscribeLabel} onChange={(unsubscribeLabel) => set({ unsubscribeLabel })} />
          <Segmented label="Alignment" value={block.align} onChange={(align) => set({ align })} options={ALIGN_OPTIONS} />
          <ColorInput label="Colour" value={block.color} fallback={MUTED} onChange={(color) => set({ color })} allowDefault />
          <p className="rounded-lg bg-blush px-3 py-2 text-xs text-muted">
            Every message ends with the list&apos;s postal address and the person&apos;s own unsubscribe link, as anti-spam laws require. They are always included and cannot be removed.
          </p>
        </Section>
      );
  }
}

/** The signature block: copies one of the person's saved signatures in. */
function SignaturePicker({ html, onChange }: { html: string; onChange: (html: string) => void }) {
  const { signatures } = useDesigner();
  const [list, setList] = useState<SavedSignature[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [inserting, setInserting] = useState<string | null>(null);
  const [insertError, setInsertError] = useState<string | null>(null);
  const insert = async (s: SavedSignature) => {
    setInsertError(null);
    if (!s.prepare) return onChange(s.html);
    setInserting(s.id);
    try {
      onChange(await s.prepare());
    } catch (error) {
      setInsertError(error instanceof Error && error.message ? error.message : "The signature could not be inserted. Try again.");
    } finally {
      setInserting(null);
    }
  };
  useEffect(() => {
    if (!signatures) return;
    let live = true;
    signatures()
      .then((items) => live && setList(items))
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [signatures]);
  const current = html.trim();
  return (
    <Field label="Your signatures" hint="The signature is copied in. Changing it in your settings later does not change this reply.">
      {!signatures ? (
        <p className="text-xs text-muted">Signatures are not available here.</p>
      ) : failed ? (
        <p className="text-xs text-muted">Your signatures could not be loaded. Close the designer and try again.</p>
      ) : list === null ? (
        <p className="flex items-center gap-2 text-xs text-muted">
          <Spinner className="size-3.5" /> Loading your signatures…
        </p>
      ) : list.length === 0 ? (
        <p className="rounded-lg bg-blush px-3 py-2 text-xs text-muted">You have no saved signatures yet. Add one in Settings, under Signatures, then come back.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {list.map((s) => {
            const chosen = current !== "" && current === s.html.trim();
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => void insert(s)}
                  disabled={inserting !== null}
                  aria-pressed={chosen}
                  className={cx(
                    "flex w-full items-start gap-2 rounded-lg border px-3 py-2 text-left transition-colors",
                    chosen ? "border-brand bg-brand-tint" : "border-line hover:border-brand/50 hover:bg-blush",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[0.8125rem] font-semibold">{s.name}</span>
                    <span className="block truncate text-xs text-muted">{htmlToText(s.html).replace(/\s+/g, " ") || "No text"}</span>
                  </span>
                  {inserting === s.id ? <Spinner className="mt-0.5 size-4 shrink-0" /> : chosen ? <Check className="mt-0.5 size-4 shrink-0 text-brand-text" aria-hidden /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {insertError ? <p className="mt-2 text-xs font-medium text-warn">{insertError}</p> : null}
      {current ? (
        <button type="button" onClick={() => onChange("")} className="mt-2 text-xs font-semibold text-brand-text hover:underline">
          Remove the signature from this block
        </button>
      ) : null}
    </Field>
  );
}

function SpacingSection({ block }: { block: Block }) {
  const set = useSet(block);
  const { design } = useDesigner();
  return (
    <Section title="Spacing and background">
      <div className="grid grid-cols-2 gap-3">
        <RangeInput label="Above" value={block.paddingTop} min={0} max={96} onChange={(paddingTop) => set({ paddingTop })} />
        <RangeInput label="Below" value={block.paddingBottom} min={0} max={96} onChange={(paddingBottom) => set({ paddingBottom })} />
      </div>
      <ColorInput label="Background" value={block.background} fallback={design.style.contentBackground} onChange={(background) => set({ background })} allowDefault defaultLabel="None" />
    </Section>
  );
}

const NETWORK_OPTIONS = (Object.keys(SOCIAL_NETWORKS) as SocialNetwork[]).map((n) => ({ value: n, label: SOCIAL_NETWORKS[n].label }));

function SocialLinks({ links, onChange }: { links: { network: SocialNetwork; url: string }[]; onChange: (links: { network: SocialNetwork; url: string }[]) => void }) {
  const update = (i: number, patch: Partial<{ network: SocialNetwork; url: string }>) => onChange(links.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const unused = NETWORK_OPTIONS.find((o) => !links.some((l) => l.network === o.value));
  return (
    <Field label="Links" hint="A link without an address is left out.">
      <ul className="flex flex-col gap-2">
        {links.map((link, i) => (
          <li key={i} className="flex items-center gap-1.5">
            <select
              aria-label={`Link ${i + 1}: network`}
              value={link.network}
              onChange={(e) => update(i, { network: e.target.value as SocialNetwork })}
              className="h-9 w-[7.5rem] shrink-0 rounded-lg border border-line-strong bg-surface px-2 text-sm"
            >
              {NETWORK_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <input
              aria-label={`Link ${i + 1}: address`}
              value={link.url}
              onChange={(e) => update(i, { url: e.target.value.trim() })}
              placeholder={link.network === "email" ? "hello@example.com" : "https://"}
              inputMode={link.network === "email" ? "email" : "url"}
              className="h-9 min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-2 font-mono text-[0.8125rem]"
            />
            <button
              type="button"
              onClick={() => onChange(links.filter((_, j) => j !== i))}
              aria-label={`Remove the ${SOCIAL_NETWORKS[link.network].label} link`}
              className="grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-blush hover:text-ink"
            >
              <Trash2 className="size-4" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
      {links.length < 12 ? (
        <button
          type="button"
          onClick={() => onChange([...links, { network: unused?.value ?? "website", url: "" }])}
          className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] font-semibold text-brand-text hover:bg-brand-tint"
        >
          <Plus className="size-4" aria-hidden /> Add a link
        </button>
      ) : null}
    </Field>
  );
}

function ImagePicker({ blockId, src, onChange, images }: { blockId: string; src: string; onChange: (src: string) => void; images: InspectorImages | null }) {
  const { uploading } = useDesigner();
  const input = useRef<HTMLInputElement>(null);
  const [recent, setRecent] = useState<RecentImage[] | null>(null);
  const [loadingRecent, setLoadingRecent] = useState(false);
  const busy = uploading.has(blockId);
  const ok = safeImageSrc(src);
  return (
    <div className="flex flex-col gap-3">
      <Field label="Picture">
        <div className="overflow-hidden rounded-lg border border-line-strong bg-blush">
          {ok ? (
            // eslint-disable-next-line @next/next/no-img-element -- a picture hosted for the message, not a page asset
            <img src={ok} alt="" className="mx-auto block max-h-40 w-auto max-w-full object-contain" />
          ) : (
            <div className="flex h-24 flex-col items-center justify-center gap-1 text-xs text-muted">
              <ImagePlus className="size-5" aria-hidden />
              No picture yet
            </div>
          )}
        </div>
      </Field>
      {images ? (
        <div className="flex flex-wrap gap-2">
          <input
            ref={input}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void images.upload(blockId, file);
            }}
          />
          <button
            type="button"
            onClick={() => input.current?.click()}
            disabled={busy}
            className="inline-flex h-9 items-center gap-2 rounded-full bg-ink px-3.5 text-[0.8125rem] font-semibold text-bg transition-colors hover:bg-brand hover:text-white disabled:opacity-60"
          >
            {busy ? <Spinner className="size-3.5" /> : <Upload className="size-4" aria-hidden />}
            {busy ? "Uploading…" : ok ? "Replace picture" : "Upload a picture"}
          </button>
          {images.recent ? (
            <button
              type="button"
              disabled={loadingRecent}
              onClick={async () => {
                if (recent) return setRecent(null);
                setLoadingRecent(true);
                try {
                  setRecent(await images.recent!());
                } catch {
                  setRecent([]);
                } finally {
                  setLoadingRecent(false);
                }
              }}
              className="inline-flex h-9 items-center gap-2 rounded-full border border-line-strong px-3.5 text-[0.8125rem] font-semibold hover:border-ink"
            >
              {loadingRecent ? <Spinner className="size-3.5" /> : null}
              {recent ? "Hide uploads" : "Earlier uploads"}
            </button>
          ) : null}
        </div>
      ) : null}
      {images?.error ? (
        <p className="text-xs text-warn" role="alert">
          {images.error}
        </p>
      ) : (
        <p className="text-xs text-muted">PNG, JPEG, GIF or WebP, up to 2 MB. You can also drop a file onto the message.</p>
      )}
      {recent ? (
        recent.length === 0 ? (
          <p className="text-xs text-muted">Nothing uploaded yet.</p>
        ) : (
          <ul className="grid max-h-56 grid-cols-3 gap-1.5 overflow-y-auto">
            {recent.map((r) => (
              <li key={r.url}>
                <button
                  type="button"
                  onClick={() => onChange(r.url)}
                  title={r.fileName || "Uploaded picture"}
                  className={cx("block aspect-square w-full overflow-hidden rounded-md border bg-blush", r.url === src ? "border-brand ring-2 ring-brand/30" : "border-line hover:border-ink/40")}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- an uploaded campaign picture */}
                  <img src={r.url} alt={r.fileName || "Uploaded picture"} className="size-full object-cover" loading="lazy" />
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
      <UrlInput label="Or a picture address" value={src} onChange={onChange} placeholder="https://" hint="A picture already on the web. It must start with https://." />
    </div>
  );
}

function StylePanel() {
  const { design, dispatch, select } = useDesigner();
  const s = design.style;
  const set = (patch: Partial<DesignStyle>) => dispatch({ type: "style", patch, group: `style.${Object.keys(patch).join(",")}` });
  const issues = designIssues(design);
  return (
    <div className="flex min-h-full flex-col">
      <div className="sticky top-0 z-10 border-b border-line bg-surface px-4 py-3">
        <h2 className="text-sm font-semibold">Message style</h2>
        <p className="text-xs text-muted">Applies to the whole message. Click a block to change just that block.</p>
      </div>
      {issues.length > 0 ? (
        <Section title={`Worth fixing (${issues.length})`}>
          <ul className="flex flex-col gap-1">
            {issues.map((issue, i) => (
              <li key={i}>
                <button type="button" onClick={() => select(issue.blockId)} className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-[0.8125rem] hover:bg-blush">
                  <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden />
                  {issue.message}
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      <Section title="Inbox">
        <TextInput
          label="Preview text"
          value={s.preheader}
          onChange={(preheader) => set({ preheader })}
          merge
          placeholder="Optional"
          hint="Many mail apps show this after the subject in the inbox."
        />
      </Section>
      <Section title="Layout">
        <RangeInput label="Message width" value={s.contentWidth} min={480} max={720} step={10} onChange={(contentWidth) => set({ contentWidth })} />
        <RangeInput label="Space at the sides" value={s.padding} min={0} max={60} onChange={(padding) => set({ padding })} />
        <div className="grid grid-cols-2 gap-3">
          <ColorInput label="Page" value={s.pageBackground} fallback="#f3f5f8" onChange={(pageBackground) => set({ pageBackground })} />
          <ColorInput label="Message" value={s.contentBackground} fallback="#ffffff" onChange={(contentBackground) => set({ contentBackground })} />
        </div>
      </Section>
      <Section title="Text">
        <SelectInput
          label="Font"
          value={s.fontFamily}
          onChange={(fontFamily: FontKey) => set({ fontFamily })}
          options={(Object.keys(FONTS) as FontKey[]).map((k) => ({ value: k, label: FONTS[k].label }))}
        />
        <RangeInput label="Text size" value={s.fontSize} min={13} max={20} onChange={(fontSize) => set({ fontSize })} />
        <div className="grid grid-cols-2 gap-3">
          <ColorInput label="Text" value={s.textColor} fallback="#1f2937" onChange={(textColor) => set({ textColor })} />
          <ColorInput label="Headings" value={s.headingColor} fallback="#0f1626" onChange={(headingColor) => set({ headingColor })} />
          <ColorInput label="Links" value={s.linkColor} fallback="#1f5bff" onChange={(linkColor) => set({ linkColor })} />
        </div>
        <p className="text-xs text-muted">Only fonts every computer has are offered: mail apps do not load web fonts reliably.</p>
      </Section>
      <Section title="Buttons">
        <div className="grid grid-cols-2 gap-3">
          <ColorInput label="Colour" value={s.buttonColor} fallback="#1f5bff" onChange={(buttonColor) => set({ buttonColor })} />
          <ColorInput label="Text" value={s.buttonTextColor} fallback="#ffffff" onChange={(buttonTextColor) => set({ buttonTextColor })} />
        </div>
        <RangeInput label="Corners" value={s.buttonRadius} min={0} max={30} onChange={(buttonRadius) => set({ buttonRadius })} />
      </Section>
    </div>
  );
}
