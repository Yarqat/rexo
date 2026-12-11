"use client";

import { Globe, KeyRound, Smartphone, Trash2 } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, Dialog } from "@/components/dialog";
import { ErrorState, LoadingState } from "@/components/states";
import { useToast } from "@/components/toast";
import { Badge, Button, IconButton } from "@/components/ui";
import { api } from "@/lib/api";
import type { Mailbox, MailboxAppPassword } from "@/lib/api/types";
import { formatDate } from "@/lib/format";
import { useQuery } from "@/lib/hooks";
import { appPasswordState } from "@/lib/identity";

function AppPasswordList({ mailbox }: { mailbox: Mailbox }) {
  const toast = useToast();
  const list = useQuery(`app-passwords:${mailbox.id}`, () => api.appPasswords.list(mailbox.id));
  const [revoking, setRevoking] = useState<MailboxAppPassword | null>(null);

  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} compact />;
  if (list.loading || !list.data) return <LoadingState label="Loading app passwords" compact />;
  const items = list.data.items;

  return (
    <>
      {items.length === 0 ? (
        <p className="prose-body py-4 text-sm text-muted">
          This mailbox has no app passwords. The person who uses it can make them in webmail, under Settings.
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {items.map((item) => {
            const state = appPasswordState(item);
            const Icon = item.kind === "webmail" ? Globe : Smartphone;
            return (
              <li key={item.id} className="flex items-center gap-3 px-4 py-3">
                <Icon className="size-[18px] shrink-0 text-muted" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{item.kind === "webmail" ? "Webmail sign-in" : item.name}</p>
                  <p className="text-[0.8125rem] text-muted">
                    Made {formatDate(item.createdAt)}
                    {item.expiresAt ? ` · ends ${formatDate(item.expiresAt)}` : ""}
                  </p>
                  {!state.working ? (
                    <Badge tone="warn" className="mt-1">
                      {state.label}
                    </Badge>
                  ) : null}
                </div>
                <IconButton
                  icon={Trash2}
                  tone="danger"
                  label={item.kind === "webmail" ? "Sign out this webmail session" : `Revoke app password ${item.name}`}
                  onClick={() => setRevoking(item)}
                />
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        title={revoking?.kind === "webmail" ? "Sign out this webmail session?" : "Revoke this app password?"}
        confirmLabel={revoking?.kind === "webmail" ? "Sign out" : "Revoke"}
        onConfirm={async () => {
          if (!revoking) return;
          await api.appPasswords.remove(mailbox.id, revoking.id);
          toast(revoking.kind === "webmail" ? "That webmail session was signed out." : `App password “${revoking.name}” was revoked.`);
          list.reload();
        }}
      >
        {revoking?.kind === "webmail" ? (
          <>
            Webmail for <strong>{mailbox.address}</strong> will stop working in the browser that used this sign-in. The person can sign in
            again with their password.
          </>
        ) : (
          <>
            The mail app using <strong>{revoking?.name}</strong> will be refused the next time it checks for mail or sends. This cannot be
            undone; a new app password can be made in webmail.
          </>
        )}
      </ConfirmDialog>
    </>
  );
}

/** A line in the mailbox manager that opens the list of this mailbox's app passwords. */
export function MailboxAppPasswords({ mailbox }: { mailbox: Mailbox }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <p className="prose-body text-sm text-muted">
        Mail apps can sign in with separate app passwords made in webmail. You can see them here and revoke any that should stop working,
        for example from a lost phone.
      </p>
      <div>
        <Button variant="outline" icon={KeyRound} onClick={() => setOpen(true)}>
          View app passwords
        </Button>
      </div>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="App passwords"
        description={<>Mail apps and webmail sign-ins for {mailbox.address}.</>}
      >
        {open ? <AppPasswordList mailbox={mailbox} /> : null}
      </Dialog>
    </>
  );
}

