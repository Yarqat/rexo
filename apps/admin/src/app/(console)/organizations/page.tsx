"use client";

import Link from "next/link";
import { Building2, Plus } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { FormDialog } from "@/components/dialog";
import { useScope } from "@/components/shell";
import { DeniedState, EmptyState } from "@/components/states";
import { ListCard, type Column } from "@/components/table";
import { useToast } from "@/components/toast";
import { OrganizationStatus } from "@/components/org-parts";
import { Button, Card, FormError, PageHeader, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { Organization } from "@/lib/api/types";
import { formatCount, formatDate } from "@/lib/format";
import { useAction, useListControls, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";
import { required } from "@/lib/validate";

function CreateOrganization({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (org: Organization) => void }) {
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | undefined>();
  const create = useAction(api.organizations.create);

  const close = () => {
    setName("");
    setNameError(undefined);
    create.reset();
    onClose();
  };

  const submit = async () => {
    const problem = required(name, "a name for the organisation");
    setNameError(problem ?? undefined);
    if (problem) return;
    const result = await create.run({ name: name.trim() });
    if (result.ok) {
      onCreated(result.value);
      close();
    }
  };

  return (
    <FormDialog
      open={open}
      onClose={close}
      onSubmit={() => void submit()}
      title="New organisation"
      description="An organisation is a company or client. Its domains and mailboxes are kept separate from everyone else's."
      submitLabel="Create organisation"
      busy={create.busy}
    >
      <TextField
        label="Name"
        value={name}
        onChange={setName}
        placeholder="Example Trading Ltd"
        autoComplete="off"
        error={nameError ?? create.error?.fields.name}
      />
      <FormError error={create.error} known={["name"]} />
    </FormDialog>
  );
}

export default function OrganizationsPage() {
  const me = useMe();
  const toast = useToast();
  const { reloadOrganizations } = useScope();
  const controls = useListControls();
  const [creating, setCreating] = useState(false);
  const allowed = can(me.roles, "organizations");

  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined };
  const list = useQuery(allowed ? `organizations:${JSON.stringify(params)}` : null, () => api.organizations.list(params));

  const columns: Column<Organization>[] = [
    {
      id: "name",
      header: "Organisation",
      cell: (org) => (
        <div className="min-w-0">
          <Link href={`/organizations/${org.id}`} className="block max-w-[56vw] truncate rounded font-semibold hover:text-brand-text sm:max-w-xs">
            {org.name}
          </Link>
          <p className="max-w-[56vw] truncate font-mono text-xs text-muted sm:max-w-xs">{org.slug}</p>
        </div>
      ),
    },
    { id: "domains", header: "Domains", hideBelow: "sm", cell: (org) => <span className="nums">{formatCount(org.counts?.domains ?? 0)}</span> },
    { id: "mailboxes", header: "Mailboxes", hideBelow: "sm", cell: (org) => <span className="nums">{formatCount(org.counts?.mailboxes ?? 0)}</span> },
    { id: "created", header: "Created", hideBelow: "lg", cell: (org) => <span className="text-muted">{formatDate(org.createdAt)}</span> },
    { id: "status", header: "Status", align: "right", cell: (org) => <OrganizationStatus suspended={org.suspended} /> },
  ];

  return (
    <>
      <PageHeader
        icon={Building2}
        title="Organisations"
        description="Each organisation is a separate company or client on this server, with its own domains, mailboxes and administrators."
        actions={
          allowed ? (
            <Button icon={Plus} onClick={() => setCreating(true)}>
              New organisation
            </Button>
          ) : undefined
        }
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Only the server owner can manage organisations." />
        </Card>
      ) : (
        <ListCard
          query={list}
          controls={controls}
          columns={columns}
          rowKey={(org) => org.id}
          caption="Organisations"
          searchLabel="Search organisations"
          empty={
            <EmptyState
              icon={Building2}
              title="No organisations yet"
              action={
                <Button icon={Plus} onClick={() => setCreating(true)}>
                  New organisation
                </Button>
              }
            >
              Create one for each company or client whose mail this server will carry.
            </EmptyState>
          }
        />
      )}
      <CreateOrganization
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(org) => {
          toast(`${org.name} was created.`);
          list.reload();
          reloadOrganizations();
        }}
      />
    </>
  );
}
