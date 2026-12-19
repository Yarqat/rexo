"use client";

import { ArrowRight, AtSign, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { Alias, Domain } from "@/lib/api/types";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { useUrlParam } from "@/lib/url-params";
import { checkAddressList, checkLocalPart, collect, parseAddressList } from "@/lib/validate";
import { ConfirmDialog, Dialog } from "./dialog";
import { useDomainOptions } from "./mailboxes";
import { useScope } from "./shell";
import { EmptyState } from "./states";
import { FilterSelect, ListCard, type Column } from "./table";
import { useToast } from "./toast";
import { Badge, Button, FormError, IconButton, LinkButton, SelectField, Switch, TextAreaField, TextField } from "./ui";

type AliasField = "domainId" | "localPart" | "destinations";

function AliasCreateForm({
  domains,
  fixedDomain,
  onCreated,
  onCancel,
}: {
  domains: Domain[];
  fixedDomain?: Domain;
  onCreated: (alias: Alias) => void;
  onCancel: () => void;
}) {
  const [domainId, setDomainId] = useState(fixedDomain?.id ?? (domains.length === 1 ? domains[0].id : ""));
  const [localPart, setLocalPart] = useState("");
  const [catchAll, setCatchAll] = useState(false);
  const [destinations, setDestinations] = useState("");
  const [errors, setErrors] = useState<Partial<Record<AliasField, string>>>({});
  const create = useAction(api.aliases.create);
  const domain = fixedDomain ?? domains.find((d) => d.id === domainId);
  // A catch-all is only offered where the domain's settings allow one.
  const asCatchAll = catchAll && Boolean(domain?.catchAllEnabled);
  // mail-rules: whether this domain's organisation allows forwarding to other servers.
  const forwarding = useQuery(domain ? `mail-settings:${domain.organizationId}` : null, () => api.organizations.mailSettings(domain!.organizationId));
  const forwardingOn = forwarding.data?.allowExternalForwarding === true;

  const submit = async () => {
    const checked = collect<AliasField>({
      domainId: domain ? null : "Choose the domain for this alias.",
      localPart: asCatchAll ? null : checkLocalPart(localPart),
      destinations: checkAddressList(destinations),
    });
    setErrors(checked.errors);
    if (!checked.ok || !domain) return;
    const result = await create.run({
      domainId: domain.id,
      // "*" is how the API is asked for a catch-all.
      ...(asCatchAll ? { source: "*" } : { localPart: localPart.trim().toLowerCase() }),
      destinations: parseAddressList(destinations),
    });
    if (result.ok) onCreated(result.value);
  };

  // The API reports a clash on `source` even when the local part was sent.
  const fieldError = (field: AliasField) =>
    errors[field] ?? create.error?.fields[field] ?? (field === "localPart" ? create.error?.fields.source : undefined);

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {!fixedDomain && domains.length > 1 ? (
        <SelectField
          label="Domain"
          value={domainId}
          onChange={setDomainId}
          placeholder="Choose a domain"
          options={domains.map((d) => ({ value: d.id, label: d.displayName }))}
          error={fieldError("domainId")}
        />
      ) : null}
      {domain?.catchAllEnabled ? (
        <Switch
          label="Catch-all"
          description={`Deliver mail for every address on ${domain.displayName} that does not exist. This attracts a lot of spam.`}
          checked={catchAll}
          onChange={setCatchAll}
        />
      ) : null}
      {asCatchAll ? (
        <FormError error={create.error?.fields.source ? { message: create.error.fields.source, fields: {} } : undefined} />
      ) : (
        <TextField
          label="Alias address"
          value={localPart}
          onChange={setLocalPart}
          placeholder="sales"
          suffix={domain ? `@${domain.name}` : "@ choose a domain"}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          error={fieldError("localPart")}
          hint="Mail sent to this address is passed on. It has no inbox or password of its own."
        />
      )}
      <TextAreaField
        label="Deliver to"
        value={destinations}
        onChange={setDestinations}
        placeholder={`hana@${domain?.name ?? "example.org"}`}
        error={fieldError("destinations")}
        hint={
          asCatchAll
            ? "One or more mailboxes in this organisation, one address per line or separated by commas. A catch-all cannot deliver to another alias."
            : forwardingOn
              ? "One or more addresses, one per line or separated by commas: mailboxes or aliases in this organisation, or addresses on other servers."
              : "One or more mailboxes or aliases in this organisation, one address per line or separated by commas. Forwarding to addresses on other servers is turned off for this organisation."
        }
      />
      <FormError error={create.error} known={["domainId", "localPart", "source", "destinations"]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={create.busy}>
          Create alias
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={create.busy}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** A catch-all is stored as "@domain"; say what it is instead. */
function aliasLabel(alias: Alias): string {
  return alias.catchAll ? `every other address ${alias.source}` : alias.source;
}

/** The alias list with creation and deletion. With `domain` set it is limited to that domain. */
export function AliasesPanel({ domain }: { domain?: Domain }) {
  const { organizationId } = useScope();
  const toast = useToast();
  const controls = useListControls();
  const [domainFilter, setDomainFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<Alias | null>(null);
  // search: "New alias" arrives as ?new=1.
  useUrlParam("new", () => setCreating(!domain), { consume: true });

  const options = useDomainOptions(domain ? "" : organizationId);
  const domains = domain ? [domain] : (options.data?.items ?? []);
  const activeDomainId = domain?.id ?? (domains.some((d) => d.id === domainFilter) ? domainFilter : "");

  const params = {
    page: controls.page,
    pageSize: controls.pageSize,
    q: controls.q || undefined,
    domainId: activeDomainId || undefined,
    organizationId: domain ? undefined : organizationId || undefined,
  };
  const list = useQuery(`aliases:${JSON.stringify(params)}`, () => api.aliases.list(params));
  const noDomains = !domain && options.data !== undefined && options.data.total === 0;

  const columns: Column<Alias>[] = [
    {
      id: "source",
      header: "Alias",
      cell: (alias) => (
        <div className="min-w-0">
          <p className="flex max-w-[64vw] items-center gap-2 font-semibold sm:max-w-xs">
            <span className="truncate">{aliasLabel(alias)}</span>
            {alias.catchAll ? <Badge tone="warn">Catch-all</Badge> : null}
          </p>
          <ul className="mt-1 flex flex-col gap-0.5 text-[0.8125rem] text-muted md:hidden">
            {alias.destinations.map((destination) => (
              <li key={destination} className="flex max-w-[64vw] items-center gap-1.5">
                <ArrowRight className="size-3 shrink-0" aria-hidden />
                <span className="truncate">{destination}</span>
              </li>
            ))}
          </ul>
        </div>
      ),
    },
    {
      id: "destinations",
      header: "Delivers to",
      hideBelow: "md",
      cell: (alias) => (
        <ul className="flex flex-col gap-0.5">
          {alias.destinations.map((destination) => (
            <li key={destination} className="max-w-sm truncate">
              {destination}
            </li>
          ))}
        </ul>
      ),
    },
    {
      id: "actions",
      header: "Delete",
      align: "right",
      cell: (alias) => <IconButton icon={Trash2} tone="danger" label={`Delete alias ${aliasLabel(alias)}`} onClick={() => setDeleting(alias)} />,
    },
  ];

  return (
    <>
      <ListCard
        query={list}
        controls={controls}
        columns={columns}
        rowKey={(alias) => alias.id}
        caption={domain ? `Aliases on ${domain.name}` : "Aliases"}
        searchLabel="Search aliases"
        filtered={Boolean(activeDomainId) && !domain}
        filters={
          <>
            {!domain && domains.length > 1 ? (
              <FilterSelect
                label="Show aliases on"
                value={activeDomainId}
                onChange={(value) => {
                  setDomainFilter(value);
                  controls.setPage(1);
                }}
                options={[{ value: "", label: "All domains" }, ...domains.map((d) => ({ value: d.id, label: d.displayName }))]}
              />
            ) : null}
            <Button icon={Plus} className="ml-auto" onClick={() => setCreating(true)} disabled={noDomains}>
              New alias
            </Button>
          </>
        }
        empty={
          noDomains ? (
            <EmptyState
              icon={AtSign}
              tone="sky"
              title="Add a domain first"
              action={
                <LinkButton href="/domains/new" icon={Plus}>
                  Add a domain
                </LinkButton>
              }
            >
              An alias is an address on one of your domains, so a domain has to exist before you can create one.
            </EmptyState>
          ) : (
            <EmptyState
              icon={AtSign}
              tone="sky"
              title="No aliases yet"
              action={
                <Button icon={Plus} onClick={() => setCreating(true)}>
                  Create an alias
                </Button>
              }
            >
              An alias is an extra address that passes its mail on to one or more mailboxes. For example, sales@
              {domain?.name ?? "example.org"} can deliver to two people at once.
            </EmptyState>
          )
        }
      />

      <Dialog open={creating} onClose={() => setCreating(false)} title="New alias">
        {creating ? (
          options.error && !domain ? (
            <FormError error={options.error} />
          ) : (
            <AliasCreateForm
              domains={domains}
              fixedDomain={domain}
              onCancel={() => setCreating(false)}
              onCreated={(alias) => {
                setCreating(false);
                toast(`${aliasLabel(alias)} was created.`);
                list.reload();
              }}
            />
          )
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title="Delete this alias?"
        confirmLabel="Delete alias"
        onConfirm={async () => {
          if (!deleting) return;
          await api.aliases.remove(deleting.id);
          toast(`${aliasLabel(deleting)} was deleted.`);
          list.reload();
        }}
      >
        Mail sent to <strong>{deleting ? aliasLabel(deleting) : ""}</strong> will be rejected from now on. The mailboxes it delivered to
        are not affected.
      </ConfirmDialog>
    </>
  );
}
