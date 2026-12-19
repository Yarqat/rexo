"use client";

import { useParams, useRouter } from "next/navigation";
import { ShieldCheck, UsersRound } from "lucide-react";
import { useState } from "react";
import { GroupDetailView } from "@/components/sharing/groups";
import { DetailView } from "@/components/states";
import { useToast } from "@/components/toast";
import { Badge, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import type { GroupDetail } from "@/lib/api/types";
import { useQuery } from "@/lib/hooks";

const BACK = { href: "/groups", label: "Groups" };

export default function GroupPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const groupId = params.id;
  const query = useQuery(`group:${groupId}`, () => api.groups.get(groupId));
  // The answer to a change, shown until the next load replaces it.
  const [saved, setSaved] = useState<GroupDetail | null>(null);
  const current = saved && query.data && saved.updatedAt >= query.data.updatedAt ? saved : query.data;

  return (
    <DetailView query={query} title="Group" icon={UsersRound} back={BACK}>
      {() =>
        current ? (
          <>
            <PageHeader
              icon={UsersRound}
              tone="sun"
              title={current.address}
              description={current.name || undefined}
              badge={
                current.moderated ? (
                  <Badge tone="violet" icon={ShieldCheck}>
                    Moderated
                  </Badge>
                ) : null
              }
              back={BACK}
            />
            <GroupDetailView
              group={current}
              onSaved={(group) => setSaved(group)}
              onDeleted={() => {
                toast(`${current.address} was deleted.`);
                router.push(BACK.href);
              }}
            />
          </>
        ) : null
      }
    </DetailView>
  );
}
