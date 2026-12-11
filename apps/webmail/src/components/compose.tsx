"use client";

import { BellRing, BookmarkPlus, Check, ChevronDown, ChevronUp, Maximize2, MessageSquareText, Minimize2, Paperclip, PenLine, Send, Signature as SignatureIcon, Sparkles, Trash2, Type, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher, messageOf, uploadFile } from "@/lib/client/api";
import { escapeHtml, fileSize, signatureHtml, startDraft, textToHtml, type ComposeKind, type DraftSignature } from "@/lib/client/format";
import { composeSignature, signatureBook, useSignatureBook } from "@/lib/client/signatures";
import { pickSignature, SIGNATURE_ATTR, type SignatureBook } from "@/lib/shared/signatures";
import { FormatToolbar, useRichEditor, type RichEditorApi } from "./editor/rich-tools";
import { deleteReply, saveReply, useSavedReplies } from "@/lib/client/mail-api";
import { REMIND_DAYS, type RemindDays } from "@/lib/client/mail-types";
import { setPrefs, usePrefs } from "@/lib/client/prefs";
import { whenLabel } from "@/lib/client/schedule";
import { warmSuggestions } from "@/lib/client/suggest-sources";
import { identityLabel, type Identity } from "@/lib/shared/sharing";
import { DEFAULT_UNDO_SEND_DELAY, type ComposePayload, type DraftState, type MessageDetail, type OutboxItem, type RestoredCompose, type SessionInfo, type UploadInfo } from "@/lib/shared/types";
import { useInlineImages } from "./compose-images/use-inline-images";
import { anyTracking, ComposeTrackingOptions, NO_TRACKING, TrackingIcon, type TrackingChoice, useDeliveryOptions } from "./delivery/compose-options";
import { SendLaterMenu } from "./reader-parts";
import { RecipientInput } from "./recipients/recipient-input";
import { Button, ConfirmDialog, cx, ErrorState, IconButton, InlineError, inputClass, Popover, Spinner } from "./ui";
// --- AI drafting ---
import { AiAssist, useAiStatus, useComposeAi } from "./ai/ai-assist";

export interface ComposeRequest {
  key: number;
  kind: ComposeKind;
  /** The message being answered or forwarded. */
  original?: { folder: string; uid: number };
  /** A saved draft to continue. */
  draft?: { folder: string; uid: number };
  /** Answering mail in a shared mailbox: send from it when this mailbox may. */
  suggestedFrom?: string;
  /** A message whose sending was undone, reopened exactly as it was. */
  restore?: RestoredCompose;
  /** Words typed in the quick reply, carried over into the full editor. */
  text?: string;
}

/** `later` is a message scheduled with Send later; `scheduled` is the undo-send countdown. */
export type ComposeResult = "sent" | "sent-not-saved" | "scheduled" | "later" | "saved" | "discarded" | "closed";

/** Shown in compose when several mailboxes are signed in, so the right one is used. */
export interface ComposeAccount {
  address: string;
  color: string;
  many: boolean;
}

interface Fields {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  format: "html" | "text";
  text: string;
  /** The chosen From address; empty for the mailbox's own. */
  from: string;
}

interface UploadItem {
  localId: string;
  name: string;
  size: number;
  progress: number;
  status: "uploading" | "done" | "error";
  error?: string;
  info?: UploadInfo;
  abort?: () => void;
}

type SaveState = { status: "idle" } | { status: "saving" } | { status: "saved"; at: Date } | { status: "error"; message: string };

const TITLES: Record<ComposeKind, string> = { new: "New message", reply: "Reply", replyAll: "Reply all", forward: "Forward" };
const AUTOSAVE_MS = 2500;

export function ComposeWindow({
  request,
  session,
  account,
  onClose,
  onEditSignatures,
}: {
  request: ComposeRequest;
  session: SessionInfo;
  account?: ComposeAccount;
  /** signatures: opens the signatures editor. */
  onEditSignatures?: () => void;
  /** `scheduled` comes with the held message, for the undo-send countdown; `later` with the time it will go. */
  onClose: (result: ComposeResult, scheduled?: OutboxItem, sendAt?: Date) => void;
}) {
  const [fields, setFields] = useState<Fields | null>(null);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [showCopies, setShowCopies] = useState(false);
  const [mode, setMode] = useState<"docked" | "minimised" | "full">("docked");
  const minimised = mode === "minimised";
  const [remindDays, setRemindDays] = useState<RemindDays | 0>(0);
  const remindRef = useRef<RemindDays | 0>(0);
  useEffect(() => {
    remindRef.current = remindDays;
  });
  const prefs = usePrefs();
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [attachError, setAttachError] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [version, setVersion] = useState(0);
  // HTML view of the message: the text being edited, or null when the normal editor shows.
  const [source, setSource] = useState<string | null>(null);
  const [sourceBusy, setSourceBusy] = useState(false);
  // signatures: the one in the message now, and whether it is still the automatic choice.
  const [signatureId, setSignatureId] = useState<string | null>(null);
  const signatureRef = useRef<{ id: string | null; text: string; auto: boolean; book: SignatureBook | null }>({ id: null, text: "", auto: false, book: null });
  const [editor0, setEditor0] = useState({ seed: 0, html: "" });
  const [hasDraft, setHasDraft] = useState(request.draft !== undefined);
  // Addresses this mailbox may send from. The server checks the choice again when sending.
  const identities = useSWR<{ items: Identity[] }, ApiError>("/mailapi/sharing/identities", fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  // delivery: read receipt and "opened" signal, both off until ticked.
  const deliveryOptions = useDeliveryOptions();
  // Opens and clicks start from the mailbox's own default, which is off unless changed in settings.
  const trackingStart: TrackingChoice = { ...NO_TRACKING, trackOpens: !!session.settings.trackingDefault?.opens && !!session.trackingAllowed?.opens, trackClicks: !!session.settings.trackingDefault?.clicks && !!session.trackingAllowed?.clicks };
  const [tracking, setTracking] = useState<TrackingChoice>(trackingStart);
  const [trackingOpen, setTrackingOpen] = useState(false);
  const trackingRef = useRef<TrackingChoice>(trackingStart);
  useEffect(() => {
    trackingRef.current = tracking;
  });

  // The values asynchronous work (autosave, send) needs at the moment it runs, not when it was scheduled.
  const html = useRef("");
  const threading = useRef<{ inReplyTo: string; references: string[] }>({ inReplyTo: "", references: [] });
  const draft = useRef<{ folder: string; uid: number } | null>(request.draft ?? null);
  const latest = useRef<{ fields: Fields | null; uploads: UploadItem[]; version: number; sending: boolean; imagesPending: number }>({
    fields: null,
    uploads: [],
    version: 0,
    sending: false,
    imagesPending: 0,
  });
  const savedVersion = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const toInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const touch = useCallback(() => setVersion((v) => v + 1), []);
  const editor = useRef<HTMLDivElement>(null);
  const syncHtml = useCallback(() => {
    html.current = editor.current?.innerHTML ?? "";
    touch();
  }, [touch]);
  const ed: RichEditorApi = useRichEditor(editor, syncHtml);
  const images = useInlineImages({
    editor,
    onChange: syncHtml,
    onError: setAttachError,
    freeBytes: () => session.maxAttachmentBytes - latest.current.uploads.reduce((sum, u) => sum + u.size, 0),
    limitBytes: session.maxAttachmentBytes,
  });

  useEffect(() => {
    latest.current = { fields, uploads, version, sending, imagesPending: images.pending };
  });

  const title = request.draft ? "Draft" : TITLES[request.kind];

  /* ------------------------------ Signatures ----------------------------- */

  /**
   * The signature a new message or reply starts with, as chosen in the
   * signatures settings for the address it is sent from. Never holds up the
   * message: if signatures cannot be read, it starts without one.
   */
  const startingSignature = async (kind: "new" | "reply"): Promise<DraftSignature | null> => {
    const book = await signatureBook();
    signatureRef.current = { id: null, text: "", auto: true, book };
    const chosen = pickSignature(book, kind, request.suggestedFrom ?? "", session.address);
    if (!chosen) return null;
    try {
      const signature = await composeSignature(chosen.id);
      images.register(signature.images);
      signatureRef.current = { ...signatureRef.current, id: chosen.id, text: signature.text };
      setSignatureId(chosen.id);
      return signature;
    } catch {
      return null;
    }
  };

  /* ------------------------------- Loading ------------------------------- */

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        let state: DraftState;
        let warning = "";
        if (request.restore) {
          const { payload, uploads: restoredUploads, inlineImages } = request.restore;
          const missing = (Array.isArray(payload.uploads) ? payload.uploads.length : 0) - restoredUploads.length;
          if (missing > 0) warning = missing === 1 ? "One attachment is no longer available. Attach it again." : `${missing} attachments are no longer available. Attach them again.`;
          state = {
            to: payload.to ?? "",
            cc: payload.cc ?? "",
            bcc: payload.bcc ?? "",
            subject: payload.subject ?? "",
            format: payload.format === "text" ? "text" : "html",
            html: payload.html ?? "",
            text: payload.text ?? "",
            uploads: restoredUploads,
            inReplyTo: payload.inReplyTo ?? "",
            references: Array.isArray(payload.references) ? payload.references : [],
            inlineImages,
            from: typeof payload.from === "string" ? payload.from : "",
          };
          // The read receipt and Track choices go with the message, so undoing a send does not drop them.
          // The server hands back the ticks it held; one it does not mention starts from the mailbox's default.
          const reopened = {
            readReceipt: payload.readReceipt === true,
            readSignal: !session.trackingAllowed && payload.readSignal === true,
            trackOpens: typeof payload.trackOpens === "boolean" ? payload.trackOpens && !!session.trackingAllowed?.opens : trackingStart.trackOpens,
            trackClicks: typeof payload.trackClicks === "boolean" ? payload.trackClicks && !!session.trackingAllowed?.clicks : trackingStart.trackClicks,
          };
          trackingRef.current = reopened;
          setTracking(reopened);
          draft.current = payload.draft ?? null;
          setHasDraft(draft.current !== null);
        } else if (request.draft) {
          state = await api<DraftState>(`/mailapi/drafts?folder=${encodeURIComponent(request.draft.folder)}&uid=${request.draft.uid}`);
        } else if (request.original && request.kind !== "new") {
          const { folder, uid } = request.original;
          // "compose" mode returns formatting-only HTML, safe to place in the editor as the quoted text.
          const [original, signature] = await Promise.all([
            api<MessageDetail>(`/mailapi/message?folder=${encodeURIComponent(folder)}&uid=${uid}&mode=compose`),
            startingSignature("reply"),
          ]);
          state = startDraft(request.kind, session.address, signature, original);
          if (request.kind === "forward" && original.attachments.length > 0) {
            try {
              state.uploads = (await api<{ items: UploadInfo[] }>("/mailapi/uploads/from-message", { method: "POST", body: { folder, uid } })).items;
            } catch (err) {
              warning = `The attachments were not added. ${messageOf(err)}`;
            }
          }
        } else {
          state = startDraft("new", session.address, await startingSignature("new"));
        }
        if (cancelled) return;
        // Words typed in the quick reply go first, above the signature and the quoted message.
        if (request.text?.trim() && !request.restore && !request.draft) {
          state.html = `${request.text
            .trim()
            .split(/\n/)
            .map((line) => `<div>${line ? escapeHtml(line) : "<br>"}</div>`)
            .join("")}${state.html}`;
          state.text = `${request.text.trim()}\n${state.text}`;
        }
        html.current = state.html;
        images.register(state.inlineImages);
        setEditor0({ seed: 0, html: state.html });
        threading.current = { inReplyTo: state.inReplyTo, references: state.references };
        setUploads(state.uploads.map((info) => ({ localId: info.id, name: info.filename, size: info.size, progress: 1, status: "done", info })));
        setShowCopies(!!state.cc || !!state.bcc);
        setNotice(warning);
        setFields({ to: state.to, cc: state.cc, bcc: state.bcc, subject: state.subject, format: state.format, text: state.text, from: state.from ?? "" });
        // A reopened message exists nowhere else yet: treat it as unsaved so closing keeps it in Drafts.
        if (request.restore || request.text?.trim()) touch();
      } catch (err) {
        if (!cancelled) setLoadError(messageOf(err));
      }
    })();
    return () => {
      cancelled = true;
    };
    // Runs once per compose window; the parent gives each request its own key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Brings the address suggestions up to date while the person is still deciding what to write.
  useEffect(() => warmSuggestions(), []);

  const ready = fields !== null;
  useEffect(() => {
    if (!ready) return;
    // Start where the person will type first: the recipient for a new message, the text for a reply.
    if (!latest.current.fields?.to && toInput.current) toInput.current.focus();
    else editor.current?.focus();
  }, [ready]);

  /* -------------------------------- Saving -------------------------------- */

  const payload = useCallback((): ComposePayload => {
    const f = latest.current.fields!;
    return {
      to: f.to,
      cc: f.cc,
      bcc: f.bcc,
      subject: f.subject,
      format: f.format,
      html: f.format === "html" ? html.current : "",
      text: f.format === "text" ? f.text : "",
      uploads: latest.current.uploads.flatMap((u) => (u.info ? [u.info.id] : [])),
      from: f.from || undefined,
      inReplyTo: threading.current.inReplyTo || undefined,
      references: threading.current.references,
      draft: draft.current,
      source: request.restore
        ? (request.restore.payload.source ?? null)
        : request.original && request.kind !== "new"
          ? { ...request.original, kind: request.kind === "forward" ? "forward" : "reply" }
          : null,
      readReceipt: trackingRef.current.readReceipt,
      readSignal: trackingRef.current.readSignal && f.format === "html",
      // Sent as false too, so a held message handed back by undo send keeps an untick of the default.
      trackOpens: trackingRef.current.trackOpens && f.format === "html",
      trackClicks: trackingRef.current.trackClicks && f.format === "html",
      ...(remindRef.current ? { remindIfNoReplyDays: remindRef.current } : {}),
    };
  }, [request]);

  /** Saves the draft. Saves are queued so two can never overlap and leave two copies behind. */
  const save = useCallback((): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      const now = latest.current;
      if (!now.fields || now.sending) return false;
      if (now.version === savedVersion.current) return true;
      if (now.uploads.some((u) => u.status === "uploading") || now.imagesPending > 0) {
        setSaveState({ status: "error", message: "Waiting for attachments and pictures to finish uploading." });
        return false;
      }
      setSaveState({ status: "saving" });
      try {
        const result = await api<{ folder: string; uid: number | null }>("/mailapi/drafts", { method: "POST", body: payload() });
        draft.current = result.uid ? { folder: result.folder, uid: result.uid } : null;
        setHasDraft(draft.current !== null);
        savedVersion.current = now.version;
        setSaveState({ status: "saved", at: new Date() });
        return true;
      } catch (err) {
        setSaveState({ status: "error", message: `Not saved. ${messageOf(err)}` });
        return false;
      }
    };
    const next = chain.current.then(run, run);
    chain.current = next.catch(() => false);
    return next;
  }, [payload]);

  useEffect(() => {
    if (!ready || sending || version === 0 || version === savedVersion.current) return;
    const timer = window.setTimeout(() => void save(), AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [version, ready, sending, save]);

  // Closing the tab with unsaved text gets the browser's own "leave site?" question.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (latest.current.version !== savedVersion.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const update = (patch: Partial<Fields>) => {
    setFields((f) => (f ? { ...f, ...patch } : f));
    setFieldErrors({});
    touch();
  };

  // A reply from a shared mailbox's folder goes out from that mailbox, if allowed and nothing else was chosen.
  const suggested = request.suggestedFrom?.toLowerCase();
  const suggestionAllowed = !!suggested && !!identities.data?.items.some((i) => i.address === suggested && i.kind !== "own");
  const suggestionApplied = useRef(false);
  useEffect(() => {
    if (!ready || suggestionApplied.current || !suggestionAllowed || request.draft) return;
    suggestionApplied.current = true;
    setFields((f) => (f && !f.from ? { ...f, from: suggested ?? "" } : f));
  }, [ready, suggestionAllowed, suggested, request.draft]);
  // --- AI drafting ---
  const aiStatus = useAiStatus();
  const aiBridge = useComposeAi({
    editor,
    html,
    format: () => latest.current.fields?.format ?? "html",
    getText: () => latest.current.fields?.text ?? "",
    setText: (text) => update({ text }),
    touch,
  });

  /* ------------------------------ Attachments ----------------------------- */

  const addFiles = (files: File[]) => {
    if (files.length === 0) return;
    setAttachError("");
    const used = uploads.reduce((sum, u) => sum + u.size, 0) + (fields?.format === "html" ? images.inlineBytes() : 0);
    const adding = files.reduce((sum, f) => sum + f.size, 0);
    const limit = session.maxAttachmentBytes;
    // Checked here for a fast answer; the server checks again and has the final say.
    if (used + adding > limit) {
      const left = Math.max(0, limit - used);
      setAttachError(
        `${files.length === 1 ? `"${files[0]!.name}" is` : "Those files are"} too large to attach. Attachments can total ${fileSize(limit)} per message, and ${left > 0 ? `${fileSize(left)} is left` : "none of that is left"}.`,
      );
      return;
    }
    for (const file of files) {
      const localId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const patch = (change: Partial<UploadItem>) => setUploads((list) => list.map((u) => (u.localId === localId ? { ...u, ...change } : u)));
      const handle = uploadFile(file, (progress) => patch({ progress }));
      setUploads((list) => [...list, { localId, name: file.name, size: file.size, progress: 0, status: "uploading", abort: handle.abort }]);
      handle.promise.then(
        (info) => {
          patch({ status: "done", progress: 1, info, name: info.filename, abort: undefined });
          touch();
        },
        (err: unknown) => {
          if (err instanceof ApiError && err.code === "aborted") return;
          patch({ status: "error", error: messageOf(err), abort: undefined });
        },
      );
    }
  };

  const removeUpload = (item: UploadItem) => {
    item.abort?.();
    setUploads((list) => list.filter((u) => u.localId !== item.localId));
    setAttachError("");
    if (item.info) {
      void api(`/mailapi/uploads?id=${encodeURIComponent(item.info.id)}`, { method: "DELETE" }).catch(() => {});
      touch();
    }
  };

  /* ------------------------------- Rich text ------------------------------ */

  const command = ed.command;

  /** HTML view: shows the message's HTML; on return the server cleans it before the editor shows it. */
  const openSource = () => {
    ed.setSelectedImg(null);
    ed.closeLink();
    setSource(editor.current?.innerHTML ?? html.current);
  };
  const closeSource = async () => {
    if (source === null) return;
    setSourceBusy(true);
    setAttachError("");
    try {
      const clean = (await api<{ html: string }>("/mailapi/compose-html/clean", { method: "POST", body: { html: source } })).html;
      html.current = clean;
      // A new seed remounts the editor so it starts from the cleaned HTML.
      setEditor0((e) => ({ seed: e.seed + 1, html: clean }));
      setSource(null);
      touch();
    } catch (err) {
      setAttachError(messageOf(err));
    } finally {
      setSourceBusy(false);
    }
  };

  /**
   * Puts a different signature in the message, or takes it out (null). The
   * signature sits in its own marked block, so only that block changes.
   */
  const applySignature = async (id: string | null, manual: boolean) => {
    if (manual) signatureRef.current.auto = false;
    let next: (DraftSignature & { images: UploadInfo[] }) | null = null;
    if (id) {
      try {
        next = await composeSignature(id);
      } catch (err) {
        setNotice(`The signature could not be added. ${messageOf(err)}`);
        return;
      }
      images.register(next.images);
    }
    const f = latest.current.fields;
    if (!f) return;
    if (f.format === "html") {
      const root = editor.current;
      if (!root) return;
      const existing = root.querySelector(`[${SIGNATURE_ATTR}]`);
      if (existing && next) existing.innerHTML = next.html;
      else if (existing) {
        // Take the blank line that came with it too.
        const before = existing.previousElementSibling;
        if (before && before.tagName === "DIV" && before.innerHTML === "<br>") before.remove();
        existing.remove();
      } else if (next) {
        const box = document.createElement("template");
        box.innerHTML = `<div><br></div>${signatureHtml(next)}`;
        // Above the quoted message or forwarded text, below what the person wrote.
        const quote = [...root.children].find((el) => el.tagName === "BLOCKQUOTE" || /^-{5,} ?Forwarded message/.test(el.textContent?.trim() ?? ""));
        const anchor = quote?.tagName === "BLOCKQUOTE" && /wrote:\s*$/.test(quote.previousElementSibling?.textContent ?? "") ? quote.previousElementSibling : quote;
        if (anchor) root.insertBefore(box.content, anchor);
        else root.append(box.content);
      }
      html.current = root.innerHTML;
      touch();
    } else {
      const old = signatureRef.current.text;
      const block = next ? `-- \n${next.text}` : "";
      let text = f.text;
      if (old && text.includes(`-- \n${old}`)) text = text.replace(`-- \n${old}`, block).replace(/\n{3,}$/, "\n");
      else if (next) text = `${text.replace(/\s+$/, "")}\n\n${block}`;
      update({ text });
    }
    signatureRef.current = { ...signatureRef.current, id, text: next?.text ?? "" };
    setSignatureId(id);
  };

  const switchFormat = () => {
    if (!fields || source !== null) return;
    if (fields.format === "html") {
      if (editor.current?.querySelector("img")) setNotice("Plain text cannot show pictures, so they were left out.");
      update({ format: "text", text: editor.current?.innerText ?? "" });
    } else {
      const next = textToHtml(fields.text);
      html.current = next;
      // A new seed remounts the editor so it starts from the converted text.
      setEditor0((e) => ({ seed: e.seed + 1, html: next }));
      update({ format: "html" });
    }
  };

  // signatures: changing From brings in that address's signature, unless one was picked by hand.
  const lastFrom = useRef<string | null>(null);
  const from = fields?.from;
  useEffect(() => {
    if (from === undefined) return;
    if (lastFrom.current === null || lastFrom.current === from) {
      lastFrom.current = from;
      return;
    }
    lastFrom.current = from;
    const s = signatureRef.current;
    if (!s.auto || !s.book) return;
    const chosen = pickSignature(s.book, request.kind === "new" ? "new" : "reply", from, session.address);
    if ((chosen?.id ?? null) !== s.id) void applySignature(chosen?.id ?? null, false);
    // Runs when From changes; applySignature reads everything else from refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from]);

  /* --------------------------- Send, close, discard ------------------------ */

  const send = async (sendAt?: Date) => {
    if (!fields || sending) return;
    setSendError("");
    if (source !== null) return setSendError("Go back to the editor first, so the HTML can be checked, then send.");
    if (uploads.some((u) => u.status === "uploading")) return setSendError("Wait for the attachments to finish uploading, then send.");
    if (uploads.some((u) => u.status === "error")) return setSendError("One attachment did not upload. Remove it, or attach it again, then send.");
    if (fields.format === "html" && images.pending > 0) return setSendError("Wait for the pictures to finish uploading, then send.");
    if (!fields.to.trim() && !fields.cc.trim() && !fields.bcc.trim()) {
      setFieldErrors({ to: "Add at least one recipient." });
      toInput.current?.focus();
      return;
    }
    setSending(true);
    latest.current.sending = true;
    // Let a save that is already under way finish, so the draft it wrote is the one removed after sending.
    await chain.current;
    try {
      // Send later: the server holds the message until then, like undo send but for longer.
      if (sendAt) {
        const result = await api<{ ok: boolean; scheduled?: OutboxItem }>("/mailapi/send", { method: "POST", body: { ...payload(), sendAt: sendAt.toISOString() } });
        savedVersion.current = latest.current.version;
        onClose("later", result.scheduled, sendAt);
        return;
      }
      // With undo send on, the server holds the message for a few seconds; otherwise it goes at once.
      if ((session.settings.undoSendSeconds ?? DEFAULT_UNDO_SEND_DELAY) > 0) {
        const item = await api<OutboxItem>("/mailapi/outbox", { method: "POST", body: payload() });
        savedVersion.current = latest.current.version;
        onClose("scheduled", item);
        return;
      }
      const result = await api<{ savedToSent: boolean }>("/mailapi/send", { method: "POST", body: payload() });
      savedVersion.current = latest.current.version;
      onClose(result.savedToSent ? "sent" : "sent-not-saved");
    } catch (err) {
      setSending(false);
      if (err instanceof ApiError && Object.keys(err.fields).length > 0) {
        setFieldErrors(err.fields);
        if (err.fields.cc || err.fields.bcc) setShowCopies(true);
      }
      setSendError(messageOf(err));
    }
  };

  const close = async () => {
    if (!fields) return onClose("closed");
    if (version === savedVersion.current) return onClose(version === 0 ? "closed" : "saved");
    if (await save()) onClose("saved");
  };

  const discard = async () => {
    setDiscarding(true);
    await chain.current;
    for (const u of uploads) {
      u.abort?.();
      if (u.info) void api(`/mailapi/uploads?id=${encodeURIComponent(u.info.id)}`, { method: "DELETE" }).catch(() => {});
    }
    try {
      if (draft.current) await api("/mailapi/drafts", { method: "DELETE", body: draft.current });
      savedVersion.current = latest.current.version;
      onClose("discarded");
    } catch (err) {
      setDiscarding(false);
      setConfirmDiscard(false);
      setSendError(`The draft could not be deleted. ${messageOf(err)}`);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void send();
    } else if (e.key === "Escape" && !e.defaultPrevented && !ed.link) {
      e.preventDefault();
      void close();
    }
  };

  /* --------------------------------- Render -------------------------------- */

  const saveLabel =
    saveState.status === "saving"
      ? "Saving"
      : saveState.status === "saved"
        ? `Saved to Drafts at ${saveState.at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`
        : saveState.status === "error"
          ? saveState.message
          : "";
  const lineClass = "flex items-center gap-2 border-b border-line px-4";
  const lineInput = "h-10 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted";
  const hasContent = version > 0 || hasDraft;

  return (
    <div
      role="dialog"
      aria-label={title}
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length === 0) return;
        e.preventDefault();
        addFiles([...e.dataTransfer.files]);
      }}
      className={cx(
        "slide-up fixed z-[45] flex flex-col border-line bg-surface shadow-lift",
        mode === "minimised"
          ? "bottom-0 right-3 w-72 rounded-t-2xl border md:right-6"
          : mode === "full"
            ? "inset-0 md:inset-x-[max(1.5rem,calc(50vw-32rem))] md:bottom-6 md:top-6 md:rounded-3xl md:border"
            : "inset-0 md:inset-auto md:bottom-0 md:right-6 md:h-[min(700px,calc(100dvh-4rem))] md:w-[620px] md:rounded-t-3xl md:border",
      )}
    >
      <header className="flex h-12 shrink-0 items-center gap-1 rounded-t-[inherit] border-b border-line pl-4 pr-1.5">
        {account?.many && <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: account.color }} />}
        <h2 className="heading truncate text-sm">{fields?.subject.trim() || title}</h2>
        <p className={cx("ml-2 mr-auto truncate text-xs", saveState.status === "error" ? "text-danger" : "text-muted")} aria-live="polite">
          {saveLabel}
        </p>
        <IconButton label={minimised ? "Show the message" : "Minimise"} onClick={() => setMode((m) => (m === "minimised" ? "docked" : "minimised"))} className="max-md:hidden">
          {minimised ? <ChevronUp className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
        </IconButton>
        {!minimised && (
          <IconButton label={mode === "full" ? "Dock to the corner" : "Full screen"} onClick={() => setMode((m) => (m === "full" ? "docked" : "full"))} className="max-md:hidden">
            {mode === "full" ? <Minimize2 className="size-4" aria-hidden /> : <Maximize2 className="size-4" aria-hidden />}
          </IconButton>
        )}
        <IconButton label="Save and close" shortcut="Esc" onClick={() => void close()}>
          <X className="size-4" aria-hidden />
        </IconButton>
      </header>

      {minimised ? null : loadError ? (
        <ErrorState message={loadError} />
      ) : !fields ? (
        <div className="grid flex-1 place-items-center">
          <Spinner label={request.draft ? "Opening draft" : "Preparing message"} />
        </div>
      ) : (
        <>
          <FromLine
            identities={identities.data?.items}
            own={session.address}
            value={fields.from}
            error={fieldErrors.from}
            onChange={(from) => update({ from })}
            lineClass={lineClass}
            account={account}
          />
          <div className={lineClass}>
            <label htmlFor="compose-to" className="w-12 shrink-0 text-sm text-muted">
              To
            </label>
            <RecipientInput
              id="compose-to"
              inputRef={toInput}
              value={fields.to}
              onChange={(to) => update({ to })}
              placeholder="name@example.org, another@example.org"
              invalid={!!fieldErrors.to}
              describedBy={fieldErrors.to ? "compose-to-error" : undefined}
              className={lineInput}
            />
            {!showCopies && (
              <button type="button" className="shrink-0 rounded-lg px-2 py-1 text-xs font-semibold text-muted hover:bg-blush hover:text-ink" onClick={() => setShowCopies(true)}>
                Cc Bcc
              </button>
            )}
          </div>
          {fieldErrors.to && (
            <div className="border-b border-line px-4 py-1.5">
              <InlineError id="compose-to-error">{fieldErrors.to}</InlineError>
            </div>
          )}
          {showCopies &&
            (["cc", "bcc"] as const).map((name) => (
              <div key={name}>
                <div className={lineClass}>
                  <label htmlFor={`compose-${name}`} className="w-12 shrink-0 text-sm text-muted">
                    {name === "cc" ? "Cc" : "Bcc"}
                  </label>
                  <RecipientInput
                    id={`compose-${name}`}
                    value={fields[name]}
                    onChange={(value) => update({ [name]: value })}
                    invalid={!!fieldErrors[name]}
                    describedBy={fieldErrors[name] ? `compose-${name}-error` : undefined}
                    className={lineInput}
                  />
                </div>
                {fieldErrors[name] && (
                  <div className="border-b border-line px-4 py-1.5">
                    <InlineError id={`compose-${name}-error`}>{fieldErrors[name]}</InlineError>
                  </div>
                )}
              </div>
            ))}
          <div className={lineClass}>
            <label htmlFor="compose-subject" className="w-12 shrink-0 text-sm text-muted">
              Subject
            </label>
            <input id="compose-subject" value={fields.subject} maxLength={900} onChange={(e) => update({ subject: e.target.value })} className={cx(lineInput, "font-medium")} />
          </div>

          {fields.format === "html" && (
            <div className="relative shrink-0 border-b border-line">
              {source === null ? (
                <FormatToolbar
                  ed={ed}
                  editor={editor}
                  label="Formatting"
                  collapsible={mode !== "full"}
                  onPickImages={(files) => {
                    setAttachError("");
                    ed.restore();
                    images.saveSelection();
                    void images.insertFiles(files).then((others) => addFiles(others));
                  }}
                  onSource={openSource}
                />
              ) : (
                <div className="flex flex-wrap items-center gap-2 px-3 py-1.5">
                  <span className="text-xs font-semibold">HTML</span>
                  <span className="mr-auto text-xs text-muted">Edit or paste HTML. Scripts, forms and outside pictures are removed when you go back.</span>
                  <Button variant="primary" className="h-8 px-3 text-xs" busy={sourceBusy} onClick={() => void closeSource()}>
                    Back to editor
                  </Button>
                </div>
              )}
            </div>
          )}

          <div className="pane-scroll min-h-0 flex-1 px-4 py-3" onClick={(e) => e.target === e.currentTarget && editor.current?.focus()}>
            {notice && (
              <p role="status" className="mb-3 rounded-xl bg-sun-tint px-3 py-2 text-xs">
                {notice}
              </p>
            )}
            {fields.format === "html" && source !== null ? (
              <textarea
                aria-label="Message as HTML"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                spellCheck={false}
                className="block min-h-full w-full resize-none bg-transparent font-mono text-xs leading-relaxed outline-none"
                rows={16}
              />
            ) : fields.format === "html" ? (
              <RichEditor
                key={editor0.seed}
                editorRef={editor}
                initialHtml={editor0.html}
                editorProps={ed.editorProps}
                onChange={(value) => {
                  html.current = value;
                  touch();
                }}
                onPaste={(e) => {
                  setAttachError("");
                  // A web address pasted over selected words turns them into a link.
                  const pasted = e.clipboardData.getData("text/plain").trim();
                  const selection = window.getSelection();
                  if (e.clipboardData.files.length === 0 && /^https?:\/\/\S+$/i.test(pasted) && selection && !selection.isCollapsed) {
                    e.preventDefault();
                    ed.keep();
                    ed.command("createLink", pasted);
                    return;
                  }
                  images.onPaste(e);
                }}
                onDrop={(e) => {
                  setAttachError("");
                  void images.onDrop(e, addFiles);
                }}
              />
            ) : (
              <textarea
                ref={editor as unknown as React.RefObject<HTMLTextAreaElement>}
                aria-label="Message"
                placeholder="Write your message"
                value={fields.text}
                onChange={(e) => update({ text: e.target.value })}
                className="block min-h-full w-full resize-none bg-transparent font-mono text-sm leading-relaxed outline-none placeholder:font-sans placeholder:text-muted"
                rows={12}
              />
            )}
          </div>

          {/* --- AI drafting --- */}
          {aiStatus && prefs.aiOn && (
            <AiAssist
              status={aiStatus}
              bridge={aiBridge}
              csrf={session.csrf}
              subject={fields.subject}
              original={request.original && request.kind !== "new" ? request.original : undefined}
            />
          )}
          {aiStatus && !prefs.aiOn && (
            <p className="flex shrink-0 items-center gap-2 border-t border-line px-4 py-2 text-xs text-muted">
              <Sparkles className="size-3.5" aria-hidden />
              <span>
                Writing assistant is off.{aiStatus.provider ? ` It runs on ${aiStatus.provider.label}${aiStatus.provider.selfHosted ? ", your organisation’s own server" : ""}.` : ""}
              </span>
              <button type="button" className="ml-auto shrink-0 whitespace-nowrap font-semibold text-ink hover:underline" onClick={() => setPrefs({ aiOn: true })}>
                Turn on
              </button>
            </p>
          )}

          {(uploads.length > 0 || attachError) && (
            <div className="pane-scroll max-h-40 shrink-0 border-t border-line px-3 py-2">
              <ul className="grid gap-1.5" aria-label="Attachments">
                {uploads.map((u) => (
                  <li key={u.localId} className="flex items-center gap-2.5 rounded-xl bg-blush px-2.5 py-1.5 text-sm">
                    <Paperclip className="size-3.5 shrink-0 text-muted" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="truncate font-medium">{u.name}</span>
                        <span className="shrink-0 text-xs text-muted">{fileSize(u.size)}</span>
                      </span>
                      {u.status === "uploading" && (
                        <span className="mt-1 flex items-center gap-2">
                          <progress value={u.progress} max={1} aria-label={`Uploading ${u.name}`} className="h-1 flex-1 overflow-hidden rounded-full [&::-moz-progress-bar]:bg-brand [&::-webkit-progress-bar]:bg-line [&::-webkit-progress-value]:bg-brand" />
                          <span className="w-9 shrink-0 text-right text-xs tabular-nums text-muted">{Math.round(u.progress * 100)}%</span>
                        </span>
                      )}
                      {u.status === "error" && <span className="block text-xs text-danger">{u.error}</span>}
                    </span>
                    <IconButton label={u.status === "uploading" ? `Cancel upload of ${u.name}` : `Remove ${u.name}`} onClick={() => removeUpload(u)} className="!size-7">
                      <X className="size-3.5" aria-hidden />
                    </IconButton>
                  </li>
                ))}
              </ul>
              {attachError && (
                <div className="mt-1.5">
                  <InlineError>{attachError}</InlineError>
                </div>
              )}
            </div>
          )}

          {trackingOpen && (
            <div className="shrink-0">
              <ComposeTrackingOptions value={tracking} onChange={setTracking} format={fields.format} options={deliveryOptions} allowed={session.trackingAllowed} />
              <div className="flex items-center gap-2 border-t border-line px-4 py-2.5 text-sm">
                <BellRing className="size-4 shrink-0 text-muted" aria-hidden />
                <label htmlFor="compose-remind" className="font-medium">
                  Remind me if no reply
                </label>
                <select id="compose-remind" value={remindDays} onChange={(e) => setRemindDays(Number(e.target.value) as RemindDays | 0)} className="ml-auto h-8 rounded-lg border border-line-strong bg-surface px-2 text-sm">
                  <option value={0}>Off</option>
                  {REMIND_DAYS.map((d) => (
                    <option key={d} value={d}>
                      {d === 1 ? "After 1 day" : `After ${d} days`}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          {sendError && (
            <div className="shrink-0 border-t border-line px-4 py-2">
              <InlineError>{sendError}</InlineError>
            </div>
          )}

          <footer className="flex shrink-0 items-center gap-1 border-t border-line px-3 py-2.5">
            <div className="flex">
              <Button variant="primary" busy={sending} onClick={() => void send()} title="Send (Ctrl+Enter)" className="rounded-r-none pl-4 pr-3.5">
                {!sending && <Send className="size-4" aria-hidden />}
                {sending ? "Sending" : "Send"}
              </Button>
              <SendLaterMenu disabled={sending} attached onPick={(at) => void send(at)} />
            </div>
            <SavedReplies
              currentHtml={() => (fields.format === "html" ? html.current : textToHtml(fields.text))}
              subject={fields.subject}
              onInsert={(reply) => {
                if (fields.format === "html") command("insertHTML", reply.html);
                else update({ text: `${(reply.html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/div>\s*<div>/gi, "\n").replace(/<[^>]+>/g, ""))}\n${fields.text}` });
                if (reply.subject && !fields.subject.trim()) update({ subject: reply.subject });
              }}
            />
            <SignaturePicker current={signatureId} onPick={(id) => void applySignature(id, true)} onEdit={onEditSignatures} />
            <input
              ref={fileInput}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                addFiles([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
            <IconButton label={`Attach files (up to ${fileSize(session.maxAttachmentBytes)} in total)`} onClick={() => fileInput.current?.click()}>
              <Paperclip className="size-4" aria-hidden />
            </IconButton>
            <IconButton label={fields.format === "html" ? "Switch to plain text" : "Switch to rich text"} aria-pressed={fields.format === "text"} active={fields.format === "text"} onClick={switchFormat}>
              <Type className="size-4" aria-hidden />
            </IconButton>
            <IconButton
              label={anyTracking(tracking) || remindDays ? "Receipts, tracking and reminders (some on)" : "Receipts, tracking and reminders"}
              aria-expanded={trackingOpen}
              active={trackingOpen || anyTracking(tracking) || !!remindDays}
              onClick={() => setTrackingOpen((v) => !v)}
            >
              <TrackingIcon active={anyTracking(tracking) || !!remindDays} />
            </IconButton>
            <IconButton label="Discard" onClick={() => (hasContent ? setConfirmDiscard(true) : onClose("closed"))} className="ml-auto">
              <Trash2 className="size-4" aria-hidden />
            </IconButton>
          </footer>
        </>
      )}

      <ConfirmDialog open={confirmDiscard} danger busy={discarding} title="Discard this message?" confirmLabel="Discard" onClose={() => setConfirmDiscard(false)} onConfirm={() => void discard()}>
        <p>What you have written will be deleted, including the copy in Drafts.</p>
      </ConfirmDialog>
    </div>
  );
}

/**
 * The From choice. Shown only when there is a choice: the mailbox's own
 * address plus aliases and the mailboxes it may send as or on behalf of.
 */
function FromLine({
  identities,
  own,
  value,
  error,
  onChange,
  lineClass,
  account,
}: {
  identities: Identity[] | undefined;
  own: string;
  value: string;
  error?: string;
  onChange: (from: string) => void;
  lineClass: string;
  account?: ComposeAccount;
}) {
  const options = identities ?? [];
  const chosen = value.toLowerCase();
  const known = !chosen || chosen === own || options.some((i) => i.address === chosen);
  // With several mailboxes signed in, From is always shown, in that mailbox's colour.
  if (options.length <= 1 && !chosen && !account?.many) return null;
  return (
    <>
      <div className={lineClass}>
        <label htmlFor="compose-from" className="w-12 shrink-0 text-sm text-muted">
          From
        </label>
        {account?.many && <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: account.color }} />}
        <select
          id="compose-from"
          value={chosen && chosen !== own ? chosen : ""}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "compose-from-error" : undefined}
          className="h-10 min-w-0 flex-1 truncate bg-transparent text-sm outline-none"
        >
          {options.length === 0 && <option value="">{own}</option>}
          {options.map((i) => (
            <option key={i.address} value={i.kind === "own" ? "" : i.address}>
              {i.kind === "own" ? own : identityLabel(i)}
            </option>
          ))}
          {!known && <option value={chosen}>{chosen} (you may no longer send from this address)</option>}
        </select>
      </div>
      {error && (
        <div className="border-b border-line px-4 py-1.5">
          <InlineError id="compose-from-error">{error}</InlineError>
        </div>
      )}
    </>
  );
}

function RichEditor({
  initialHtml,
  onChange,
  onPaste,
  onDrop,
  editorRef,
  editorProps,
}: {
  initialHtml: string;
  onChange: (html: string) => void;
  onPaste: (e: React.ClipboardEvent<HTMLDivElement>) => void;
  onDrop: (e: React.DragEvent<HTMLDivElement>) => void;
  editorRef: React.RefObject<HTMLDivElement | null>;
  /** Shortcuts, quick formatting and picture selection from the shared editor tools. */
  editorProps: RichEditorApi["editorProps"];
}) {
  // The starting HTML is either built from escaped text or comes from the server's
  // compose sanitiser (formatting and the person's own uploaded pictures only: no
  // scripts, other images, style sheets or handlers).
  useEffect(() => {
    if (editorRef.current) editorRef.current.innerHTML = initialHtml;
    // Set once; afterwards the browser owns the content and React must not rewrite it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={editorRef}
      role="textbox"
      aria-multiline="true"
      aria-label="Message"
      data-placeholder="Write your message"
      contentEditable
      suppressContentEditableWarning
      {...editorProps}
      onInput={(e) => onChange(e.currentTarget.innerHTML)}
      onPaste={onPaste}
      onDrop={onDrop}
      className="editor min-h-full text-[0.94rem]"
    />
  );
}

/** signatures: switch the signature in this message, take it out, or go to the signatures editor. */
function SignaturePicker({ current, onPick, onEdit }: { current: string | null; onPick: (id: string | null) => void; onEdit?: () => void }) {
  const [enabled, setEnabled] = useState(false);
  const { book, loading, error } = useSignatureBook(enabled);
  const items = book?.items ?? [];
  const row = (on: boolean) => cx("flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm hover:bg-blush", on && "font-semibold");
  return (
    <Popover label="Signature" icon={<SignatureIcon className="size-4" aria-hidden />} align="left" up width="w-72" onOpenChange={(open) => open && setEnabled(true)}>
      {(close) => (
        <div className="grid gap-0.5">
          <p className="px-2.5 pb-1 pt-1 text-xs font-semibold text-muted">Signature in this message</p>
          {loading && <p className="px-2.5 py-2 text-sm text-muted">Loading…</p>}
          {error && <p className="px-2.5 py-2 text-sm text-muted">Signatures could not be loaded.</p>}
          {!loading && !error && (
            <ul className="pane-scroll grid max-h-60 gap-0.5">
              {items.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className={row(current === s.id)}
                    onClick={() => {
                      close();
                      onPick(s.id);
                    }}
                  >
                    <Check className={cx("size-4 shrink-0 text-brand-text", current !== s.id && "invisible")} aria-hidden />
                    <span className="truncate">{s.name}</span>
                  </button>
                </li>
              ))}
              <li>
                <button
                  type="button"
                  className={row(current === null)}
                  onClick={() => {
                    close();
                    onPick(null);
                  }}
                >
                  <Check className={cx("size-4 shrink-0 text-brand-text", current !== null && "invisible")} aria-hidden />
                  No signature
                </button>
              </li>
            </ul>
          )}
          {onEdit && (
            <button
              type="button"
              onClick={() => {
                close();
                onEdit();
              }}
              className="mt-1 flex items-center gap-2.5 rounded-xl border-t border-line px-2.5 py-2 text-left text-sm hover:bg-blush"
            >
              <PenLine className="size-4 text-muted" aria-hidden /> {items.length === 0 ? "Create a signature" : "Edit signatures"}
            </button>
          )}
        </div>
      )}
    </Popover>
  );
}

/** Saved replies: put one into the message, or keep this message as a new one. */
function SavedReplies({ currentHtml, subject, onInsert }: { currentHtml: () => string; subject: string; onInsert: (reply: { html: string; subject?: string }) => void }) {
  const [enabled, setEnabled] = useState(false);
  const { replies, mutate, loading, error } = useSavedReplies(enabled);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  return (
    <Popover
      label="Saved replies"
      icon={<MessageSquareText className="size-4" aria-hidden />}
      align="left"
      up
      width="w-80"
      onOpenChange={(open) => {
        if (open) {
          setEnabled(true);
        } else {
          setNaming(false);
          setProblem("");
        }
      }}
    >
      {(close) =>
        naming ? (
          <form
            className="grid gap-2 p-1.5"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!name.trim()) return setProblem("Give it a name you will recognise.");
              setBusy(true);
              setProblem("");
              try {
                await saveReply({ name: name.trim().slice(0, 60), subject: subject.trim() || undefined, html: currentHtml() });
                await mutate();
                setNaming(false);
                setName("");
              } catch (err) {
                setProblem(messageOf(err));
              } finally {
                setBusy(false);
              }
            }}
          >
            <label className="grid gap-1.5 text-sm font-semibold">
              Name this reply
              <input data-autofocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className={cx(inputClass, "font-normal")} placeholder="For example: Thanks, back on Friday" />
            </label>
            <p className="text-xs text-muted">Saves the text written so far. Attachments and pictures aren&apos;t kept in saved replies.</p>
            <InlineError>{problem}</InlineError>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" className="h-9" onClick={() => setNaming(false)}>
                Back
              </Button>
              <Button type="submit" variant="primary" className="h-9" busy={busy}>
                Save reply
              </Button>
            </div>
          </form>
        ) : (
          <div className="grid gap-0.5">
            <p className="px-2.5 pb-1 pt-1 text-xs font-semibold text-muted">Saved replies</p>
            {loading && <p className="px-2.5 py-2 text-sm text-muted">Loading…</p>}
            {error && <p className="px-2.5 py-2 text-sm text-muted">Saved replies are not available on this server yet.</p>}
            {!loading && !error && replies.length === 0 && <p className="px-2.5 py-2 text-sm text-muted">None yet. Save answers you send often, then add them in one click.</p>}
            <ul className="pane-scroll grid max-h-60 gap-0.5">
              {replies.map((r) => (
                <li key={r.id} className="group/reply flex items-center gap-1 rounded-xl hover:bg-blush">
                  <button
                    type="button"
                    className="min-w-0 flex-1 px-2.5 py-2 text-left"
                    onClick={() => {
                      close();
                      onInsert(r);
                    }}
                  >
                    <span className="block truncate text-sm font-medium">{r.name}</span>
                    <span className="block truncate text-xs text-muted">{r.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}</span>
                  </button>
                  <IconButton
                    label={`Delete ${r.name}`}
                    className="!size-8 opacity-0 group-hover/reply:opacity-100 focus-visible:opacity-100"
                    onClick={async () => {
                      try {
                        await deleteReply(r.id);
                        await mutate();
                      } catch (err) {
                        setProblem(messageOf(err));
                      }
                    }}
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </IconButton>
                </li>
              ))}
            </ul>
            <InlineError>{problem}</InlineError>
            <button type="button" onClick={() => setNaming(true)} className="mt-1 flex items-center gap-2.5 rounded-xl border-t border-line px-2.5 py-2 text-left text-sm hover:bg-blush">
              <BookmarkPlus className="size-4 text-muted" aria-hidden /> Save this message as a reply
            </button>
          </div>
        )
      }
    </Popover>
  );
}

export { whenLabel };
