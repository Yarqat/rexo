"use client";

import { Check, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher, messageOf } from "@/lib/client/api";
import { fileSize, shortDate } from "@/lib/client/format";
import type { HeldMessage, ModerationQueue } from "@/lib/shared/sharing";
import { Button, ConfirmDialog, EmptyState, ErrorState, InlineError, Modal, Spinner, useToast } from "../ui";

export const MODERATION_KEY = "/mailapi/sharing/moderation";

/** The moderation queue, shared by the menu entry (shown only to moderators) and the dialog. */
export function useModeration() {
  return useSWR<ModerationQueue, ApiError>(MODERATION_KEY, fetcher, { refreshInterval: 2 * 60_000, shouldRetryOnError: false, revalidateOnFocus: false });
}

/**
 * Messages sent to a moderated group wait here until one of its moderators
 * releases them (they are then delivered as sent) or declines them.
 */
export function ModerationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queue = useModeration();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [declining, setDeclining] = useState<HeldMessage | null>(null);

  async function run(message: HeldMessage, release: boolean) {
    setBusy(message.id);
    setError("");
    try {
      await api(`/mailapi/sharing/moderation/${message.groupId}/${message.id}`, { method: release ? "POST" : "DELETE" });
      toast(release ? `Released to ${message.groupAddress}.` : "Message declined and deleted.");
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(null);
      void queue.mutate();
    }
  }

  const items = queue.data?.items ?? [];
  const groups = queue.data?.groups ?? [];

  return (
    <>
      <Modal
        open={open}
        wide
        onClose={onClose}
        title="Messages waiting for a moderator"
        footer={
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        }
      >
        <div className="grid gap-4">
          <p className="prose-body text-sm text-muted">
            You moderate {groups.map((g) => g.address).join(", ") || "no groups"}. Messages from people who are not moderators wait here. Release a message to deliver it to the group, or decline it to delete it.
          </p>
          {queue.isLoading && !queue.data ? (
            <div className="grid place-items-center py-8">
              <Spinner label="Loading messages" />
            </div>
          ) : queue.error && !queue.data ? (
            <ErrorState message={queue.error.message} onRetry={() => void queue.mutate()} />
          ) : items.length === 0 ? (
            <EmptyState icon={<ShieldCheck className="size-6" aria-hidden />} title="Nothing is waiting">
              New messages that need your decision appear here.
            </EmptyState>
          ) : (
            <ul className="grid gap-2">
              {items.map((m) => (
                <li key={`${m.groupId}:${m.id}`} className="grid gap-2 rounded-2xl border border-line bg-surface p-3 sm:flex sm:items-center">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{m.subject || "(no subject)"}</p>
                    <p className="truncate text-xs text-muted">
                      From {m.from || m.sender || "an unknown sender"} to {m.groupAddress}
                    </p>
                    <p className="text-xs text-muted">
                      {m.arrivedAt ? shortDate(m.arrivedAt) : ""}
                      {m.arrivedAt ? " · " : ""}
                      {fileSize(m.size)}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button variant="primary" busy={busy === m.id} disabled={busy !== null} onClick={() => void run(m, true)}>
                      <Check className="size-4" aria-hidden /> Release
                    </Button>
                    <Button variant="ghost" disabled={busy !== null} onClick={() => setDeclining(m)}>
                      <Trash2 className="size-4" aria-hidden /> Decline
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <InlineError>{error}</InlineError>
        </div>
      </Modal>
      <ConfirmDialog
        open={declining !== null}
        danger
        title="Decline this message?"
        confirmLabel="Decline and delete"
        onClose={() => setDeclining(null)}
        onConfirm={() => {
          const message = declining;
          setDeclining(null);
          if (message) void run(message, false);
        }}
      >
        <p>
          &ldquo;{declining?.subject || "(no subject)"}&rdquo; will be deleted and not delivered to {declining?.groupAddress}. The sender is not told. This cannot be undone.
        </p>
      </ConfirmDialog>
    </>
  );
}
