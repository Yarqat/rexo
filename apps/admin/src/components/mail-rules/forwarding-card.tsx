"use client";

import { Forward } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { ConfirmDialog } from "../dialog";
import { useToast } from "../toast";
import { Card, CardHeader, FormError, Notice, Spinner, Switch } from "../ui";

/**
 * The organisation's "Allow forwarding to other servers" switch. Off by
 * default. When on, aliases may deliver to outside addresses and people's
 * webmail filters may forward mail; the server rewrites the sender of
 * forwarded mail (SRS) so it still passes SPF at the other end.
 */
export function ForwardingCard({ organizationId, organizationName, canEdit }: { organizationId: string; organizationName: string; canEdit: boolean }) {
  const toast = useToast();
  const settings = useQuery(`mail-settings:${organizationId}`, () => api.organizations.mailSettings(organizationId));
  const save = useAction((allow: boolean) => api.organizations.updateMailSettings(organizationId, { allowExternalForwarding: allow }));
  const [confirmOff, setConfirmOff] = useState(false);
  const on = settings.data?.allowExternalForwarding ?? false;

  const change = async (allow: boolean) => {
    const result = await save.run(allow);
    if (result.ok) {
      toast(allow ? `Forwarding to other servers is on for ${organizationName}.` : `Forwarding to other servers is off for ${organizationName}.`);
      settings.reload();
    }
  };

  return (
    <Card>
      <CardHeader
        title="Forwarding"
        description="Whether mail for this organisation may be passed on to addresses on other servers, by aliases or by people's own filters in webmail."
      />
      <div className="flex flex-col gap-4 p-5">
        {settings.loading ? (
          <Spinner />
        ) : settings.error ? (
          <FormError error={settings.error} />
        ) : (
          <>
            <Switch
              label="Allow forwarding to other servers"
              description={
                on
                  ? "Aliases can deliver to outside addresses and people can forward mail with filters. Forwarded mail leaves with a rewritten sender so it is not rejected as forged."
                  : "Aliases can only deliver to mailboxes and aliases in this organisation, and filters cannot forward mail."
              }
              checked={on}
              busy={save.busy}
              disabled={!canEdit}
              onChange={(allow) => (allow ? void change(true) : setConfirmOff(true))}
            />
            {!canEdit ? <p className="text-sm text-muted">Only the server owner or this organisation&apos;s administrators can change this.</p> : null}
            {on ? (
              <Notice tone="sky" icon={Forward}>
                Forwarded spam hurts this server&apos;s reputation: mail the spam filter marks as spam is never forwarded, and a catch-all never
                forwards. Make sure the server&apos;s own name has an SPF record (see the documentation on forwarding).
              </Notice>
            ) : null}
            {settings.data?.updatedAt ? <p className="text-xs text-muted">Last changed {formatDate(settings.data.updatedAt)}.</p> : null}
            <FormError error={save.error} />
          </>
        )}
      </div>
      <ConfirmDialog
        open={confirmOff}
        onClose={() => setConfirmOff(false)}
        title="Turn off forwarding to other servers?"
        confirmLabel="Turn off forwarding"
        onConfirm={async () => {
          await api.organizations.updateMailSettings(organizationId, { allowExternalForwarding: false });
          toast(`Forwarding to other servers is off for ${organizationName}.`);
          settings.reload();
        }}
      >
        Aliases in <strong>{organizationName}</strong> stop delivering to outside addresses straight away; they stay saved and work again if you
        turn forwarding back on. Filters that forward mail stop forwarding too: those messages stay in the person&apos;s inbox, and webmail
        pauses such filters the next time the person saves their filters.
      </ConfirmDialog>
    </Card>
  );
}
