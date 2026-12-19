"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { api, uploadReplyImage, withAccount } from "@/lib/client/api";
import { signatureImageIdFromSrc, type SignatureBook } from "@/lib/shared/signatures";
import { Button } from "../ui";
import type { SavedSignature } from "./designer/canvas";
import { type DesignerImages, EmailDesigner } from "./designer/designer";
import { type EmailDesign, renderDesign } from "./designer/email-design";

const REPLY = { kind: "reply" as const };

/** Where the designer's pictures go: the API hosts them at a public address, because the reply goes to people outside. */
export const REPLY_IMAGES: DesignerImages = {
  upload: (file) => uploadReplyImage(file, file.name),
  recent: async () => (await api<{ items: { url: string; fileName: string; width: number | null; height: number | null }[] }>("/mailapi/mail-rules/images")).items,
};

/**
 * A signature's pictures live in webmail and need signing in, so people who
 * get the reply could not load them. On insert each one is uploaded like any
 * other picture of the reply and the signature points at the public copy.
 */
export async function publishSignatureImages(html: string, upload: (file: Blob, name: string) => Promise<{ url: string }> = uploadReplyImage): Promise<string> {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  for (const img of Array.from(doc.querySelectorAll("img"))) {
    const src = img.getAttribute("src") ?? "";
    if (/^https:\/\//i.test(src)) continue;
    let blob: Blob | null = null;
    if (signatureImageIdFromSrc(src)) {
      const response = await fetch(withAccount(src)).catch(() => null);
      blob = response?.ok ? await response.blob() : null;
    } else if (/^data:image\/(png|jpeg|gif|webp);base64,/i.test(src)) {
      blob = await (await fetch(src)).blob();
    }
    if (!blob) {
      // Anything else (an SVG, a picture that is gone) could not be shown to people outside anyway.
      img.remove();
      continue;
    }
    const { url } = await upload(blob, img.getAttribute("alt") || "signature-picture");
    img.setAttribute("src", url);
  }
  return doc.body.innerHTML;
}

async function loadSignatures(): Promise<SavedSignature[]> {
  const book = await api<SignatureBook>("/mailapi/signatures");
  return book.items.map((s) => ({ id: s.id, name: s.name, html: s.html, prepare: () => publishSignatureImages(s.html) }));
}

/** The designer over the whole window, above the settings dialog. */
export function ReplyDesignerDialog({ value, onDone, onCancel }: { value: EmailDesign; onDone: (design: EmailDesign) => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [design, setDesign] = useState(value);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      aria-label="Design the automatic reply"
      onCancel={(e) => {
        // Escape first lets go of a selected block (the designer handles that); here it closes without keeping changes.
        e.preventDefault();
        onCancel();
      }}
      className="m-0 h-dvh max-h-dvh w-screen max-w-none border-0 bg-bg p-0"
    >
      <EmailDesigner
        kind="reply"
        title="Design the automatic reply"
        value={value}
        onChange={(next) => setDesign(next)}
        images={REPLY_IMAGES}
        signatures={loadSignatures}
        actions={
          <>
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="brand" onClick={() => onDone(design)}>
              Done
            </Button>
          </>
        }
      />
    </dialog>
  );
}

/** A small, scaled-down view of the reply as mail apps show it. */
export function ReplyThumb({ design }: { design: EmailDesign }) {
  const html = useMemo(() => renderDesign(design, REPLY), [design]);
  return (
    <div className="relative h-56 overflow-hidden rounded-2xl border border-line bg-white" aria-hidden>
      <iframe
        title="Preview of the automatic reply"
        sandbox=""
        srcDoc={html}
        tabIndex={-1}
        className="pointer-events-none absolute left-0 top-0 h-[560px] w-[250%] origin-top-left scale-[0.4] border-0"
      />
    </div>
  );
}
