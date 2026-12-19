"use client";

import { UsersRound } from "lucide-react";
import { useScope } from "@/components/shell";
import { GroupsPanel } from "@/components/sharing/groups";
import { PageHeader } from "@/components/ui";

export default function GroupsPage() {
  const { organizationId } = useScope();
  return (
    <>
      <PageHeader
        icon={UsersRound}
        tone="sun"
        title="Groups"
        description="Addresses such as team@ that pass each message on to all of their members. Choose who may send to each group, and have a moderator approve messages if you want."
      />
      <GroupsPanel key={organizationId} />
    </>
  );
}
