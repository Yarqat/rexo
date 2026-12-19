"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { messageOf, uploadSignatureImage } from "@/lib/client/api";
import { fitWithin } from "@/lib/client/images";
import { cleanSignatureHtml, forDisplay, forSaving } from "@/lib/client/signatures";
import { MAX_SIGNATURE_IMAGE_BYTES } from "@/lib/shared/signatures";
import { FormatToolbar, useRichEditor } from "../editor/rich-tools";
import { Button, InlineError } from "../ui";

/** Makes a picture small enough to sit in a signature: at most 800 pixels across and under the size limit. */
export async function shrinkForSignature(file: File): Promise<File> {
  if (file.type === "image/gif" || typeof createImageBitmap !== "function") return file;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const size = fitWithin(bitmap.width, bitmap.height, 800);
    if (!size.scaled && file.size <= MAX_SIGNATURE_IMAGE_BYTES) return file;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    const png = file.type === "image/png" || file.type === "image/webp";
    if (!png) {
      // JPEG has no transparency; without a background, transparent parts would come out black.
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, size.width, size.height);
    }
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    let blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, png ? "image/png" : "image/jpeg", 0.88));
    // A photo kept as PNG can still be large; as JPEG it is a fraction of the size.
    if (blob && blob.size > MAX_SIGNATURE_IMAGE_BYTES && png) {
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, size.width, size.height);
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    }
    if (!blob) return file;
    const ext = blob.type === "image/png" ? "png" : "jpg";
    return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "picture"}.${ext}`, { type: blob.type });
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}

class PictureTypeError extends Error {}

/** Puts server-cleaned signature HTML in the editor, with pictures addressed for this tab's mailbox. */
function setContent(root: HTMLElement, html: string): void {
  root.innerHTML = html;
  forDisplay(root);
}

/** Uploads a picture for a signature and returns its address. */
export async function addSignaturePicture(file: File): Promise<string> {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new PictureTypeError("Use a PNG, JPEG, GIF or WebP picture.");
  return (await uploadSignatureImage(await shrinkForSignature(file))).url;
}

export function pictureError(err: unknown): string {
  return err instanceof PictureTypeError ? err.message : messageOf(err);
}

/**
 * The signature's text with formatting and pictures, on white, the way most
 * people will see it. The server cleans the result when it is saved.
 */
export function SignatureEditor({ initialHtml, onChange, label }: { initialHtml: string; onChange: (html: string) => void; label: string }) {
  const [source, setSource] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const editor = useRef<HTMLDivElement>(null);
  const emit = useCallback(() => {
    if (editor.current) onChange(forSaving(editor.current));
  }, [onChange]);
  const ed = useRichEditor(editor, emit);

  // The starting HTML comes from the server's cleaner. Set once: afterwards the browser owns the content.
  useEffect(() => {
    if (editor.current) setContent(editor.current, initialHtml);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const insertPictures = async (files: File[]) => {
    setError("");
    setAdding(true);
    try {
      for (const file of files) {
        const url = await addSignaturePicture(file);
        ed.command("insertHTML", `<img src="${url}" alt="" width="120" style="width:120px;max-width:100%;height:auto;border:0">`);
        if (editor.current) forDisplay(editor.current);
      }
      emit();
    } catch (err) {
      setError(pictureError(err));
    } finally {
      setAdding(false);
    }
  };

  const closeSource = async () => {
    if (source === null) return;
    setBusy(true);
    setError("");
    try {
      // Cleaned by the server before it is shown: nothing typed here can run in the page.
      const clean = await cleanSignatureHtml(source);
      setSource(null);
      requestAnimationFrame(() => {
        if (!editor.current) return;
        setContent(editor.current, clean);
        emit();
      });
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-1.5">
      <div className="overflow-hidden rounded-2xl border border-line-strong bg-surface focus-within:border-brand">
        <div className="border-b border-line bg-blush/40">
          {source === null ? (
            <FormatToolbar
              ed={ed}
              editor={editor}
              label={`Formatting for ${label}`}
              full={false}
              onPickImages={(files) => void insertPictures(files)}
              onSource={() => {
                if (!editor.current) return;
                ed.setSelectedImg(null);
                setSource(forSaving(editor.current));
              }}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-2 px-2 py-1.5">
              <span className="text-xs font-semibold">HTML</span>
              <span className="mr-auto text-xs text-muted">Paste HTML from a signature maker. Scripts, forms and outside pictures are removed.</span>
              <Button variant="primary" className="h-8 px-3 text-xs" busy={busy} onClick={() => void closeSource()}>
                Done
              </Button>
            </div>
          )}
        </div>
        {source !== null ? (
          <textarea
            aria-label={`${label} as HTML`}
            value={source}
            onChange={(e) => setSource(e.target.value)}
            spellCheck={false}
            className="block min-h-48 w-full resize-y bg-surface px-3 py-2.5 font-mono text-xs leading-relaxed outline-none"
          />
        ) : (
          <div
            ref={editor}
            role="textbox"
            aria-multiline="true"
            aria-label={label}
            data-placeholder="Write your signature, or start from a design"
            contentEditable
            suppressContentEditableWarning
            onInput={emit}
            {...ed.editorProps}
            onPaste={(e) => {
              const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
              if (files.length > 0) {
                e.preventDefault();
                ed.keep();
                void insertPictures(files);
              }
            }}
            onDrop={(e) => {
              const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
              if (files.length > 0) {
                e.preventDefault();
                void insertPictures(files);
              }
            }}
            className="editor min-h-40 bg-white px-4 py-3 text-[0.94rem] text-[#1b1f2a]"
          />
        )}
      </div>
      {adding && <p className="text-xs text-muted">Adding picture…</p>}
      <InlineError>{error}</InlineError>
    </div>
  );
}
