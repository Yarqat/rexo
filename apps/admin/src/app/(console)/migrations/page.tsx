"use client";

import { FileUp, MailPlus, Plus, RotateCw, Settings2 } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { BulkMigrationDialog, SelfServiceDialog } from "@/components/migrations/bulk-and-settings";
import { CutoverChecklist, MigrationList } from "@/components/migrations/migration-list";
import { NewMigrationDialog } from "@/components/migrations/new-migration";
import { DeniedState } from "@/components/states";
import { Button, Card, PageHeader } from "@/components/ui";
import { mbApi } from "@/lib/api/migration-backup";
import { useInterval, useListControls, useQuery } from "@/lib/hooks";
import { isActive } from "@/lib/migration-backup";
import { can } from "@/lib/permissions";

export default function MigrationsPage() {
  const me = useMe();
  const allowed = can(me.roles, "mail");
  const managesOrgs = me.roles.some((r) => r.role === "owner" || r.role === "org_admin");
  const controls = useListControls();
  const [dialog, setDialog] = useState<"new" | "bulk" | "settings" | null>(null);
  // A new key per opening, so each dialog starts empty.
  const [openCount, setOpenCount] = useState(0);
  const open = (which: "new" | "bulk" | "settings") => {
    setOpenCount((n) => n + 1);
    setDialog(which);
  };

  const providers = useQuery(allowed ? "migration-providers" : null, () => mbApi.migrations.providers());
  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined };
  const list = useQuery(allowed ? `migrations:${JSON.stringify(params)}` : null, () => mbApi.migrations.list(params));
  const anyActive = Boolean(list.data?.items.some((m) => isActive(m.status)));
  // Follow running copies without the person reloading.
  useInterval(list.reload, 5000, anyActive);

  return (
    <>
      <PageHeader
        icon={MailPlus}
        tone="mint"
        title="Move mail in"
        description="Copy mailboxes from another provider into Rexo. The old mailboxes are only read: nothing there is changed or deleted. Copy again at any time to catch up, until your domain points here."
        actions={
          allowed ? (
            <>
              <Button variant="outline" icon={RotateCw} busy={list.refreshing} onClick={list.reload}>
                Refresh
              </Button>
              {managesOrgs ? (
                <Button variant="outline" icon={Settings2} onClick={() => open("settings")}>
                  Webmail
                </Button>
              ) : null}
              <Button variant="outline" icon={FileUp} disabled={!providers.data} onClick={() => open("bulk")}>
                From a file
              </Button>
              <Button icon={Plus} disabled={!providers.data} onClick={() => open("new")}>
                Move a mailbox
              </Button>
            </>
          ) : undefined
        }
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Your account does not manage any mailboxes." />
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          <MigrationList query={list} controls={controls} onStart={() => open("new")} />
          <CutoverChecklist />
        </div>
      )}
      {providers.data ? (
        <>
          <NewMigrationDialog key={`new-${openCount}`} open={dialog === "new"} onClose={() => setDialog(null)} providers={providers.data} onCreated={list.reload} />
          <BulkMigrationDialog key={`bulk-${openCount}`} open={dialog === "bulk"} onClose={() => setDialog(null)} providers={providers.data} onCreated={list.reload} />
        </>
      ) : null}
      <SelfServiceDialog open={dialog === "settings"} onClose={() => setDialog(null)} />
    </>
  );
}
