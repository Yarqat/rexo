"use client";

import { CircleCheck, CircleAlert, ExternalLink, Pencil, Plug, Plus, Server, Trash2 } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { ConfirmDialog, FormDialog } from "@/components/dialog";
import { useScope } from "@/components/shell";
import { EmptyState, QueryView } from "@/components/states";
import { DataTable, type Column } from "@/components/table";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, CardHeader, FormError, IconButton, Notice, PasswordField, SelectField, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { AiCatalogItem, AiProvider, AiProviderKind, AiTestResult } from "@/lib/api/ai-types";
import { plural } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { isOwner } from "@/lib/permissions";
import { checkProviderForm, keyLabel, providerScope, type ProviderForm } from "./logic";

export function useCatalog() {
  return useQuery("ai-catalog", () => api.ai.catalog());
}

function ProviderDialog({
  catalog,
  provider,
  onClose,
  onSaved,
}: {
  catalog: AiCatalogItem[];
  /** Editing this one; null to add a new one. */
  provider: AiProvider | null;
  onClose: () => void;
  onSaved: (saved: AiProvider) => void;
}) {
  const me = useMe();
  const { organizations } = useScope();
  const owner = isOwner(me.roles);
  const myOrgIds = me.roles.filter((r) => r.role === "org_admin" && r.organizationId).map((r) => r.organizationId as string);
  const orgChoices = owner ? organizations : organizations.filter((o) => myOrgIds.includes(o.id));
  const [form, setForm] = useState<ProviderForm>({
    kind: provider?.kind ?? "",
    name: provider?.name ?? "",
    apiKey: "",
    baseUrl: provider?.baseUrl ?? "",
  });
  const [organizationId, setOrganizationId] = useState(provider?.organizationId ?? (owner ? "" : (orgChoices[0]?.id ?? "")));
  const [errors, setErrors] = useState<Partial<Record<keyof ProviderForm, string>>>({});
  const info = catalog.find((c) => c.kind === form.kind);
  const save = useAction((input: ProviderForm) => {
    const apiKey = input.apiKey.trim();
    if (provider) {
      return api.ai.providers.update(provider.id, {
        name: input.name.trim(),
        ...(apiKey ? { apiKey } : {}),
        ...(info?.needsBaseUrl ? { baseUrl: input.baseUrl.trim() } : {}),
      });
    }
    return api.ai.providers.create({
      kind: input.kind as AiProviderKind,
      name: input.name.trim(),
      ...(organizationId ? { organizationId } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(info?.needsBaseUrl ? { baseUrl: input.baseUrl.trim() } : {}),
    });
  });
  const set = (patch: Partial<ProviderForm>) => setForm((f) => ({ ...f, ...patch }));

  const submit = async () => {
    const checked = checkProviderForm(form, info, provider !== null);
    setErrors(checked);
    if (Object.keys(checked).length > 0) return;
    const result = await save.run(form);
    if (result.ok) onSaved(result.value);
  };

  return (
    <FormDialog
      open
      onClose={onClose}
      onSubmit={() => void submit()}
      title={provider ? `Change ${provider.name}` : "Add an AI provider"}
      submitLabel={provider ? "Save changes" : "Add provider"}
      busy={save.busy}
    >
      {provider ? (
        <p className="text-sm text-muted">{info?.label ?? provider.kind}</p>
      ) : (
        <SelectField
          label="Provider"
          value={form.kind}
          onChange={(kind) => set({ kind, baseUrl: "" })}
          placeholder="Choose a provider"
          options={catalog.map((c) => ({ value: c.kind, label: c.label }))}
          error={errors.kind ?? save.error?.fields.kind}
          hint="Choose “Self-hosted or other OpenAI-compatible” for Ollama, vLLM, LM Studio or LocalAI on your own server."
        />
      )}
      {!provider && orgChoices.length > 0 && (owner || orgChoices.length > 1) ? (
        <SelectField
          label="Who can use it"
          value={organizationId}
          onChange={setOrganizationId}
          options={[...(owner ? [{ value: "", label: "Every organisation on this server" }] : []), ...orgChoices.map((o) => ({ value: o.id, label: o.name }))]}
          error={save.error?.fields.organizationId}
          hint={owner ? "A provider for every organisation is paid for by you; set monthly limits below." : undefined}
        />
      ) : null}
      <TextField
        label="Name"
        value={form.name}
        onChange={(name) => set({ name })}
        placeholder={info ? `${info.label} (company account)` : "Company account"}
        maxLength={80}
        error={errors.name ?? save.error?.fields.name}
      />
      {info?.needsBaseUrl ? (
        <TextField
          label="Server address"
          value={form.baseUrl}
          onChange={(baseUrl) => set({ baseUrl })}
          placeholder={info.kind === "azure_openai" ? "https://your-resource.openai.azure.com/openai/v1/" : "http://192.168.1.10:11434/v1"}
          mono
          inputMode="url"
          autoComplete="off"
          error={errors.baseUrl ?? save.error?.fields.baseUrl}
          hint={info.baseUrlHelp ?? undefined}
        />
      ) : null}
      {info ? (
        <PasswordField
          label={info.needsKey ? "API key" : "API key (if your server needs one)"}
          value={form.apiKey}
          onChange={(apiKey) => set({ apiKey })}
          autoComplete="off"
          error={errors.apiKey ?? save.error?.fields.apiKey}
          hint={
            provider ? (
              `Leave empty to keep the current key (${keyLabel(provider).toLowerCase()}). It is stored encrypted and never shown again.`
            ) : (
              <>
                Stored encrypted and never shown again.{" "}
                <a href={info.docsUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-medium text-brand-text underline">
                  Where to get one <ExternalLink className="size-3" aria-hidden />
                </a>
              </>
            )
          }
        />
      ) : null}
      <FormError error={save.error} known={["kind", "name", "apiKey", "baseUrl", "organizationId"]} />
    </FormDialog>
  );
}

function TestDialog({ provider, info, onClose }: { provider: AiProvider; info: AiCatalogItem | undefined; onClose: () => void }) {
  const [model, setModel] = useState("");
  const [result, setResult] = useState<AiTestResult | null>(null);
  const test = useAction(() => api.ai.providers.test(provider.id, model.trim() || undefined));
  const needsModel = info ? !info.listsModels : false;
  const run = async () => {
    const outcome = await test.run();
    if (outcome.ok) setResult(outcome.value);
  };
  return (
    <FormDialog open onClose={onClose} onSubmit={() => void run()} title={`Test ${provider.name}`} submitLabel="Test connection" busy={test.busy}>
      <p className="prose-body text-sm text-muted">
        {needsModel
          ? "Sends one very short request to check the address, key and deployment. It may cost a fraction of a cent."
          : "Asks the provider for its list of models. This checks the address and key without writing anything."}
      </p>
      {needsModel ? <TextField label="Deployment name" value={model} onChange={setModel} mono autoComplete="off" hint={info?.modelHelp ?? undefined} /> : null}
      {result ? (
        <Notice tone={result.ok ? "pass" : "danger"} icon={result.ok ? CircleCheck : CircleAlert} title={result.ok ? "It works" : "It did not work"}>
          {result.message}
        </Notice>
      ) : null}
      <FormError error={test.error} />
    </FormDialog>
  );
}

/** The providers this administrator can see, and for those they manage: add, change, test, delete. */
export function ProvidersPanel() {
  const me = useMe();
  const toast = useToast();
  const { orgName } = useScope();
  const catalog = useCatalog();
  const providers = useQuery("ai-providers", () => api.ai.providers.list());
  const [editing, setEditing] = useState<AiProvider | "new" | null>(null);
  const [testing, setTesting] = useState<AiProvider | null>(null);
  const [deleting, setDeleting] = useState<AiProvider | null>(null);
  const canAdd = me.roles.some((r) => r.role === "owner" || r.role === "org_admin");
  const items = catalog.data?.items ?? [];
  const label = (kind: string) => items.find((c) => c.kind === kind)?.label ?? kind;

  const columns: Column<AiProvider>[] = [
    {
      id: "name",
      header: "Provider",
      cell: (p) => (
        <div className="min-w-0">
          <p className="truncate font-semibold">{p.name}</p>
          <p className="text-[0.8125rem] text-muted">
            {label(p.kind)}
            {p.selfHosted ? " · on your own server" : ""}
          </p>
          <p className="mt-0.5 text-[0.8125rem] text-muted sm:hidden">{providerScope(p, orgName)}</p>
        </div>
      ),
    },
    { id: "scope", header: "Who can use it", hideBelow: "sm", cell: (p) => <span className="text-muted">{providerScope(p, orgName)}</span> },
    {
      id: "key",
      header: "API key",
      hideBelow: "md",
      cell: (p) => (p.keySet ? <Badge tone="pass">{keyLabel(p)}</Badge> : <Badge>{p.selfHosted ? "Not needed" : "No key"}</Badge>),
    },
    { id: "used", header: "Used by", hideBelow: "md", cell: (p) => <span className="text-muted">{plural(p.domainsUsing, "domain")}</span> },
    {
      id: "actions",
      header: "Actions",
      align: "right",
      cell: (p) =>
        p.canManage ? (
          <div className="flex justify-end gap-1">
            <IconButton icon={Plug} label={`Test ${p.name}`} onClick={() => setTesting(p)} />
            <IconButton icon={Pencil} label={`Change ${p.name}`} onClick={() => setEditing(p)} />
            <IconButton icon={Trash2} tone="danger" label={`Delete ${p.name}`} onClick={() => setDeleting(p)} />
          </div>
        ) : (
          <span className="text-[0.8125rem] text-muted">Set up by the server owner</span>
        ),
    },
  ];

  return (
    <Card>
      <CardHeader
        title="Providers"
        description="The AI services drafts can be written with. Keys are stored encrypted and are never shown again after saving."
        actions={
          canAdd ? (
            <Button icon={Plus} size="sm" onClick={() => setEditing("new")}>
              Add provider
            </Button>
          ) : null
        }
      />
      <QueryView query={providers} compact>
        {(data) =>
          data.items.length === 0 ? (
            <EmptyState
              compact
              icon={Server}
              title="No providers yet"
              action={
                canAdd ? (
                  <Button icon={Plus} onClick={() => setEditing("new")}>
                    Add provider
                  </Button>
                ) : null
              }
            >
              Add a provider such as OpenAI, Anthropic or Google, or a model you run yourself with Ollama. Nothing is sent to any provider until you switch AI drafting on for a domain.
            </EmptyState>
          ) : (
            <DataTable columns={columns} rows={data.items} rowKey={(p) => p.id} caption="AI providers" dim={providers.refreshing} />
          )
        }
      </QueryView>

      {editing && catalog.data ? (
        <ProviderDialog
          catalog={catalog.data.items}
          provider={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => {
            toast(editing === "new" ? `“${saved.name}” was added. Test it, then choose it for a domain.` : `“${saved.name}” was saved.`);
            setEditing(null);
            providers.reload();
          }}
        />
      ) : null}
      {testing ? <TestDialog provider={testing} info={items.find((c) => c.kind === testing.kind)} onClose={() => setTesting(null)} /> : null}
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this provider?"
        confirmLabel="Delete provider"
        onConfirm={async () => {
          if (!deleting) return;
          await api.ai.providers.remove(deleting.id);
          toast(`“${deleting.name}” was deleted.`);
          providers.reload();
        }}
      >
        Its key is deleted.{" "}
        {deleting && deleting.domainsUsing > 0
          ? `AI drafting is switched off on the ${plural(deleting.domainsUsing, "domain")} that use it until you choose another provider.`
          : "No domain uses it at the moment."}
      </ConfirmDialog>
    </Card>
  );
}
