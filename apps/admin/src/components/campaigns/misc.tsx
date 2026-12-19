"use client";

import { Ban, BadgeCheck, FileText, Info, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { AddressCheck, Suppression, SuppressionReason, Template, VerificationCredits } from "@/lib/api/campaigns-types";
import { formatCount, formatDate, formatDateTime } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";
import { checkEmail } from "@/lib/validate";
import { useMe } from "../auth";
import { ConfirmDialog, FormDialog } from "../dialog";
import { useScope } from "../shell";
import { EmptyState, QueryView } from "../states";
import { FilterSelect, ListCard, type Column } from "../table";
import { useToast } from "../toast";
import { Badge, Button, Card, CardHeader, FormError, IconButton, Notice, PageHeader, PasswordField, SelectField, TextAreaField, TextField } from "../ui";
import { VerdictBadge, useOrgChoice } from "./common";
import { type EmailDesign, MessageBodyEditor } from "./designer";

export const MERGE_HELP =
  "Merge fields: {{ name }}, {{ first_name }}, {{ email }}, and any column you imported, such as {{ company }}. Add a default after a bar for people without one: {{ first_name | there }}. An unsubscribe link and your postal address are added at the bottom unless you place {{ unsubscribe_url }} and {{ postal_address }} yourself.";

// --- templates ---------------------------------------------------------------

export function TemplatesPanel() {
  const { organizationId } = useScope();
  const toast = useToast();
  const controls = useListControls();
  const org = useOrgChoice();
  const [editing, setEditing] = useState<Template | "new" | null>(null);
  const [deleting, setDeleting] = useState<Template | null>(null);
  const [draft, setDraft] = useState<{ name: string; subject: string; html: string; text: string; design: EmailDesign | null }>({
    name: "",
    subject: "",
    html: "",
    text: "",
    design: null,
  });
  const [nameError, setNameError] = useState<string | undefined>();
  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined, organizationId: organizationId || undefined };
  const list = useQuery(`campaign-templates:${JSON.stringify(params)}`, () => api.campaigns.templates.list(params));
  const save = useAction(async () => {
    if (editing === "new") return api.campaigns.templates.create({ ...draft, organizationId: org.organizationId || undefined });
    if (editing) return api.campaigns.templates.update(editing.id, draft);
    return null;
  });

  const open = (template: Template | "new") => {
    setDraft(
      template === "new"
        ? { name: "", subject: "", html: "", text: "", design: null }
        : { name: template.name, subject: template.subject, html: template.html, text: template.text, design: template.design },
    );
    setNameError(undefined);
    save.reset();
    setEditing(template);
  };

  const columns: Column<Template>[] = [
    {
      id: "name",
      header: "Template",
      cell: (t) => (
        <div className="min-w-0">
          <p className="max-w-[60vw] truncate font-semibold sm:max-w-xs">{t.name}</p>
          {t.subject ? <p className="max-w-[60vw] truncate text-[0.8125rem] text-muted sm:max-w-xs">{t.subject}</p> : null}
        </div>
      ),
    },
    { id: "updated", header: "Changed", hideBelow: "sm", cell: (t) => formatDate(t.updatedAt) },
    {
      id: "actions",
      header: "Actions",
      align: "right",
      cell: (t) => (
        <div className="flex justify-end">
          <IconButton icon={Pencil} label={`Edit ${t.name}`} onClick={() => open(t)} />
          <IconButton icon={Trash2} tone="danger" label={`Delete ${t.name}`} onClick={() => setDeleting(t)} />
        </div>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        icon={FileText}
        tone="violet"
        title="Templates"
        description="Saved messages to start campaigns from."
        actions={
          <Button icon={Plus} onClick={() => open("new")}>
            New template
          </Button>
        }
      />
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(t) => t.id}
        caption="Templates"
        searchLabel="Search templates"
        empty={
          <EmptyState icon={FileText} tone="violet" title="No templates yet" action={<Button icon={Plus} onClick={() => open("new")}>Create a template</Button>}>
            A template keeps a layout you use often, such as a monthly newsletter, so each new campaign starts from it.
          </EmptyState>
        }
      />
      <FormDialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === "new" ? "New template" : "Edit template"}
        submitLabel="Save template"
        busy={save.busy}
        size="lg"
        onSubmit={async () => {
          if (!draft.name.trim()) {
            setNameError("Give the template a name.");
            return;
          }
          if (editing === "new" && org.missing) return;
          const result = await save.run();
          if (result.ok) {
            setEditing(null);
            toast("The template was saved.");
            list.reload();
          }
        }}
      >
        {editing === "new" ? org.picker : null}
        <TextField label="Name" value={draft.name} onChange={(name) => setDraft({ ...draft, name })} error={nameError ?? save.error?.fields.name} />
        <TextField label="Subject" optional value={draft.subject} onChange={(subject) => setDraft({ ...draft, subject })} error={save.error?.fields.subject} />
        <MessageBodyEditor
          value={{ html: draft.html, design: draft.design }}
          onChange={(body) => setDraft((d) => ({ ...d, html: body.html, design: body.design }))}
          organizationId={editing && editing !== "new" ? editing.organizationId : org.organizationId}
          error={save.error?.fields.html ?? save.error?.fields.design}
          hint={MERGE_HELP}
        />
        <TextAreaField
          label="Plain text"
          rows={5}
          value={draft.text}
          onChange={(text) => setDraft({ ...draft, text })}
          error={save.error?.fields.text}
          hint="Leave empty to have it made from the HTML when sending."
        />
        <FormError error={save.error} known={["name", "subject", "html", "text", "design"]} />
      </FormDialog>
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this template?"
        confirmLabel="Delete template"
        onConfirm={async () => {
          if (!deleting) return;
          await api.campaigns.templates.remove(deleting.id);
          toast(`${deleting.name} was deleted.`);
          list.reload();
        }}
      >
        <strong>{deleting?.name}</strong> is deleted. Campaigns made from it keep their own copy of the message.
      </ConfirmDialog>
    </>
  );
}

// --- suppression list ----------------------------------------------------------

const REASON: Record<SuppressionReason, string> = {
  unsubscribed: "Unsubscribed",
  hard_bounce: "Address does not exist",
  soft_bounce: "Repeated delivery failures",
  complaint: "Reported spam",
  manual: "Added by an administrator",
};

export function SuppressionsPanel() {
  const { organizationId } = useScope();
  const toast = useToast();
  const controls = useListControls();
  const org = useOrgChoice();
  const [reason, setReason] = useState("");
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState("");
  const [detail, setDetail] = useState("");
  const [emailError, setEmailError] = useState<string | undefined>();
  const [removing, setRemoving] = useState<Suppression | null>(null);
  const add = useAction(api.campaigns.suppressions.create);
  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    organizationId: organizationId || undefined,
    reason: (reason || undefined) as SuppressionReason | undefined,
  };
  const list = useQuery(`campaign-suppressions:${JSON.stringify(params)}`, () => api.campaigns.suppressions.list(params));

  const columns: Column<Suppression>[] = [
    {
      id: "email",
      header: "Address",
      cell: (s) => (
        <div className="min-w-0">
          <p className="max-w-[60vw] truncate font-semibold sm:max-w-xs">{s.email}</p>
          {s.detail ? <p className="max-w-[60vw] truncate text-[0.8125rem] text-muted sm:max-w-md">{s.detail}</p> : null}
        </div>
      ),
    },
    { id: "reason", header: "Why", cell: (s) => <Badge tone={s.reason === "complaint" ? "danger" : s.reason === "manual" ? "neutral" : "warn"}>{REASON[s.reason] ?? s.reason}</Badge> },
    { id: "since", header: "Since", hideBelow: "md", cell: (s) => formatDate(s.createdAt) },
    {
      id: "actions",
      header: "Remove",
      align: "right",
      cell: (s) =>
        s.removable ? (
          <IconButton icon={Trash2} tone="danger" label={`Take ${s.email} off the suppression list`} onClick={() => setRemoving(s)} />
        ) : (
          <span className="text-[0.8125rem] text-muted" title="Only the person can lift this, by signing up again and confirming.">
            Locked
          </span>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        icon={Ban}
        tone="pink"
        title="Suppression list"
        description="Addresses that never receive campaigns from this organisation, whatever list they are on. Imports cannot add them back."
        actions={
          <Button icon={Plus} onClick={() => setAdding(true)}>
            Add address
          </Button>
        }
      />
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(s) => s.id}
        caption="Suppressed addresses"
        searchLabel="Search addresses"
        filtered={Boolean(reason)}
        filters={
          <FilterSelect
            label="Why"
            value={reason}
            onChange={(v) => {
              setReason(v);
              controls.setPage(1);
            }}
            options={[{ value: "", label: "Any reason" }, ...Object.entries(REASON).map(([value, label]) => ({ value, label }))]}
          />
        }
        empty={
          <EmptyState icon={Ban} tone="pink" title="Nobody is suppressed">
            People who unsubscribe, addresses that bounce and people who report a message as spam are added here automatically.
          </EmptyState>
        }
      />
      <FormDialog
        open={adding}
        onClose={() => setAdding(false)}
        title="Add an address"
        submitLabel="Suppress address"
        busy={add.busy}
        onSubmit={async () => {
          const problem = checkEmail(email);
          setEmailError(problem ?? undefined);
          if (problem || org.missing) return;
          const result = await add.run({ email: email.trim(), detail: detail.trim() || undefined, organizationId: org.organizationId || undefined });
          if (result.ok) {
            setAdding(false);
            setEmail("");
            setDetail("");
            toast(`${result.value.email} will not receive campaigns.`);
            list.reload();
          }
        }}
      >
        {org.picker}
        <TextField label="Email address" type="email" value={email} onChange={setEmail} autoCapitalize="none" spellCheck={false} error={emailError ?? add.error?.fields.email} />
        <TextField label="Note" optional value={detail} onChange={setDetail} error={add.error?.fields.detail} hint="For example, why this person asked not to be mailed." />
        <FormError error={add.error} known={["email", "detail"]} />
      </FormDialog>
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Take this address off the suppression list?"
        confirmLabel="Remove"
        onConfirm={async () => {
          if (!removing) return;
          await api.campaigns.suppressions.remove(removing.id);
          toast(`${removing.email} can receive campaigns again.`);
          list.reload();
        }}
      >
        <strong>{removing?.email}</strong> will receive campaigns again from the lists they are on.{" "}
        {removing?.reason === "hard_bounce" ? "It bounced as an address that does not exist; only remove it if you know it works now." : ""}
      </ConfirmDialog>
    </>
  );
}

// --- address verification ------------------------------------------------------

export function VerificationPanel() {
  const toast = useToast();
  const org = useOrgChoice();
  const settings = useQuery(org.organizationId ? `verification:${org.organizationId}` : null, () => api.campaigns.verification.get(org.organizationId));
  const [provider, setProvider] = useState("zerobounce");
  const [apiKey, setApiKey] = useState("");
  const [keyError, setKeyError] = useState<string | undefined>();
  const [credits, setCredits] = useState<VerificationCredits | null>(null);
  const [checkEmailValue, setCheckEmailValue] = useState("");
  const [checkResult, setCheckResult] = useState<AddressCheck | null>(null);
  const [checkError, setCheckError] = useState<string | undefined>();
  const [removing, setRemoving] = useState(false);
  const save = useAction(api.campaigns.verification.save);
  const loadCredits = useAction(api.campaigns.verification.credits);
  const check = useAction(api.campaigns.verification.check);
  // Only administrators connect or change the service; everyone with campaign access may use it.
  const manages = can(useMe().roles, "campaigns.manage");

  return (
    <>
      <PageHeader
        icon={BadgeCheck}
        tone="sky"
        title="Address checking"
        description="Connect an address-verification service with your own account to check single addresses or whole lists before you send."
      />
      {org.picker ? <Card className="mb-6 max-w-md p-5">{org.picker}</Card> : null}
      {!org.organizationId ? null : (
        <QueryView query={settings}>
          {(data) => (
            <div className="flex flex-col gap-6">
              <Card>
                <CardHeader
                  title="Verification service"
                  description="Your key is stored encrypted on this server and is only ever sent to the service it belongs to. The service's own charges apply; Rexo adds none."
                />
                <div className="flex flex-col gap-4 p-5">
                  {data.keySet ? (
                    <Notice tone="pass" icon={BadgeCheck} title={`Connected to ${data.providers.find((p) => p.id === data.provider)?.name ?? data.provider}`}>
                      Key ending in {data.keyLast4}, saved {formatDateTime(data.updatedAt)}.{" "}
                      {data.providers.find((p) => p.id === data.provider)?.pricing}
                    </Notice>
                  ) : (
                    <Notice tone="neutral" icon={Info} title="Not connected">
                      Without a service, addresses are not checked before sending. Bounces are still handled.
                      {manages ? null : " An administrator can connect one."}
                    </Notice>
                  )}
                  {/* Connecting and disconnecting the account is for administrators. */}
                  {manages ? (
                  <form
                    noValidate
                    className="flex max-w-md flex-col gap-4"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      const problem = apiKey.trim().length >= 8 ? undefined : "Paste the API key from your account with the service.";
                      setKeyError(problem);
                      if (problem) return;
                      const result = await save.run({ organizationId: org.organizationId, provider, apiKey: apiKey.trim() });
                      if (result.ok) {
                        setApiKey("");
                        toast("The verification service is connected.");
                        settings.reload();
                      }
                    }}
                  >
                    <SelectField
                      label="Service"
                      value={provider}
                      onChange={setProvider}
                      options={data.providers.map((p) => ({ value: p.id, label: p.name }))}
                      hint={data.providers.find((p) => p.id === provider)?.pricing}
                    />
                    <PasswordField
                      label={data.keySet ? "New API key" : "API key"}
                      value={apiKey}
                      onChange={setApiKey}
                      autoComplete="off"
                      error={keyError ?? save.error?.fields.apiKey}
                      hint="The key is checked with the service before it is saved."
                    />
                    <FormError error={save.error} known={["apiKey", "provider"]} />
                    <div className="flex flex-wrap gap-2">
                      <Button type="submit" busy={save.busy}>
                        {data.keySet ? "Replace key" : "Connect"}
                      </Button>
                      {data.keySet ? (
                        <Button variant="danger-outline" icon={Trash2} onClick={() => setRemoving(true)}>
                          Disconnect
                        </Button>
                      ) : null}
                    </div>
                  </form>
                  ) : null}
                </div>
              </Card>
              {data.keySet ? (
                <Card>
                  <CardHeader title="Credits and single checks" />
                  <div className="flex flex-col gap-4 p-5">
                    <div className="flex flex-wrap items-center gap-3">
                      <Button
                        variant="outline"
                        busy={loadCredits.busy}
                        onClick={async () => {
                          const result = await loadCredits.run(org.organizationId);
                          if (result.ok) setCredits(result.value);
                        }}
                      >
                        Show credits left
                      </Button>
                      {credits ? (
                        <p className="text-sm">
                          <strong>{formatCount(credits.credits)}</strong> credits left. {credits.cost}
                        </p>
                      ) : null}
                    </div>
                    <FormError error={loadCredits.error} />
                    <form
                      noValidate
                      className="flex max-w-md flex-col gap-4"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        const problem = checkEmail(checkEmailValue);
                        setCheckError(problem ?? undefined);
                        if (problem) return;
                        const result = await check.run(checkEmailValue.trim(), org.organizationId);
                        if (result.ok) setCheckResult(result.value);
                      }}
                    >
                      <TextField
                        label="Check one address"
                        type="email"
                        value={checkEmailValue}
                        onChange={setCheckEmailValue}
                        autoCapitalize="none"
                        spellCheck={false}
                        error={checkError ?? check.error?.fields.email}
                        hint="Uses one credit. Subscribers with this address get the result."
                      />
                      <FormError error={check.error} known={["email"]} />
                      <div>
                        <Button type="submit" variant="outline" busy={check.busy}>
                          Check
                        </Button>
                      </div>
                    </form>
                    {checkResult ? (
                      <p className="flex flex-wrap items-center gap-2 text-sm">
                        {checkResult.email}: <VerdictBadge verdict={checkResult.result} /> <span className="text-muted">{checkResult.detail}</span>
                      </p>
                    ) : null}
                    <p className="text-sm text-muted">To check a whole list, open the list and use its Address checks tab.</p>
                  </div>
                </Card>
              ) : null}
            </div>
          )}
        </QueryView>
      )}
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        title="Disconnect the verification service?"
        confirmLabel="Disconnect"
        onConfirm={async () => {
          await api.campaigns.verification.remove(org.organizationId);
          toast("The verification service was disconnected.");
          settings.reload();
        }}
      >
        The stored key is deleted from this server. Results already stored with subscribers are kept.
      </ConfirmDialog>
    </>
  );
}
