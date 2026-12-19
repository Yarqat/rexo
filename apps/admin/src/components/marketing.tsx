"use client";

import { Megaphone, Power } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useAuth, useMe } from "@/components/auth";
import { ConfirmDialog } from "@/components/dialog";
import { EmptyState, QueryView } from "@/components/states";
import { useToast } from "@/components/toast";
import { Button, Card, CardHeader, DefinitionList, PageHeader, Switch } from "@/components/ui";
import { api } from "@/lib/api";
import type { CampaignsSetting } from "@/lib/api/system";
import { formatDateTime } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { keptSummary, switchedMessage } from "@/lib/marketing";
import { isOwner } from "@/lib/permissions";

const SOURCE_LABEL: Record<CampaignsSetting["source"], string> = {
  "existing-server": "Kept on when this server was updated",
  "existing-data": "Kept on because campaign data was already here",
  installer: "Chosen during installation",
  default: "On by default",
  owner: "Changed in the admin panel",
};

/**
 * Server settings: newsletters and marketing email on or off. Owner only.
 * Off deletes nothing; it closes the campaign pages and stops campaign mail.
 */
export function MarketingSwitchCard() {
  const toast = useToast();
  const { refresh } = useAuth();
  const setting = useQuery("system-campaigns", () => api.system.campaigns());
  const save = useAction((enabled: boolean) => api.system.saveCampaigns(enabled));
  const [confirmOff, setConfirmOff] = useState(false);

  const apply = async (enabled: boolean) => {
    const result = await save.run(enabled);
    if (!result.ok) {
      toast(result.error.message, "error");
      return;
    }
    toast(switchedMessage(enabled));
    setting.reload();
    // The menu, search and campaign pages follow /auth/me.
    await refresh();
  };

  return (
    <Card>
      <CardHeader
        title="Newsletters and marketing email"
        description="Lists, segments, campaigns, workflows, sending domains, IP pools for campaigns, address checking and campaign reports. Everyday mail does not need any of it."
      />
      <QueryView query={setting}>
        {(data) => {
          const kept = keptSummary(data.kept);
          return (
            <div className="flex flex-col gap-4 px-5 pb-5 pt-4 sm:px-6">
              <Switch
                label="Send newsletters and marketing email from this server"
                description={
                  data.enabled
                    ? "Campaigns appear in the menu for everyone with access to them."
                    : "Campaigns are hidden, no campaign mail is sent and campaign access cannot sign in. Unsubscribe links and web versions in mail already sent keep working."
                }
                checked={data.enabled}
                busy={save.busy}
                onChange={(enabled) => {
                  if (enabled) void apply(true);
                  else setConfirmOff(true);
                }}
              />
              <DefinitionList
                items={[
                  { term: "Stored", value: kept ?? "No campaign data yet" },
                  {
                    term: "Last change",
                    value: data.changedAt ? `${formatDateTime(data.changedAt)}${data.changedBy ? ` by ${data.changedBy}` : ""}` : SOURCE_LABEL[data.source],
                  },
                ]}
              />
              <ConfirmDialog
                open={confirmOff}
                onClose={() => setConfirmOff(false)}
                danger={false}
                title="Turn off marketing?"
                confirmLabel="Turn off"
                onConfirm={async () => {
                  const saved = await api.system.saveCampaigns(false);
                  toast(switchedMessage(saved.enabled));
                  setting.reload();
                  await refresh();
                }}
              >
                <p>
                  Campaigns leave the menu, scheduled campaigns and workflows wait, and no campaign mail is sent. People with campaign access only cannot sign
                  in.
                </p>
                <p className="mt-2">
                  Nothing is deleted{kept ? ` (${kept} stay as they are)` : ""}. Unsubscribe links and web versions in mail already sent keep working. Turn it on
                  again at any time to carry on where you left off.
                </p>
              </ConfirmDialog>
            </div>
          );
        }}
      </QueryView>
    </Card>
  );
}

/**
 * What a campaign page shows while marketing is off: a calm explanation and,
 * for the server owner, a way to turn it back on.
 */
export function MarketingOff() {
  const me = useMe();
  const { refresh } = useAuth();
  const toast = useToast();
  const owner = isOwner(me.roles);
  const turnOn = useAction(() => api.system.saveCampaigns(true));

  return (
    <>
      <PageHeader icon={Megaphone} tone="sky" title="Campaigns" />
      <Card>
        <EmptyState
          icon={Megaphone}
          tone="sky"
          title="Marketing is turned off on this server"
          action={
            owner ? (
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button
                  icon={Power}
                  busy={turnOn.busy}
                  onClick={async () => {
                    const result = await turnOn.run();
                    if (!result.ok) {
                      toast(result.error.message, "error");
                      return;
                    }
                    toast(switchedMessage(true));
                    await refresh();
                  }}
                >
                  Turn on marketing
                </Button>
                <Link href="/settings" className="px-3 text-sm font-semibold text-brand-text hover:underline">
                  Server settings
                </Link>
              </div>
            ) : undefined
          }
        >
          {owner
            ? "Lists, campaigns, workflows and sending domains are kept just as they were. Turn marketing on to use them again; you can turn it off later under Server settings."
            : "Lists, campaigns, workflows and sending domains are kept just as they were. The server owner can turn marketing back on under Server settings."}
        </EmptyState>
      </Card>
    </>
  );
}
