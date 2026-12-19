"use client";

import { Lock, LockOpen } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog } from "@/components/dialog";
import { ErrorState, LoadingState } from "@/components/states";
import { useToast } from "@/components/toast";
import { Badge, Card, CardHeader, Switch } from "@/components/ui";
import { api } from "@/lib/api";
import type { MailboxEncryption } from "@/lib/api/types";
import { encryptionPill, organizationCountsLine } from "@/lib/encryption";
import { useQuery } from "@/lib/hooks";

/** The pill shown in the mailbox list and in the Manage dialog. */
export function EncryptionBadge({ encryption }: { encryption: MailboxEncryption }) {
  const pill = encryptionPill(encryption);
  return (
    <span title={pill.hint}>
      <Badge tone={pill.tone} icon={encryption.state === "on" ? Lock : LockOpen}>
        {pill.label}
      </Badge>
      <span className="sr-only">. {pill.hint}</span>
    </span>
  );
}

/** Organisation settings: "Encrypted storage", off by default. */
export function OrganizationEncryptionSetting({ organizationId, organizationName }: { organizationId: string; organizationName: string }) {
  const toast = useToast();
  const setting = useQuery(`org-encryption:${organizationId}`, () => api.organizationEncryption.get(organizationId));
  const [confirming, setConfirming] = useState<boolean | null>(null);

  const apply = async (encryptedStorage: boolean) => {
    await api.organizationEncryption.update(organizationId, { encryptedStorage });
    toast(
      encryptedStorage
        ? "Encrypted storage is on. Each mailbox is encrypted from its owner's next sign-in."
        : "Encrypted storage is off for new mail. Mail already encrypted stays encrypted.",
    );
    setting.reload();
  };

  return (
    <Card>
      <CardHeader
        title="Encrypted storage"
        description={`Store the mail of ${organizationName} encrypted with each person's own key, so the files on this server cannot be read without their password.`}
      />
      <div className="flex flex-col gap-4 p-5">
        {setting.error ? (
          <ErrorState error={setting.error} onRetry={setting.reload} compact />
        ) : setting.loading || !setting.data ? (
          <LoadingState compact />
        ) : (
          <>
            <Switch
              label="Encrypt stored mail"
              description="Off by default. When on, each mailbox gets its own keys at the person's next webmail sign-in, and new mail is stored encrypted from then on."
              checked={setting.data.encryptedStorage}
              busy={setting.refreshing}
              onChange={(value) => setConfirming(value)}
            />
            {setting.data.encryptedStorage || setting.data.counts.on + setting.data.counts.locked > 0 ? (
              <p className="nums text-sm text-muted">{organizationCountsLine(setting.data)}</p>
            ) : null}
            <div className="grid gap-4 border-t border-line pt-4 text-sm sm:grid-cols-2">
              <div>
                <h3 className="font-semibold">What it protects</h3>
                <ul className="prose-body mt-1.5 list-disc space-y-1 pl-5 text-muted">
                  <li>Stolen disks, copied backups and old servers: the stored mail cannot be read.</li>
                  <li>Administrators of this server: they cannot read stored mail by opening the files.</li>
                </ul>
              </div>
              <div>
                <h3 className="font-semibold">What it does not protect</h3>
                <ul className="prose-body mt-1.5 list-disc space-y-1 pl-5 text-muted">
                  <li>Mail in transit: it arrives readable from other servers. This is not end-to-end encryption.</li>
                  <li>Someone who controls the running server, who could see mail as it arrives or is read.</li>
                  <li>A password reset by an administrator: the mail stays locked unless the person has their recovery key.</li>
                  <li>Mail stored before it was turned on, until the person encrypts it from webmail settings.</li>
                </ul>
              </div>
            </div>
            <p className="prose-body text-xs text-muted">
              Encrypted mailboxes cannot be delegated, can only read shared mailboxes, cannot receive mail moved in from other servers or
              imported from a backup, and list mail more slowly. Each person is shown a recovery key once, when their keys are made.
            </p>
          </>
        )}
      </div>
      <ConfirmDialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        title={confirming ? "Turn on encrypted storage?" : "Turn off encrypted storage?"}
        confirmLabel={confirming ? "Turn on" : "Turn off"}
        danger={false}
        onConfirm={async () => {
          if (confirming === null) return;
          await apply(confirming);
        }}
      >
        {confirming ? (
          <>
            Each person&apos;s keys are made at their next sign-in to webmail, where they are shown a recovery key to save. From then on, an
            administrator&apos;s password reset leaves their encrypted mail unreadable unless they have that recovery key. Delegation stops
            for their mailbox.
          </>
        ) : (
          <>
            New mail will be stored unencrypted again. Mail already encrypted stays encrypted, and each person can still read it with their
            password. Nothing is decrypted on the server.
          </>
        )}
      </ConfirmDialog>
    </Card>
  );
}
