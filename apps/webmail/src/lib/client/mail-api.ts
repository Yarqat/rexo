/** Calls to the newer `/mailapi` routes: labels, snooze, saved replies, unsubscribe and scheduled sending. */
import useSWR from "swr";
import type { LabelColor, RestoredCompose } from "@/lib/shared/types";
import { api, ApiError, fetcher } from "./api";
import type { Followup, Label, RemindDays, SavedReply } from "./mail-types";

export const LABELS_KEY = "/mailapi/labels";
export const TEMPLATES_KEY = "/mailapi/templates";

/** The mailbox's labels. An older server without labels gives an empty list, not an error. */
export function useLabels() {
  const swr = useSWR<{ items: Label[] }, ApiError>(LABELS_KEY, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  return { labels: swr.data?.items ?? [], error: swr.error, mutate: swr.mutate };
}

export function useSavedReplies(enabled = true) {
  const swr = useSWR<{ items: SavedReply[] }, ApiError>(enabled ? TEMPLATES_KEY : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  return { replies: swr.data?.items ?? [], error: swr.error, loading: swr.isLoading, mutate: swr.mutate };
}

export const createLabel = (name: string, color: LabelColor) => api<Label>(LABELS_KEY, { method: "POST", body: { name, color } });
export const updateLabel = (id: string, patch: { name?: string; color?: LabelColor }) => api<Label>(`${LABELS_KEY}/${encodeURIComponent(id)}`, { method: "PATCH", body: patch });
export const deleteLabel = (id: string) => api<unknown>(`${LABELS_KEY}/${encodeURIComponent(id)}`, { method: "DELETE" });

export const saveReply = (reply: { name: string; subject?: string; html: string }) => api<SavedReply>(TEMPLATES_KEY, { method: "POST", body: reply });
export const deleteReply = (id: string) => api<unknown>(`${TEMPLATES_KEY}/${encodeURIComponent(id)}`, { method: "DELETE" });

export interface SnoozeResult {
  items: Array<{ uid: number; until: string }>;
  undoId?: string;
}

export const snoozeMessages = (folder: string, uids: number[], until: Date) => api<SnoozeResult>("/mailapi/snooze", { method: "POST", body: { folder, uids, until: until.toISOString() } });
export const unsnoozeMessages = (uids: number[]) => api<{ affected: number }>("/mailapi/snooze", { method: "DELETE", body: { uids } });

export const unsubscribe = (folder: string, uid: number) => api<{ result: "done" | "open"; url?: string }>("/mailapi/unsubscribe", { method: "POST", body: { folder, uid } });

/**
 * Cancels a message scheduled to be sent later and hands back its content
 * for the compose window. Uses `DELETE /mailapi/outbox/:id`, and the older
 * `DELETE /mailapi/outbox` with the id in the body where that is missing.
 */
export async function cancelScheduled(id: string): Promise<RestoredCompose | null> {
  let result: { restored?: RestoredCompose } & Partial<RestoredCompose>;
  try {
    result = await api(`/mailapi/outbox/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) {
    if (!(err instanceof ApiError) || (err.status !== 404 && err.status !== 405)) throw err;
    result = await api("/mailapi/outbox", { method: "DELETE", body: { id } });
  }
  if (result.restored) return result.restored;
  if (result.payload) return { payload: result.payload, uploads: result.uploads ?? [], inlineImages: result.inlineImages ?? [] };
  return null;
}

/* ------------------------------ Follow-ups ------------------------------- */

export const FOLLOWUPS_KEY = "/mailapi/followups";

export function useFollowups() {
  const swr = useSWR<{ items: Followup[] }, ApiError>(FOLLOWUPS_KEY, fetcher, { refreshInterval: 5 * 60_000, revalidateOnFocus: false, shouldRetryOnError: false });
  return { followups: swr.data?.items ?? [], error: swr.error, loading: swr.isLoading, mutate: swr.mutate };
}

export const addFollowup = (folder: string, uid: number, days: RemindDays) => api<Followup>(FOLLOWUPS_KEY, { method: "POST", body: { folder, uid, days } });
export const deleteFollowup = (id: string) => api<unknown>(`${FOLLOWUPS_KEY}/${encodeURIComponent(id)}`, { method: "DELETE" });

/* --------------------------------- Notes --------------------------------- */

export const noteKey = (messageId: string) => `/mailapi/notes?messageId=${encodeURIComponent(messageId)}`;
export const saveNote = (messageId: string, note: string) => api<unknown>("/mailapi/notes", { method: "PUT", body: { messageId, note } });

/* ---------------------------- Mute and block ----------------------------- */

export const muteThread = (folder: string, uid: number) => api<{ id: string; messageId?: string; subject?: string; createdAt?: string }>("/mailapi/mute", { method: "POST", body: { folder, uid } });
export const unmute = (id: string) => api<unknown>(`/mailapi/mute/${encodeURIComponent(id)}`, { method: "DELETE" });
export const blockSender = (address: string) => api<{ id: string; value?: string; createdAt?: string }>("/mailapi/block", { method: "POST", body: { address } });
export const unblock = (id: string) => api<unknown>(`/mailapi/block/${encodeURIComponent(id)}`, { method: "DELETE" });

/* ------------------------- Trusted image senders ------------------------- */

export const trustImages = (change: { add?: string; remove?: string }) => api<{ trustedImageSenders?: string[] }>("/mailapi/settings/trusted-image-senders", { method: "POST", body: change });

/* ------------------------------ Search terms ----------------------------- */

export const parseKey = (q: string) => `/mailapi/search/parse?q=${encodeURIComponent(q)}`;
