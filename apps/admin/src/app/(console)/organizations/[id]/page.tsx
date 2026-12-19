"use client";

import { useParams, useRouter } from "next/navigation";
import { Building2, Pause, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { ConfirmDialog } from "@/components/dialog";
import { DomainList } from "@/components/domain-list";
import { OrganizationEncryptionSetting } from "@/components/encryption";
import { OrganizationAppPasswordSetting } from "@/components/identity/org-identity";
import { ForwardingCard } from "@/components/mail-rules/forwarding-card";
import { SendsFromCard } from "@/components/network/sends-from";
import { OrganizationStatus } from "@/components/org-parts";
import { useScope } from "@/components/shell";
import { DeniedState, DetailView } from "@/components/states";
import { useToast } from "@/components/toast";
import { Button, Card, CardHeader, DefinitionList, FormError, PageHeader, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { Organization } from "@/lib/api/types";
import { formatCount, formatDate } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";
import { required } from "@/lib/validate";

function RenameForm({ org, onSaved }: { org: Organization; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(org.name);
  const [nameError, setNameError] = useState<string | undefined>();
  const save = useAction(api.organizations.update);

  const submit = async () => {
    const problem = required(name, "a name");
    setNameError(problem ?? undefined);
    if (problem) return;
    const result = await save.run(org.id, { name: name.trim() });
    if (result.ok) {
      toast("Organisation name saved.");
      onSaved();
    }
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <TextField label="Name" value={name} onChange={setName} autoComplete="off" error={nameError ?? save.error?.fields.name} />
      <FormError error={save.error} known={["name"]} />
      <div>
        <Button type="submit" variant="outline" busy={save.busy} disabled={name.trim() === org.name}>
          Save name
        </Button>
      </div>
    </form>
  );
}

function OrganizationDetail({ org, reload }: { org: Organization; reload: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const { reloadOrganizations } = useScope();
  const [confirm, setConfirm] = useState<"suspend" | "resume" | "delete" | null>(null);
  // The API only deletes an organisation once its domains are gone.
  const domainCount = org.counts.domains;

  const changed = () => {
    reload();
    reloadOrganizations();
  };

  return (
    <>
      <PageHeader
        icon={Building2}
        title={org.name}
        badge={<OrganizationStatus suspended={org.suspended} />}
        back={{ href: "/organizations", label: "Organisations" }}
      />
      <div className="flex flex-col gap-6">
        <Card className="p-5">
          <DefinitionList
            items={[
              { term: "Domains", value: <span className="nums">{formatCount(org.counts.domains)}</span> },
              { term: "Mailboxes", value: <span className="nums">{formatCount(org.counts.mailboxes)}</span> },
              { term: "Short name", value: <span className="font-mono text-sm">{org.slug}</span> },
              { term: "Created", value: formatDate(org.createdAt) },
            ]}
          />
        </Card>

        <section aria-label="Domains in this organisation" className="flex flex-col gap-3">
          <h2 className="heading text-lg">Domains</h2>
          <DomainList organizationId={org.id} canAdd />
        </section>

        <Card>
          <CardHeader title="Name" description="Shown in the organisation switcher and to this organisation's administrators." />
          <RenameForm key={org.name} org={org} onSaved={changed} />
        </Card>

        <OrganizationAppPasswordSetting organizationId={org.id} />

        {/* encrypted-storage */}
        <OrganizationEncryptionSetting organizationId={org.id} organizationName={org.name} />

        {/* mail-rules */}
        <ForwardingCard organizationId={org.id} organizationName={org.name} canEdit />

        {/* multi-ip: owner only; renders nothing for anyone else. */}
        <SendsFromCard kind="organization" id={org.id} />

        <Card>
          <CardHeader title="Suspend or delete" />
          <div className="flex flex-col divide-y divide-line">
            <div className="flex flex-wrap items-center justify-between gap-4 p-5">
              <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
                {org.suspended
                  ? "This organisation is suspended: its domains do not receive or send mail and its mailboxes cannot sign in. Nothing has been deleted."
                  : "Suspending stops sign-in, sending and delivery for every domain in this organisation. Nothing is deleted and you can resume at any time."}
              </p>
              {org.suspended ? (
                <Button variant="outline" icon={Play} onClick={() => setConfirm("resume")}>
                  Resume organisation
                </Button>
              ) : (
                <Button variant="danger-outline" icon={Pause} onClick={() => setConfirm("suspend")}>
                  Suspend organisation
                </Button>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-4 p-5">
              <p className="prose-body min-w-0 flex-1 basis-64 text-sm text-muted">
                {domainCount > 0
                  ? `An organisation can only be deleted when it is empty. Delete its ${formatCount(domainCount)} domain${domainCount === 1 ? "" : "s"} first.`
                  : "This organisation has no domains, so it can be deleted. This cannot be undone."}
              </p>
              <Button variant="danger-outline" icon={Trash2} onClick={() => setConfirm("delete")} disabled={domainCount > 0}>
                Delete organisation
              </Button>
            </div>
          </div>
        </Card>
      </div>

      <ConfirmDialog
        open={confirm === "suspend"}
        onClose={() => setConfirm(null)}
        title="Suspend this organisation?"
        confirmLabel="Suspend organisation"
        onConfirm={async () => {
          await api.organizations.update(org.id, { suspended: true });
          toast(`${org.name} is suspended.`);
          changed();
        }}
      >
        Every domain in <strong>{org.name}</strong> will stop receiving and sending mail, and nobody with a mailbox in it will be able to
        sign in, until you resume it. Mail and settings are kept.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "resume"}
        onClose={() => setConfirm(null)}
        title="Resume this organisation?"
        confirmLabel="Resume organisation"
        danger={false}
        onConfirm={async () => {
          await api.organizations.update(org.id, { suspended: false });
          toast(`${org.name} is active again.`);
          changed();
        }}
      >
        The domains in <strong>{org.name}</strong> will receive and send mail again, and its mailboxes will be able to sign in.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "delete"}
        onClose={() => setConfirm(null)}
        title="Delete this organisation?"
        confirmLabel="Delete organisation"
        typeToConfirm={org.name}
        onConfirm={async () => {
          await api.organizations.remove(org.id);
          toast(`${org.name} was deleted.`);
          reloadOrganizations();
          router.replace("/organizations");
        }}
      >
        <strong>{org.name}</strong> will be permanently deleted. It has no domains or mailboxes. Administrators who only looked after
        this organisation will no longer have access to anything.
      </ConfirmDialog>
    </>
  );
}

export default function OrganizationPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const allowed = can(me.roles, "organizations");
  const org = useQuery(allowed ? `organization:${id}` : null, () => api.organizations.get(id));

  if (!allowed) {
    return (
      <>
        <PageHeader icon={Building2} title="Organisation" back={{ href: "/", label: "Overview" }} />
        <Card>
          <DeniedState what="Only the server owner can manage organisations." />
        </Card>
      </>
    );
  }
  return (
    <DetailView query={org} title="Organisation" icon={Building2} back={{ href: "/organizations", label: "Organisations" }}>
      {(data) => <OrganizationDetail org={data} reload={org.reload} />}
    </DetailView>
  );
}
