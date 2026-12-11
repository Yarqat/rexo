"use client";

import { CircleAlert, CircleCheck, Inbox, ShieldAlert, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { AuthCard, AuthFrame } from "@/components/auth-frame";
import { LoadingState } from "@/components/states";
import { Button, DefinitionList, FormError, IconTile, Notice } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import type { ApiError, QuarantineLink, QuarantineLinkResult } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useAction } from "@/lib/hooks";
import { QUARANTINE_STATUS_LABEL, tokenFromSearch } from "@/lib/mail-ops";

/**
 * Where the review links in the daily held-mail summary lead. No sign-in:
 * the signed link is the permission, and it names one message and one
 * recipient. Opening the page changes nothing; only the buttons do.
 */
export default function HeldReviewPage() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [info, setInfo] = useState<QuarantineLink | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<QuarantineLinkResult | null>(null);
  const release = useAction((value: string) => api.quarantine.linkRelease(value));
  const remove = useAction((value: string) => api.quarantine.linkDelete(value));

  useEffect(() => {
    const found = tokenFromSearch(window.location.search);
    let live = true;
    // Read in a callback so the first render matches the server's (which has no address bar).
    const lookup = found ? api.quarantine.link(found) : Promise.resolve(null);
    lookup.then(
      (value) => {
        if (!live) return;
        setToken(found);
        setInfo(value);
      },
      (caught: unknown) => {
        if (!live) return;
        setToken(found);
        setLoadError(toApiError(caught));
      },
    );
    return () => {
      live = false;
    };
  }, []);

  const act = async (action: "release" | "delete") => {
    if (!token) return;
    const result = action === "release" ? await release.run(token) : await remove.run(token);
    if (result.ok) setDone(result.value);
  };

  let body: React.ReactNode;
  if (token === undefined || (token && !info && !loadError)) {
    body = <LoadingState label="Opening the message" compact />;
  } else if (!token || (loadError && (loadError.isNotFound || loadError.code === "link_invalid"))) {
    body = (
      <Notice tone="warn" icon={CircleAlert} title="This link is not valid or has expired">
        Review links work until the held message is deleted. Ask your mail administrator if you still need the message.
      </Notice>
    );
  } else if (loadError) {
    body = (
      <Notice tone="danger" icon={CircleAlert} title="The message could not be opened">
        {loadError.message}
      </Notice>
    );
  } else if (info) {
    const status = done?.status ?? info.status;
    body = (
      <div className="flex flex-col gap-5">
        <DefinitionList
          items={[
            { term: "Subject", value: <span className="break-words">{info.subject || "(no subject)"}</span> },
            { term: "From", value: <span className="break-all">{info.sender || "an empty sender"}</span> },
            { term: "For", value: <span className="break-all">{info.recipient}</span> },
            { term: "Held", value: formatDateTime(info.receivedAt) },
            ...(status === "held" && info.expiresAt ? [{ term: "Deleted automatically", value: formatDateTime(info.expiresAt) }] : []),
          ]}
        />
        {done ? (
          <Notice tone={done.ok ? "pass" : "warn"} icon={done.ok ? CircleCheck : CircleAlert} title={done.message} />
        ) : status !== "held" ? (
          <Notice tone="neutral" icon={CircleAlert} title={`This message is no longer held (${QUARANTINE_STATUS_LABEL[status].toLowerCase()}).`} />
        ) : info.canRelease ? (
          <>
            <p className="prose-body text-sm text-muted">
              The spam filter thought this message was spam. Only deliver it if you know the sender and expected it. Never open attachments
              or links in a message you are unsure about.
            </p>
            <FormError error={release.error ?? remove.error} />
            <div className="flex flex-wrap gap-2">
              <Button icon={Inbox} busy={release.busy} disabled={remove.busy} onClick={() => void act("release")}>
                Deliver to my inbox
              </Button>
              <Button variant="danger-outline" icon={Trash2} busy={remove.busy} disabled={release.busy} onClick={() => void act("delete")}>
                Delete
              </Button>
            </div>
          </>
        ) : (
          <Notice tone="neutral" icon={CircleAlert} title="Ask your mail administrator to deliver it">
            Releasing held mail yourself is not switched on for your address.
          </Notice>
        )}
      </div>
    );
  }

  return (
    <AuthFrame title="Held message">
      <AuthCard>
        <div className="mb-5 flex items-center gap-3">
          <IconTile icon={ShieldAlert} tone="pink" />
          <h1 className="heading text-lg">A message held for you</h1>
        </div>
        {body}
      </AuthCard>
    </AuthFrame>
  );
}
