"use client";

import { ConfirmDialog } from "@/components/dialog";
import { ErrorState, LoadingState } from "@/components/states";
import { useToast } from "@/components/toast";
import { Card, CardHeader, Switch } from "@/components/ui";
import { api } from "@/lib/api";
import { useQuery } from "@/lib/hooks";
import { useState } from "react";

/** The organisation's "Require app passwords for mail apps" switch. */
export function OrganizationAppPasswordSetting({ organizationId, organizationName }: { organizationId: string; organizationName?: string }) {
  const toast = useToast();
  const setting = useQuery(`org-identity:${organizationId}`, () => api.organizationIdentity.get(organizationId));
  const [confirming, setConfirming] = useState<boolean | null>(null);

  const apply = async (requireAppPasswords: boolean) => {
    await api.organizationIdentity.update(organizationId, { requireAppPasswords });
    toast(
      requireAppPasswords
        ? "Mail apps now need app passwords. Mailbox passwords still work in webmail."
        : "Mail apps can sign in with the mailbox password again.",
    );
    setting.reload();
  };

  return (
    <Card>
      <CardHeader
        title="Mail app sign-in"
        description={
          organizationName
            ? `How mail apps on phones and computers sign in to mailboxes in ${organizationName}.`
            : "How mail apps on phones and computers sign in to this organisation's mailboxes."
        }
      />
      <div className="p-5">
        {setting.error ? (
          <ErrorState error={setting.error} onRetry={setting.reload} compact />
        ) : setting.loading || !setting.data ? (
          <LoadingState compact />
        ) : (
          <Switch
            label="Require app passwords for mail apps"
            description="When on, the mailbox password only works in webmail. Mail apps must use an app password, which each person makes in webmail under Settings and can revoke on its own. A stolen mailbox password then cannot be used in a mail app."
            checked={setting.data.requireAppPasswords}
            busy={setting.refreshing}
            onChange={(value) => setConfirming(value)}
          />
        )}
      </div>
      <ConfirmDialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        title={confirming ? "Require app passwords?" : "Allow mailbox passwords in mail apps?"}
        confirmLabel={confirming ? "Require app passwords" : "Allow mailbox passwords"}
        danger={false}
        onConfirm={async () => {
          if (confirming === null) return;
          await apply(confirming);
        }}
      >
        {confirming ? (
          <>
            Mail apps that sign in with a mailbox password will stop working until they are given an app password. Tell the people
            affected before you turn this on. Webmail keeps working with the mailbox password.
          </>
        ) : (
          <>Mail apps will be able to sign in with the mailbox password again. App passwords that already exist keep working.</>
        )}
      </ConfirmDialog>
    </Card>
  );
}
