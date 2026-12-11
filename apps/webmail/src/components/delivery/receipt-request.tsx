"use client";

import { MailQuestion } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";
import { api, ApiError, fetcher, messageOf } from "@/lib/client/api";
import type { ReceiptRequest } from "@/lib/shared/delivery";
import { InlineError } from "../ui";

/**
 * Shown when the sender of a received message asked for a read receipt.
 * Nothing is ever sent unless the person presses "Send receipt".
 */
export function ReceiptRequestBanner({ folder, uid }: { folder: string; uid: number }) {
  const key = `/mailapi/delivery/receipt?folder=${encodeURIComponent(folder)}&uid=${uid}`;
  const { data, mutate } = useSWR<{ request: ReceiptRequest | null }, ApiError>(key, fetcher, { revalidateOnFocus: false });
  const [busy, setBusy] = useState<"send" | "decline" | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<"sent" | "declined" | null>(null);

  const request = data?.request;
  if (done === "sent") return <p className="mb-3 rounded-xl border border-line px-3 py-2 text-xs text-muted">Read receipt sent.</p>;
  if (!request || request.answered || done) return null;

  async function answer(action: "send" | "decline") {
    setBusy(action);
    setError("");
    try {
      await api("/mailapi/delivery/receipt", { method: "POST", body: { folder, uid, action } });
      setDone(action === "send" ? "sent" : "declined");
      void mutate();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mb-3 rounded-xl border border-line bg-sky-tint/60 px-3 py-2 text-xs">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <MailQuestion className="size-3.5 shrink-0" aria-hidden />
        <span className="mr-auto">
          The sender asked for a read receipt{request.to ? <> to <strong className="font-semibold">{request.to}</strong></> : null}. It tells them you opened this message.
        </span>
        <button type="button" className="font-semibold text-ink underline disabled:opacity-50" disabled={busy !== null} onClick={() => void answer("send")}>
          {busy === "send" ? "Sending" : "Send receipt"}
        </button>
        <button type="button" className="text-muted underline disabled:opacity-50" disabled={busy !== null} onClick={() => void answer("decline")}>
          Don&apos;t send
        </button>
      </p>
      {error && (
        <div className="mt-1.5">
          <InlineError>{error}</InlineError>
        </div>
      )}
    </div>
  );
}
