"use client";

import { useState } from "react";
import useSWR from "swr";
import { fetcher, type ApiError } from "@/lib/client/api";
import type { EncryptionStatus } from "@/lib/shared/encryption";
import { Modal } from "../ui";
import { RecoveryKeyPanel } from "./recovery-key";
import { UnlockPanel } from "./unlock";

export const ENCRYPTION_KEY = "/mailapi/encryption";

/**
 * Right after signing in: shows a new recovery key until the person
 * confirms they saved it, or asks for the recovery key when an
 * administrator's password reset locked the encrypted mail. "Later" hides it
 * for this page; it comes back on the next visit until it is done.
 */
export function EncryptionGate({ address }: { address: string }) {
  const { data, mutate } = useSWR<EncryptionStatus, ApiError>(ENCRYPTION_KEY, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const [later, setLater] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);

  const recoveryKey = newKey ?? data?.recoveryKey ?? null;
  if (!data || later) return null;

  if (recoveryKey) {
    return (
      <Modal open onClose={() => setLater(true)} title="Save your recovery key">
        <RecoveryKeyPanel
          address={address}
          recoveryKey={recoveryKey}
          onLater={() => setLater(true)}
          onConfirmed={(status) => {
            setNewKey(null);
            void mutate({ ...status, recoveryKey: undefined }, { revalidate: false });
          }}
        />
      </Modal>
    );
  }

  if (data.locked) {
    return (
      <Modal open onClose={() => setLater(true)} title="Unlock your encrypted mail">
        <UnlockPanel
          onLater={() => setLater(true)}
          onUnlocked={(status) => {
            void mutate(status, { revalidate: false });
            // Messages that failed to open while locked can be opened now.
            window.location.reload();
          }}
          onNewRecoveryKey={(key) => setNewKey(key)}
        />
      </Modal>
    );
  }
  return null;
}
