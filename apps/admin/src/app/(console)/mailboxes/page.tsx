"use client";

import { Inbox } from "lucide-react";
import { useMe } from "@/components/auth";
import { OrganizationAppPasswordSetting } from "@/components/identity/org-identity";
import { MailboxesPanel } from "@/components/mailboxes";
import { useScope } from "@/components/shell";
import { PageHeader } from "@/components/ui";
import { isOwner } from "@/lib/permissions";

export default function MailboxesPage() {
  const { organizationId, orgName } = useScope();
  const me = useMe();
  // identity: the organisation's mail-app sign-in rule, for whoever may change it.
  const adminOf = me.roles.filter((grant) => grant.role === "org_admin" && grant.organizationId).map((grant) => grant.organizationId as string);
  const settingOrg = organizationId || (adminOf.length === 1 && !isOwner(me.roles) ? adminOf[0] : "");
  const canSet = settingOrg !== "" && (isOwner(me.roles) || adminOf.includes(settingOrg));
  return (
    <>
      <PageHeader
        icon={Inbox}
        tone="violet"
        title="Mailboxes"
        description="Every email address with its own inbox, password and storage. Open one to change its details, block it, or reset its password."
      />
      {/* Switching organisation starts the list again from page one. */}
      <MailboxesPanel key={organizationId} />
      {canSet && settingOrg ? (
        <div className="mt-6">
          <OrganizationAppPasswordSetting key={settingOrg} organizationId={settingOrg} organizationName={orgName(settingOrg)} />
        </div>
      ) : null}
    </>
  );
}
