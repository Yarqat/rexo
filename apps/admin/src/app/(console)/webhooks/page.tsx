"use client";

import Link from "next/link";
import { CircleAlert, Plus, Webhook as WebhookIcon } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { Dialog } from "@/components/dialog";
import { EventTypePicker, SecretOnce, WebhookStatus } from "@/components/identity/webhook-parts";
import { useScope } from "@/components/shell";
import { DeniedState, EmptyState } from "@/components/states";
import { ListCard, type Column } from "@/components/table";
import { Button, Card, FormError, Notice, PageHeader, SelectField, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { CreatedWebhook, Webhook } from "@/lib/api/types";
import { relativeTime } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { checkWebhookUrl, describeEventTypes } from "@/lib/identity";
import { can, isOwner } from "@/lib/permissions";
import { collect } from "@/lib/validate";

const WHOLE_SERVER = "server";

type Field = "organizationId" | "url" | "description" | "eventTypes";

function CreateWebhook({ onCreated, onClose }: { onCreated: () => void; onClose: () => void }) {
  const me = useMe();
  const owner = isOwner(me.roles);
  const { organizations, organizationId } = useScope();
  const [org, setOrg] = useState(organizationId || (owner ? WHOLE_SERVER : organizations[0]?.id ?? ""));
  const [url, setUrl] = useState("");
  const [description, setDescription] = useState("");
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [created, setCreated] = useState<CreatedWebhook | null>(null);
  const create = useAction(api.webhooks.create);

  const options = [
    ...(owner ? [{ value: WHOLE_SERVER, label: "Whole server (every organisation)" }] : []),
    ...organizations.map((o) => ({ value: o.id, label: o.name })),
  ];

  const submit = async () => {
    const checked = collect<Field>({
      organizationId: org ? null : "Choose which organisation's events to send.",
      url: checkWebhookUrl(url),
      description: description.trim().length > 200 ? "Use 200 characters or fewer." : null,
      eventTypes: eventTypes.length > 0 ? null : "Choose at least one event.",
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await create.run({
      organizationId: org === WHOLE_SERVER ? null : org,
      url: url.trim(),
      description: description.trim() || undefined,
      eventTypes,
    });
    if (result.ok) {
      setCreated(result.value);
      onCreated();
    }
  };

  if (created) {
    return (
      <div className="flex flex-col gap-5">
        <SecretOnce secret={created.secret} />
        <div className="flex flex-wrap gap-2">
          <Button onClick={onClose}>I have copied it</Button>
        </div>
      </div>
    );
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <SelectField
        label="Events from"
        value={org}
        onChange={setOrg}
        options={options}
        placeholder="Choose an organisation"
        error={errors.organizationId ?? create.error?.fields.organizationId}
      />
      <TextField
        label="Address"
        type="url"
        value={url}
        onChange={setUrl}
        placeholder="https://example.org/hooks/rexo"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.url ?? create.error?.fields.url}
        hint="Must start with https://. Addresses inside private networks are refused, so the server cannot be used to reach them."
      />
      <TextField
        label="Description"
        value={description}
        onChange={setDescription}
        optional
        maxLength={200}
        autoComplete="off"
        placeholder="Order system"
        error={errors.description ?? create.error?.fields.description}
      />
      <EventTypePicker value={eventTypes} onChange={setEventTypes} error={errors.eventTypes ?? create.error?.fields.eventTypes} />
      <FormError error={create.error} known={["organizationId", "url", "description", "eventTypes"]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={create.busy}>
          Create webhook
        </Button>
        <Button variant="ghost" onClick={onClose} disabled={create.busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export default function WebhooksPage() {
  const me = useMe();
  const { organizationId, orgName } = useScope();
  const allowed = can(me.roles, "webhooks");
  const controls = useListControls();
  const [creating, setCreating] = useState(false);

  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    organizationId: organizationId || undefined,
  };
  const list = useQuery(allowed ? `webhooks:${JSON.stringify(params)}` : null, () => api.webhooks.list(params));
  const turnedOff = (list.data?.items ?? []).filter((hook) => !hook.enabled && hook.disabledReason);

  const header = (
    <PageHeader
      icon={WebhookIcon}
      tone="sky"
      title="Webhooks"
      description="Tell another program straight away when something happens here, such as a new mailbox or a verified domain. Rexo sends a signed web request to each address you add, and tries again if it fails."
      actions={
        allowed ? (
          <Button icon={Plus} onClick={() => setCreating(true)}>
            New webhook
          </Button>
        ) : undefined
      }
    />
  );

  if (!allowed) {
    return (
      <>
        {header}
        <Card>
          <DeniedState what="Webhooks are managed by the server owner and organisation administrators." />
        </Card>
      </>
    );
  }

  const columns: Column<Webhook>[] = [
    {
      id: "url",
      header: "Address",
      cell: (hook) => (
        <Link href={`/webhooks/${hook.id}`} className="block min-w-0 hover:underline">
          <p className="max-w-[60vw] truncate font-semibold sm:max-w-md">{hook.description || hook.url}</p>
          {hook.description ? <p className="max-w-[60vw] truncate font-mono text-xs text-muted sm:max-w-md">{hook.url}</p> : null}
          <p className="mt-0.5 text-[0.8125rem] text-muted md:hidden">{describeEventTypes(hook.eventTypes)}</p>
        </Link>
      ),
    },
    {
      id: "scope",
      header: "Events from",
      hideBelow: "lg",
      cell: (hook) => <span className="text-muted">{hook.organizationId ? (orgName(hook.organizationId) ?? "An organisation") : "Whole server"}</span>,
    },
    { id: "events", header: "Events", hideBelow: "md", cell: (hook) => <span className="text-muted">{describeEventTypes(hook.eventTypes)}</span> },
    { id: "status", header: "Status", cell: (hook) => <WebhookStatus webhook={hook} /> },
    {
      id: "updated",
      header: "Changed",
      hideBelow: "sm",
      cell: (hook) => <span className="whitespace-nowrap text-muted">{relativeTime(hook.updatedAt)}</span>,
    },
  ];

  return (
    <>
      {header}
      {turnedOff.length > 0 ? (
        <Notice tone="danger" icon={CircleAlert} title="Rexo turned off a webhook that kept failing" className="mb-5">
          <ul className="list-disc pl-4">
            {turnedOff.map((hook) => (
              <li key={hook.id}>
                <Link href={`/webhooks/${hook.id}`} className="font-semibold underline">
                  {hook.description || hook.url}
                </Link>
                : {hook.disabledReason}
              </li>
            ))}
          </ul>
          <p className="mt-1">Fix the receiving program, then turn the webhook back on. Events that failed can be sent again.</p>
        </Notice>
      ) : null}
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(hook) => hook.id}
        caption="Webhooks"
        searchLabel="Search webhooks"
        empty={
          <EmptyState
            icon={WebhookIcon}
            tone="sky"
            title="No webhooks yet"
            action={
              <Button icon={Plus} onClick={() => setCreating(true)}>
                New webhook
              </Button>
            }
          >
            Add one when another program, such as a billing or order system, should hear about changes on this server.
          </EmptyState>
        }
      />
      <Dialog open={creating} onClose={() => setCreating(false)} title="New webhook" size="lg">
        {creating ? <CreateWebhook onCreated={() => list.reload()} onClose={() => setCreating(false)} /> : null}
      </Dialog>
    </>
  );
}
