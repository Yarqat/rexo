import { findByContentId } from "@/lib/shared/inline-images";
import type { MessageDetail } from "@/lib/shared/types";
import { deriveKey, safeEqual, sign } from "./crypto";
import type { RawMessage } from "./imap";
import { htmlToText, sanitizeComposeHtml, sanitizeEmailHtml } from "./sanitize";
import { countRemoteImages } from "./remote-images";
import { unsubscribePlan } from "./unsubscribe";

/**
 * Image proxy links are signed for the mailbox they were made for, so the
 * proxy only ever fetches addresses that our own sanitiser found in a message
 * this user opened. It cannot be pointed at an arbitrary URL.
 */
function imageSignature(address: string, remoteUrl: string): string {
  return sign(deriveKey("image-proxy/v1"), `${address.toLowerCase()}\n${remoteUrl}`);
}

export function imageProxyUrl(address: string, remoteUrl: string, account?: string): string {
  return `/mailapi/image?u=${encodeURIComponent(remoteUrl)}&s=${imageSignature(address, remoteUrl)}${accountParam(account)}`;
}

/** `&account=<address>` for links the browser loads without our headers (pictures), when the request named a mailbox. */
function accountParam(account: string | undefined): string {
  return account ? `&account=${encodeURIComponent(account)}` : "";
}

export interface ViewLinks {
  /** The mailbox the request named (X-Rexo-Account or ?account=); repeated on every /mailapi link in the HTML. */
  account?: string;
}

export function isValidImageSignature(address: string, remoteUrl: string, signature: string): boolean {
  return safeEqual(imageSignature(address, remoteUrl), signature);
}

export type ViewMode = "block" | "proxy" | "compose";

/** Converts a fetched message into what the browser is allowed to see. */
export function toDetail(address: string, raw: RawMessage, mode: ViewMode, extra: Pick<MessageDetail, "auth" | "senderWarning"> = {}, links: ViewLinks = {}): MessageDetail {
  const { summary, structure } = raw;
  let html: string | null = null;
  let hasRemoteImages = false;
  const usedInline = new Set<string>();

  if (raw.rawHtml !== null) {
    if (mode === "compose") {
      html = sanitizeComposeHtml(raw.rawHtml, { signatureMarker: false });
    } else {
      const result = sanitizeEmailHtml(raw.rawHtml, {
        remoteImages: mode,
        proxyUrl: (url) => imageProxyUrl(address, url, links.account),
        cidUrl: (cid) => {
          // The message's own parts are not remote content, so they show without "Load images".
          const part = findByContentId(structure.inline, cid);
          if (!part) return null;
          usedInline.add(part.part);
          return `/mailapi/attachment?folder=${encodeURIComponent(summary.folder)}&uid=${summary.uid}&cid=${encodeURIComponent(part.contentId)}${accountParam(links.account)}`;
        },
      });
      html = result.html;
      hasRemoteImages = result.hasRemoteImages;
    }
  }

  // An image the body never refers to would otherwise be invisible: list it as an attachment.
  const orphans = structure.inline.filter((i) => !usedInline.has(i.part)).map(({ part, filename, contentType, size }) => ({ part, filename, contentType, size }));
  const attachments = [...structure.attachments, ...orphans];

  return {
    ...summary,
    hasAttachments: attachments.length > 0,
    bcc: raw.bcc,
    replyTo: raw.replyTo,
    inReplyTo: raw.inReplyTo,
    references: raw.references,
    html,
    text: raw.text || (raw.rawHtml !== null ? htmlToText(raw.rawHtml) : ""),
    attachments,
    hasRemoteImages,
    remoteImagesLoaded: hasRemoteImages && mode === "proxy",
    ...unsubscribeField(raw),
    ...remoteImagesField(raw.rawHtml, mode),
    ...(extra.auth ? { auth: extra.auth } : {}),
    ...(extra.senderWarning ? { senderWarning: extra.senderWarning } : {}),
  };
}

/** How the message can be unsubscribed from, when it says. The address itself stays on the server. */
function unsubscribeField(raw: Pick<RawMessage, "listUnsubscribe" | "listUnsubscribePost">): Pick<MessageDetail, "unsubscribe"> {
  const plan = unsubscribePlan(raw.listUnsubscribe ?? "", raw.listUnsubscribePost ?? "");
  return plan ? { unsubscribe: { method: plan.method } } : {};
}

/** How many pictures would come from other servers, and how many of those look like trackers. */
function remoteImagesField(rawHtml: string | null, mode: ViewMode): Pick<MessageDetail, "remoteImages"> {
  if (mode === "compose" || rawHtml === null) return {};
  const { count, trackers } = countRemoteImages(rawHtml);
  return count > 0 ? { remoteImages: { count, trackers, loaded: mode === "proxy" } } : {};
}
