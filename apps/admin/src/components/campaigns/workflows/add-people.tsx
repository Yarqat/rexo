"use client";

import { Workflow } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { AddPeopleInput } from "@/lib/api/workflows-types";
import { plural } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { FormDialog } from "../../dialog";
import { useToast } from "../../toast";
import { FormError, IconButton, LinkButton, SelectField } from "../../ui";

/**
 * "Add these people to a workflow": a subscriber or a segment of a list
 * goes into one of the workflows of that list that is on or paused.
 */
export function AddToWorkflowButton({ listId, target, who }: { listId: string; target: AddPeopleInput; who: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton icon={Workflow} label={`Add ${who} to a workflow`} onClick={() => setOpen(true)} />
      {open ? <AddToWorkflowDialog listId={listId} target={target} who={who} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function AddToWorkflowDialog({ listId, target, who, onClose }: { listId: string; target: AddPeopleInput; who: string; onClose: () => void }) {
  const toast = useToast();
  const workflows = useQuery(`workflow-options:${listId}`, () => api.workflows.list({ pageSize: 100 }));
  const usable = (workflows.data?.items ?? []).filter((w) => w.listId === listId && w.status !== "draft");
  const [chosen, setChosen] = useState("");
  const [error, setError] = useState<string | undefined>();
  const add = useAction(api.workflows.addPeople);
  return (
    <FormDialog
      open
      onClose={onClose}
      title="Add these people to a workflow"
      submitLabel="Add to workflow"
      busy={add.busy}
      onSubmit={async () => {
        if (!chosen) {
          setError("Choose a workflow.");
          return;
        }
        setError(undefined);
        const result = await add.run(chosen, target);
        if (result.ok) {
          const { added, skipped } = result.value;
          toast(
            `${plural(added, "person", "people")} added.${skipped ? ` ${plural(skipped, "person was", "people were")} left out: already in it, not subscribed or suppressed.` : ""}`,
          );
          onClose();
        }
      }}
    >
      <p className="text-sm text-muted">
        {target.segmentId ? `Everyone subscribed in the segment ${who}` : who} starts the workflow from its first step, as if its trigger had
        happened. Only workflows of this list that are on or paused are shown.
      </p>
      {workflows.data && usable.length === 0 ? (
        <div className="flex flex-col items-start gap-2 text-sm">
          <p>No workflow of this list is on yet.</p>
          <LinkButton href="/campaigns/workflows" variant="outline" size="sm">
            Go to workflows
          </LinkButton>
        </div>
      ) : (
        <SelectField
          label="Workflow"
          value={chosen}
          onChange={setChosen}
          placeholder={workflows.loading ? "Loading workflows" : "Choose a workflow"}
          options={usable.map((w) => ({ value: w.id, label: `${w.name}${w.status === "paused" ? " (paused)" : ""}` }))}
          error={error}
        />
      )}
      <FormError error={add.error ?? workflows.error} />
    </FormDialog>
  );
}
