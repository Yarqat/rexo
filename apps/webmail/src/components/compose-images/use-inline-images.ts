"use client";

import { useCallback, useRef, useState } from "react";
import { ApiError, messageOf, uploadFile } from "@/lib/client/api";
import { fileSize } from "@/lib/client/format";
import { canInline, dataUrlToFile, prepareImage } from "@/lib/client/images";
import { composeImageUrl, uploadIdFromSrc } from "@/lib/shared/inline-images";
import type { UploadInfo } from "@/lib/shared/types";

interface Options {
  editor: React.RefObject<HTMLDivElement | null>;
  /** Called after the editor's content was changed from here. */
  onChange: () => void;
  onError: (message: string) => void;
  /** Bytes still free under the per-message limit, not counting pictures. */
  freeBytes: () => number;
  limitBytes: number;
}

const PENDING_ATTR = "data-rexo-pending";

/** A caret position at a point on screen, in whichever form this browser offers it. */
function rangeAtPoint(x: number, y: number): Range | null {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  if (doc.caretPositionFromPoint) {
    const pos = doc.caretPositionFromPoint(x, y);
    if (!pos) return null;
    const range = document.createRange();
    range.setStart(pos.offsetNode, pos.offset);
    range.collapse(true);
    return range;
  }
  return document.caretRangeFromPoint?.(x, y) ?? null;
}

/**
 * Pictures placed in the body of the message: picked, pasted or dropped. Each
 * shows straight away from the local file, is scaled down if it is very large,
 * uploads in the background, and then points at its upload. The message's
 * HTML is the only record of which pictures it contains, so deleting one from
 * the text removes it from the message too.
 */
export function useInlineImages({ editor, onChange, onError, freeBytes, limitBytes }: Options) {
  const sizes = useRef(new Map<string, number>());
  const pendingBytes = useRef(new Map<string, number>());
  const savedRange = useRef<Range | null>(null);
  const [pending, setPending] = useState(0);

  /** Bytes taken by the pictures in the editor right now, including those still uploading. */
  const inlineBytes = useCallback((): number => {
    let total = 0;
    for (const size of pendingBytes.current.values()) total += size;
    const seen = new Set<string>();
    for (const img of editor.current?.querySelectorAll("img") ?? []) {
      const id = uploadIdFromSrc(img.getAttribute("src"));
      if (id && !seen.has(id)) {
        seen.add(id);
        total += sizes.current.get(id) ?? 0;
      }
    }
    return total;
  }, [editor]);

  /** Sizes of pictures already in the message when it was opened (a saved draft). */
  const register = useCallback((infos: UploadInfo[] | undefined) => {
    for (const info of infos ?? []) sizes.current.set(info.id, info.size);
  }, []);

  const saveSelection = useCallback(() => {
    const selection = window.getSelection();
    savedRange.current = selection && selection.rangeCount > 0 && editor.current?.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null;
  }, [editor]);

  const place = useCallback(
    (img: HTMLImageElement, at: Range | null) => {
      const root = editor.current;
      if (!root) return;
      const selection = window.getSelection();
      let range = at && root.contains(at.startContainer) ? at : null;
      if (!range && selection && selection.rangeCount > 0 && root.contains(selection.anchorNode)) range = selection.getRangeAt(0);
      if (range) {
        range.deleteContents();
        range.insertNode(img);
        // Put the caret after the picture so typing carries on from there.
        const after = document.createRange();
        after.setStartAfter(img);
        after.collapse(true);
        selection?.removeAllRanges();
        selection?.addRange(after);
      } else {
        root.appendChild(img);
      }
    },
    [editor],
  );

  const uploadInto = useCallback(
    (img: HTMLImageElement, file: File) => {
      const localId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      img.setAttribute(PENDING_ATTR, localId);
      pendingBytes.current.set(localId, file.size);
      setPending((n) => n + 1);
      const finish = () => {
        pendingBytes.current.delete(localId);
        setPending((n) => n - 1);
      };
      uploadFile(file, () => {}).promise.then(
        (info) => {
          finish();
          sizes.current.set(info.id, info.size);
          const local = img.src;
          img.removeAttribute(PENDING_ATTR);
          // Recipients' mail apps get the same rule as the editor: never wider than the message.
          img.removeAttribute("style");
          img.style.maxWidth = "100%";
          img.src = composeImageUrl(info.id);
          if (local.startsWith("blob:")) URL.revokeObjectURL(local);
          onChange();
        },
        (err: unknown) => {
          finish();
          if (img.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
          img.remove();
          onChange();
          if (!(err instanceof ApiError && err.code === "aborted")) onError(`"${file.name}" could not be added. ${messageOf(err)}`);
        },
      );
    },
    [onChange, onError],
  );

  /** Adds pictures at a position (or the caret). Returns the files that cannot go in the body. */
  const insertFiles = useCallback(
    async (files: File[], at: Range | null = savedRange.current): Promise<File[]> => {
      savedRange.current = null;
      const others = files.filter((f) => !canInline(f));
      for (const original of files.filter(canInline)) {
        const file = await prepareImage(original);
        const free = freeBytes() - inlineBytes();
        if (file.size > free) {
          onError(
            `"${original.name}" is too large to add. Attachments and pictures can total ${fileSize(limitBytes)} per message, and ${free > 0 ? `${fileSize(free)} is left` : "none of that is left"}.`,
          );
          continue;
        }
        const img = document.createElement("img");
        img.alt = original.name.replace(/\.[^.]+$/, "");
        img.src = URL.createObjectURL(file);
        // Faded until the upload has finished.
        img.style.opacity = "0.5";
        place(img, at);
        at = null;
        uploadInto(img, file);
        onChange();
      }
      return others;
    },
    [freeBytes, inlineBytes, limitBytes, onChange, onError, place, uploadInto],
  );

  /**
   * Pasted or dropped HTML can bring pictures from other websites, which would
   * not be sent, or embedded `data:` pictures. The second kind are uploaded like
   * any other; the first are removed so what you see is what is sent.
   */
  const cleanForeignImages = useCallback(() => {
    const root = editor.current;
    if (!root) return;
    let changed = false;
    for (const img of root.querySelectorAll("img")) {
      if (img.hasAttribute(PENDING_ATTR) || uploadIdFromSrc(img.getAttribute("src"))) continue;
      const file = dataUrlToFile(img.getAttribute("src") ?? "");
      if (file && file.size <= freeBytes() - inlineBytes()) {
        img.removeAttribute("width");
        img.removeAttribute("height");
        img.style.opacity = "0.5";
        uploadInto(img, file);
      } else {
        img.remove();
        changed = true;
      }
    }
    if (changed) onChange();
  }, [editor, freeBytes, inlineBytes, onChange, uploadInto]);

  const onPaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      const files = [...e.clipboardData.files].filter(canInline);
      if (files.length === 0) {
        // Let the browser paste, then tidy up whatever pictures came along.
        window.setTimeout(cleanForeignImages, 0);
        return;
      }
      e.preventDefault();
      saveSelection();
      void insertFiles(files);
    },
    [cleanForeignImages, insertFiles, saveSelection],
  );

  /** Pictures dropped on the text go where they were dropped; other files are handed back as attachments. */
  const onDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>, attach: (files: File[]) => void) => {
      const files = [...e.dataTransfer.files];
      if (files.length === 0) {
        window.setTimeout(cleanForeignImages, 0);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const others = await insertFiles(files, rangeAtPoint(e.clientX, e.clientY));
      if (others.length > 0) attach(others);
    },
    [cleanForeignImages, insertFiles],
  );

  return { pending, inlineBytes, register, saveSelection, insertFiles, onPaste, onDrop, cleanForeignImages };
}
