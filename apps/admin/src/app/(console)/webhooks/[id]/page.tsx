"use client";

import { useParams, useRouter } from "next/navigation";
import { KeyRound, Pause, Play, RotateCw, Send, Trash2, Webhook as WebhookIcon } from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, Dialog } from "@/components/dialog";
import { DeliveryStatusBadge, EventTypePicker, SecretOnce, WebhookStatus } from "@/components/identity/webhook-parts";
import { useScope } from "@/components/shell";
import { DetailView, EmptyState, ErrorState, SkeletonRows } from "@/components/states";
import { DataTable, FilterSelect, Pagination, type Column } from "@/components/table";
import { useToast } from "@/components/toast";
import { Button, Card, CardHeader, DefinitionList, FormError, Notice, PageHeader, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { Webhook, WebhookDelivery, WebhookDeliveryStatus, WebhookTestResult } from "@/lib/api/types";
import { formatDateTime, relativeTime } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { checkWebhookUrl, describeDelivery } from "@/lib/identity";
import { collect } from "@/lib/validate";

type Field = "url" | "description" | "eventTypes";

function EditForm({ webhook, onSaved }: { webhook: Webhook; onSaved: () => void }) {
  const toast = useToast();
  const [url, setUrl] = useState(webhook.url);
  const [description, setDescription] = useState(webhook.description);
  const [eventTypes, setEventTypes] = useState<string[]>(webhook.eventTypes);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const save = useAction(api.webhooks.update);

  const submit = async () => {
    const checked = collect<Field>({
      url: checkWebhookUrl(url),
      description: description.trim().length > 200 ? "Use 200 characters or fewer." : null,
      eventTypes: eventTypes.length > 0 ? null : "Choose at least one event.",
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await save.run(webhook.id, { url: url.trim(), description: description.trim(), eventTypes });
    if (result.ok) {
      toast("Webhook saved.");
      onSaved();
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-5 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField
        label="Address"
        type="url"
        value={url}
        onChange={setUrl}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.url ?? save.error?.fields.url}
      />
      <TextField
        label="Description"
        value={description}
        onChange={setDescription}
        optional
        maxLength={200}
        autoComplete="off"
        error={errors.description ?? save.error?.fields.description}
      />
      <EventTypePicker value={eventTypes} onChange={setEventTypes} error={errors.eventTypes ?? save.error?.fields.eventTypes} />
      <FormError error={save.error} known={["url", "description", "eventTypes"]} />
      <div>
        <Button type="submit" variant="outline" busy={save.busy}>
          Save changes
        </Button>
      </div>
    </form>
  );
}

const STATUS_FILTER = [
  { value: "", label: "Every delivery" },
  { value: "pending", label: "Waiting" },
  { value: "failed", label: "Failed" },
  { value: "delivered", label: "Delivered" },
];

function Deliveries({ webhook }: { webhook: Webhook }) {
  const toast = useToast();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [resending, setResending] = useState<string | null>(null);
  const [resendError, setResendError] = useState<string | null>(null);
  const params = { page, pageSize: 25, status: (status || undefined) as WebhookDeliveryStatus | undefined };
  const list = useQuery(`webhook-deliveries:${webhook.id}:${JSON.stringify(params)}`, () => api.webhooks.deliveries(webhook.id, params));

  const resend = async (delivery: WebhookDelivery) => {
    setResending(delivery.id);
    setResendError(null);
    try {
      await api.webhooks.resend(webhook.id, delivery.id);
      toast(`The ${delivery.eventType} event will be sent again shortly.`);
      list.reload();
    } catch (caught) {
      setResendError(caught instanceof Error ? caught.message : "It could not be queued again.");
    } finally {
      setResending(null);
    }
  };

  const columns: Column<WebhookDelivery>[] = [
    {
      id: "event",
      header: "Event",
      cell: (delivery) => (
        <div className="min-w-0">
          <p className="break-all font-mono text-[0.8125rem]">{delivery.eventType}</p>
          <p className="text-[0.8125rem] text-muted">{formatDateTime(delivery.createdAt)}</p>
          <p className="mt-0.5 text-[0.8125rem] text-muted md:hidden">{describeDelivery(delivery)}</p>
        </div>
      ),
    },
    { id: "status", header: "Status", cell: (delivery) => <DeliveryStatusBadge status={delivery.status} /> },
    {
      id: "detail",
      header: "Last attempt",
      hideBelow: "md",
      cell: (delivery) => (
        <div className="min-w-0 text-[0.8125rem] text-muted">
          <p className="max-w-xs break-words">{describeDelivery(delivery)}</p>
          {delivery.status === "pending" && delivery.nextAttemptAt ? <p>Next try {relativeTime(delivery.nextAttemptAt)}</p> : null}
          {delivery.deliveredAt ? <p>Delivered {relativeTime(delivery.deliveredAt)}</p> : null}
        </div>
      ),
    },
    {
      id: "actions",
      header: "Send again",
      align: "right",
      cell: (delivery) =>
        delivery.status === "pending" ? null : (
          <Button
            variant="outline"
            size="sm"
            icon={RotateCw}
            busy={resending === delivery.id}
            disabled={!webhook.enabled || (resending !== null && resending !== delivery.id)}
            onClick={() => void resend(delivery)}
            aria-label={`Send the ${delivery.eventType} event again`}
          >
            <span className="max-sm:sr-only">Resend</span>
          </Button>
        ),
    },
  ];

  let body: React.ReactNode;
  if (list.error) body = <ErrorState error={list.error} onRetry={list.reload} />;
  else if (list.loading || !list.data) body = <SkeletonRows />;
  else if (list.data.items.length === 0) {
    body = status ? (
      <p className="px-5 py-10 text-center text-sm text-muted">No deliveries with this status.</p>
    ) : (
      <EmptyState icon={Send} tone="sky" title="Nothing sent yet" compact>
        Deliveries appear here as soon as one of the chosen events happens. Use “Send a test” to try the address now.
      </EmptyState>
    );
  } else {
    body = (
      <>
        <DataTable columns={columns} rows={list.data.items} rowKey={(d) => d.id} caption="Deliveries" dim={list.refreshing} />
        <Pagination page={page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} disabled={list.refreshing} />
      </>
    );
  }

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Recent deliveries"
        description="Every attempt to send an event to this address, newest first."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <FilterSelect
              label="Show deliveries"
              value={status}
              onChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
              options={STATUS_FILTER}
            />
            <Button variant="ghost" size="sm" icon={RotateCw} onClick={list.reload} busy={list.refreshing}>
              Refresh
            </Button>
          </div>
        }
      />
      {resendError ? (
        <div className="px-5 pb-3">
          <Notice tone="danger">{resendError}</Notice>
        </div>
      ) : null}
      {!webhook.enabled ? (
        <div className="px-5 pb-3">
          <Notice tone="neutral">Turn the webhook on to send failed events again.</Notice>
        </div>
      ) : null}
      <div className="border-t border-line">{body}</div>
    </Card>
  );
}

function WebhookDetail({ webhook, reload }: { webhook: Webhook; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { orgName } = useScope();
  const [confirm, setConfirm] = useState<"delete" | "rotate" | "disable" | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<WebhookTestResult | null>(null);
  const enable = useAction(api.webhooks.update);
  const test = useAction(api.webhooks.test);

  // The page shows what the API last answered; every change loads it again.
  const changed = () => reload();

  const turnOn = async () => {
    const result = await enable.run(webhook.id, { enabled: true });
    if (result.ok) {
      toast("Webhook is on again.");
      changed();
    }
  };

  const sendTest = async () => {
    setTestResult(null);
    const result = await test.run(webhook.id);
    if (result.ok) setTestResult(result.value);
  };

  return (
    <>
      <PageHeader
        icon={WebhookIcon}
        tone="sky"
        title={webhook.description || "Webhook"}
        badge={<WebhookStatus webhook={webhook} />}
        back={{ href: "/webhooks", label: "Webhooks" }}
        actions={
          <>
            <Button variant="outline" icon={Send} busy={test.busy} onClick={() => void sendTest()}>
              Send a test
            </Button>
            {webhook.enabled ? (
              <Button variant="outline" icon={Pause} onClick={() => setConfirm("disable")}>
                Turn off
              </Button>
            ) : (
              <Button icon={Play} busy={enable.busy} onClick={() => void turnOn()}>
                Turn on
              </Button>
            )}
          </>
        }
      />
      <div className="flex flex-col gap-6">
        {!webhook.enabled && webhook.disabledReason ? (
          <Notice tone="danger" title="Rexo turned this webhook off">
            {webhook.disabledReason}
            {webhook.disabledAt ? ` (${formatDateTime(webhook.disabledAt)})` : ""}. Fix the receiving program, then turn it back on and
            send the failed events again.
          </Notice>
        ) : null}
        {testResult ? (
          <Notice tone={testResult.ok ? "pass" : "danger"} title={testResult.ok ? "The test was delivered" : "The test was not delivered"}>
            {testResult.ok
              ? `The address answered${testResult.statusCode ? ` with status ${testResult.statusCode}` : ""}.`
              : (testResult.error ?? (testResult.statusCode ? `The address answered with status ${testResult.statusCode}.` : "No answer."))}
          </Notice>
        ) : null}
        <FormError error={test.error ?? enable.error} />

        <Card className="p-5">
          <DefinitionList
            items={[
              { term: "Address", value: <span className="break-all font-mono text-sm">{webhook.url}</span> },
              { term: "Events from", value: webhook.organizationId ? (orgName(webhook.organizationId) ?? "An organisation") : "Whole server" },
              { term: "Signing secret", value: <span className="font-mono text-sm">••••{webhook.secretLast4}</span> },
              { term: "Failures in a row", value: <span className="nums">{webhook.consecutiveFailures}</span> },
            ]}
          />
        </Card>

        <Deliveries webhook={webhook} />

        <Card>
          <CardHeader title="Settings" description="Where events go and which ones." />
          <EditForm key={webhook.updatedAt} webhook={webhook} onSaved={changed} />
        </Card>

        <Card>
          <CardHeader title="Signing secret and deletion" />
          <div className="flex flex-col divide-y divide-line">
            <div className="flex flex-wrap items-center justify-between gap-4 p-5">
              <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
                Make a new signing secret if the old one may have been seen by someone else. The old one stops working at once, so update
                the receiving program straight after.
              </p>
              <Button variant="outline" icon={KeyRound} onClick={() => setConfirm("rotate")}>
                New signing secret
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-4 p-5">
              <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
                Deleting stops all sending to this address and removes its delivery history.
              </p>
              <Button variant="danger-outline" icon={Trash2} onClick={() => setConfirm("delete")}>
                Delete webhook
              </Button>
            </div>
          </div>
        </Card>
      </div>

      <ConfirmDialog
        open={confirm === "disable"}
        onClose={() => setConfirm(null)}
        title="Turn off this webhook?"
        confirmLabel="Turn off"
        onConfirm={async () => {
          await api.webhooks.update(webhook.id, { enabled: false });
          toast("Webhook is off.");
          changed();
        }}
      >
        Nothing will be sent to <strong>{webhook.url}</strong> until you turn it back on.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "rotate"}
        onClose={() => setConfirm(null)}
        title="Make a new signing secret?"
        confirmLabel="Make new secret"
        onConfirm={async () => {
          const result = await api.webhooks.rotateSecret(webhook.id);
          setSecret(result.secret);
          reload();
        }}
      >
        The receiving program will refuse every request until it is given the new secret.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "delete"}
        onClose={() => setConfirm(null)}
        title="Delete this webhook?"
        confirmLabel="Delete webhook"
        onConfirm={async () => {
          await api.webhooks.remove(webhook.id);
          toast("Webhook deleted.");
          router.replace("/webhooks");
        }}
      >
        Events will no longer be sent to <strong>{webhook.url}</strong>. This cannot be undone.
      </ConfirmDialog>
      <Dialog open={secret !== null} onClose={() => setSecret(null)} title="New signing secret">
        {secret ? (
          <div className="flex flex-col gap-5">
            <SecretOnce secret={secret} />
            <div>
              <Button onClick={() => setSecret(null)}>I have copied it</Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}

export default function WebhookPage() {
  const { id } = useParams<{ id: string }>();
  const hook = useQuery(`webhook:${id}`, () => api.webhooks.get(id));
  return (
    <DetailView query={hook} title="Webhook" icon={WebhookIcon} back={{ href: "/webhooks", label: "Webhooks" }}>
      {(data) => <WebhookDetail webhook={data} reload={hook.reload} />}
    </DetailView>
  );
}
