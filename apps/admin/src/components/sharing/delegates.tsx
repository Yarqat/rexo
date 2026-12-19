"use client";

import { Trash2, UserPlus } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Delegate, Mailbox, Rights } from "@/lib/api/types";
import { useAction, useQuery } from "@/lib/hooks";
import { hasAnyRight, NO_RIGHTS } from "@/lib/sharing";
import { checkEmail, collect } from "@/lib/validate";
import { ConfirmDialog } from "../dialog";
import { LoadingState } from "../states";
import { useToast } from "../toast";
import { Button, FormError, IconButton, InfoTip, TextField } from "../ui";
import { RightsEditor } from "./rights";

/** A personal mailbox can only be delegated reading and sending on behalf. */
const DELEGATE_RIGHTS = ["read", "sendOnBehalf"] as const;

function toRights(delegate: Pick<Delegate, "read" | "sendOnBehalf">): Rights {
  return { ...NO_RIGHTS, read: delegate.read, sendOnBehalf: delegate.sendOnBehalf };
}

function DelegateRow({ mailbox, delegate, onChanged, onRemove }: { mailbox: Mailbox; delegate: Delegate; onChanged: () => void; onRemove: (d: Delegate) => void }) {
  const toast = useToast();
  const update = useAction(api.delegates.update);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{delegate.address}</p>
          {delegate.displayName ? <p className="truncate text-[0.8125rem] text-muted">{delegate.displayName}</p> : null}
        </div>
        <IconButton icon={Trash2} tone="danger" label={`Remove ${delegate.address}`} onClick={() => onRemove(delegate)} />
      </div>
      <RightsEditor
        compact
        only={[...DELEGATE_RIGHTS]}
        value={toRights(delegate)}
        disabled={update.busy}
        legend={`What ${delegate.address} may do`}
        onChange={async (rights) => {
          if (!hasAnyRight(rights)) {
            setProblem("At least one right has to stay on. To take away all access, remove this person.");
            return;
          }
          setProblem(null);
          const result = await update.run(mailbox.id, delegate.mailboxId, { read: rights.read, sendOnBehalf: rights.sendOnBehalf });
          if (result.ok) {
            toast(`Access for ${delegate.address} was changed.`);
            onChanged();
          }
        }}
      />
      {problem ? <p className="text-sm text-danger">{problem}</p> : null}
      <FormError error={update.error} />
    </li>
  );
}

/**
 * Who else may open this mailbox or send on its behalf, for example an
 * assistant. Shown inside the mailbox's management window.
 */
export function DelegatesPanel({ mailbox }: { mailbox: Mailbox }) {
  const toast = useToast();
  const list = useQuery(`delegates:${mailbox.id}`, () => api.delegates.list(mailbox.id));
  const [address, setAddress] = useState("");
  const [rights, setRights] = useState<Rights>({ ...NO_RIGHTS, read: true });
  const [errors, setErrors] = useState<Partial<Record<"address" | "rights", string>>>({});
  const [removing, setRemoving] = useState<Delegate | null>(null);
  const add = useAction(api.delegates.add);
  const domain = mailbox.address.slice(mailbox.address.indexOf("@") + 1);

  const submit = async () => {
    const checked = collect({
      address: checkEmail(address, "the address of their mailbox"),
      rights: hasAnyRight(rights) ? null : "Choose at least one thing they may do.",
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await add.run(mailbox.id, { address: address.trim().toLowerCase(), read: rights.read, sendOnBehalf: rights.sendOnBehalf });
    if (result.ok) {
      toast(`${result.value.address} was given access to ${mailbox.address}.`);
      setAddress("");
      list.reload();
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="prose-body text-sm text-muted">
        Let someone in this organisation, such as an assistant, read this mailbox or send for it.{" "}
        <InfoTip label="More about delegates">
          They sign in with their own password. The mailbox&apos;s owner can also change this in webmail settings.
        </InfoTip>
      </p>
      {list.error ? (
        <FormError error={list.error} />
      ) : !list.data ? (
        <LoadingState label="Loading delegates" compact />
      ) : list.data.items.length === 0 ? (
        <p className="text-sm text-muted">Nobody else has access to this mailbox.</p>
      ) : (
        <ul className="divide-y divide-line" aria-label="Delegates">
          {list.data.items.map((delegate) => (
            <DelegateRow key={delegate.mailboxId} mailbox={mailbox} delegate={delegate} onChanged={list.reload} onRemove={setRemoving} />
          ))}
        </ul>
      )}
      <form
        noValidate
        className="flex flex-col gap-4 rounded-xl border border-line p-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Give access to"
            value={address}
            onChange={setAddress}
            placeholder={`assistant@${domain}`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            error={errors.address ?? add.error?.fields.address}
          />
          <RightsEditor
            value={rights}
            onChange={setRights}
            only={[...DELEGATE_RIGHTS]}
            labels={{ read: "Open it, read messages, mark and flag them.", sendOnBehalf: "Send from this address, with their own name as the sender." }}
          />
        </div>
        {errors.rights ? <p className="text-sm text-danger">{errors.rights}</p> : null}
        <FormError error={add.error} known={["address"]} />
        <div>
          <Button type="submit" variant="outline" icon={UserPlus} busy={add.busy}>
            Give access
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Remove this person's access?"
        confirmLabel="Remove access"
        onConfirm={async () => {
          if (!removing) return;
          await api.delegates.remove(mailbox.id, removing.mailboxId);
          toast(`${removing.address} no longer has access to ${mailbox.address}.`);
          list.reload();
        }}
      >
        <strong>{removing?.address}</strong> will no longer be able to open <strong>{mailbox.address}</strong> or send on its behalf.
      </ConfirmDialog>
    </div>
  );
}
