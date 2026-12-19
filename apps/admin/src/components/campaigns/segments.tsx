"use client";

import { Info, ListFilter, Pencil, Plus, Trash2, Users, X } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { CampaignList, Segment, SegmentCondition, SegmentField, SegmentRule } from "@/lib/api/campaigns-types";
import {
  CHECK_OPTIONS,
  FIELD_OPTIONS,
  OPS,
  SOURCE_OPTIONS,
  defaultCondition,
  describeRule,
  isEngagement,
  segmentProblem,
  valueKind,
  withOp,
} from "@/lib/campaign-segments";
import { formatCount, plural } from "@/lib/format";
import { useAction, useDebounced, useQuery } from "@/lib/hooks";
import { ConfirmDialog } from "../dialog";
import { EmptyState, QueryView } from "../states";
import { useToast } from "../toast";
import { Badge, Button, Card, CardHeader, FormError, IconButton, LinkButton, Notice, SelectField, TextField, cx } from "../ui";
import { AddToWorkflowButton } from "./workflows/add-people";

/** Campaigns of an organisation that have gone out, for "Activity in a campaign" and for naming them in descriptions. */
function useSentCampaigns(organizationId: string) {
  const query = useQuery(`segment-campaigns:${organizationId}`, () => api.campaigns.campaigns.list({ organizationId, pageSize: 100 }));
  const items = (query.data?.items ?? []).filter((c) => c.status !== "draft" && c.status !== "scheduled");
  return { options: items.map((c) => ({ value: c.id, label: c.name })), names: Object.fromEntries(items.map((c) => [c.id, c.name])) as Record<string, string> };
}

/** A list's segments, for the campaign editor's picker. */
export function useSegmentOptions(listId: string | undefined) {
  return useQuery(listId ? `segment-options:${listId}` : null, () => api.campaigns.lists.segments(listId as string));
}

/** "Send to": everyone on the list, or one of its segments, with how many people that is now. */
export function SegmentPicker({
  listId,
  value,
  onChange,
  segments,
  everyone,
  error,
}: {
  listId: string | undefined;
  value: string | null | undefined;
  onChange: (segmentId: string | null) => void;
  segments: Segment[] | undefined;
  /** Subscribed people on the list. */
  everyone: number | undefined;
  error?: string;
}) {
  const chosen = segments?.find((s) => s.id === value);
  const hint = !listId ? (
    "Choose a list first."
  ) : chosen ? (
    <>
      {plural(chosen.count, "person matches", "people match")} now: {describeRule(chosen.match, chosen.conditions)}. Recipients are fixed when sending starts.
    </>
  ) : (
    <>
      Everyone subscribed{everyone !== undefined ? ` (${formatCount(everyone)})` : ""}, except suppressed addresses and addresses checked as bad.{" "}
      {segments && segments.length === 0 ? "Add segments on the list's Segments tab to send to part of it." : null}
    </>
  );
  return (
    <div className="flex flex-col gap-1.5">
      <SelectField
        label="Send to"
        value={value ?? ""}
        disabled={!listId}
        onChange={(segmentId) => onChange(segmentId || null)}
        options={[
          { value: "", label: everyone !== undefined ? `Everyone on the list (${formatCount(everyone)})` : "Everyone on the list" },
          ...(segments ?? []).map((s) => ({ value: s.id, label: `${s.name} (${formatCount(s.count)})` })),
        ]}
        hint={hint}
        error={error}
      />
      {listId ? (
        <div>
          <LinkButton href={`/campaigns/lists/${listId}`} variant="ghost" size="sm" className="-ml-3.5" icon={ListFilter}>
            Manage segments
          </LinkButton>
        </div>
      ) : null}
    </div>
  );
}

// --- the condition builder -----------------------------------------------------

/** Grid columns by how many controls a condition shows. */
const COLUMNS: Record<number, string> = { 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-2 lg:grid-cols-4" };

function ConditionRow({
  condition,
  index,
  fieldKeys,
  campaigns,
  onChange,
  onRemove,
}: {
  condition: SegmentCondition;
  index: number;
  fieldKeys: string[];
  campaigns: { value: string; label: string }[];
  onChange: (c: SegmentCondition) => void;
  onRemove: () => void;
}) {
  const kind = valueKind(condition);
  const keyOptions = [...new Set([...fieldKeys, ...(condition.key ? [condition.key] : [])])].map((k) => ({ value: k, label: k }));
  const value = condition.value ?? "";
  const setValue = (v: string) => onChange({ ...condition, value: v });
  return (
    <li className="rounded-xl border border-line p-3 sm:p-4">
      <div className="flex items-start gap-2">
        <p className="label mt-1 text-[0.6875rem] text-muted">Condition {index + 1}</p>
        <IconButton icon={X} label={`Remove condition ${index + 1}`} className="-mr-1 -mt-1 ml-auto size-8" onClick={onRemove} />
      </div>
      <div className={cx("mt-1 grid gap-3", COLUMNS[2 + (condition.field === "field" ? 1 : 0) + (kind === "none" ? 0 : 1)])}>
        <SelectField
          label="Looks at"
          value={condition.field}
          onChange={(field) => onChange(defaultCondition(field as SegmentField, fieldKeys))}
          options={FIELD_OPTIONS.map((f) => ({ value: f.value, label: f.label }))}
        />
        {condition.field === "field" ? (
          keyOptions.length > 0 ? (
            <SelectField label="Merge field" value={condition.key ?? ""} onChange={(key) => onChange({ ...condition, key })} placeholder="Choose a field" options={keyOptions} />
          ) : (
            <TextField label="Merge field" value={condition.key ?? ""} onChange={(key) => onChange({ ...condition, key })} placeholder="company" autoCapitalize="none" spellCheck={false} />
          )
        ) : null}
        <SelectField label="Comparison" value={condition.op} onChange={(op) => onChange(withOp(condition, op))} options={OPS[condition.field]} />
        {kind === "text" ? (
          <TextField
            label="Value"
            value={value}
            onChange={setValue}
            placeholder={condition.field === "domain" ? "example.com" : condition.field === "email" ? "@example.com" : ""}
            autoCapitalize="none"
            spellCheck={false}
          />
        ) : null}
        {kind === "date" ? <TextField label="Date (UTC)" type="date" value={value} onChange={setValue} /> : null}
        {kind === "days" ? <TextField label="Days" type="number" inputMode="numeric" min={1} max={3650} value={value} onChange={setValue} suffix="days" /> : null}
        {kind === "campaigns" ? (
          <TextField label="Campaigns" type="number" inputMode="numeric" min={1} max={50} value={value} onChange={setValue} suffix="campaigns" />
        ) : null}
        {kind === "source" ? <SelectField label="Value" value={value} onChange={setValue} options={SOURCE_OPTIONS} /> : null}
        {kind === "check" ? <SelectField label="Value" value={value} onChange={setValue} options={CHECK_OPTIONS} /> : null}
        {kind === "tag" ? <TextField label="Tag" value={value} onChange={setValue} placeholder="customer" maxLength={50} spellCheck={false} /> : null}
        {kind === "campaign" ? (
          <SelectField
            label="Campaign"
            value={value}
            onChange={setValue}
            placeholder={campaigns.length ? "Choose a campaign" : "No campaigns sent yet"}
            options={campaigns}
          />
        ) : null}
      </div>
    </li>
  );
}

function SegmentEditor({ list, segment, onDone, onCancel }: { list: CampaignList; segment: Segment | null; onDone: () => void; onCancel: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(segment?.name ?? "");
  const [match, setMatch] = useState<"all" | "any">(segment?.match ?? "all");
  const [conditions, setConditions] = useState<SegmentCondition[]>(segment?.conditions ?? [defaultCondition("domain")]);
  const [errors, setErrors] = useState<{ name?: string; conditions?: string }>({});
  const fields = useQuery(`list-fields:${list.id}`, () => api.campaigns.lists.fields(list.id));
  const fieldKeys = fields.data?.fields ?? [];
  const sent = useSentCampaigns(list.organizationId);
  const save = useAction((rule: SegmentRule & { name: string }) =>
    segment ? api.campaigns.segments.update(segment.id, rule) : api.campaigns.lists.createSegment(list.id, rule),
  );

  const unfinished = segmentProblem("x", conditions).conditions;
  const rule = useDebounced(JSON.stringify({ match, conditions }), 400);
  const live = useQuery(unfinished ? null : `segment-count:${list.id}:${rule}`, () => api.campaigns.lists.countSegment(list.id, JSON.parse(rule) as SegmentRule));
  const engagement = conditions.some((c) => isEngagement(c.field));

  return (
    <Card>
      <CardHeader title={segment ? `Edit ${segment.name}` : "New segment"} description="People must be subscribed to count. Suppressed addresses and addresses checked as bad never count." />
      <form
        noValidate
        className="flex flex-col gap-5 p-5"
        onSubmit={async (event) => {
          event.preventDefault();
          const found = segmentProblem(name, conditions);
          setErrors(found);
          if (found.name || found.conditions) return;
          const result = await save.run({ name: name.trim(), match, conditions });
          if (result.ok) {
            toast(segment ? "The segment was saved." : "The segment was created.");
            onDone();
          }
        }}
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField label="Name" value={name} onChange={setName} error={errors.name ?? save.error?.fields.name} placeholder="Customers on Gmail" />
          <SelectField
            label="People must match"
            value={match}
            onChange={(m) => setMatch(m as "all" | "any")}
            options={[
              { value: "all", label: "All of the conditions" },
              { value: "any", label: "Any of the conditions" },
            ]}
          />
        </div>
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col gap-3">
            {conditions.map((c, index) => (
              <ConditionRow
                key={index}
                condition={c}
                index={index}
                fieldKeys={fieldKeys}
                campaigns={sent.options}
                onChange={(next) => setConditions(conditions.map((x, i) => (i === index ? next : x)))}
                onRemove={() => setConditions(conditions.filter((_x, i) => i !== index))}
              />
            ))}
          </ul>
          {errors.conditions || save.error?.fields.conditions ? (
            <p className="text-sm text-danger" role="alert">
              {errors.conditions ?? save.error?.fields.conditions}
            </p>
          ) : null}
          <div>
            <Button variant="outline" size="sm" icon={Plus} disabled={conditions.length >= 20} onClick={() => setConditions([...conditions, defaultCondition("email")])}>
              Add a condition
            </Button>
          </div>
        </div>
        {engagement ? (
          <Notice tone="sky" icon={Info} title="Engagement uses what earlier campaigns measured">
            Clicks count only for campaigns sent with click counting on, and opens only with open estimates on. Opens are always an estimate:
            many mail apps block the image that counts them, or load it on their own. “No opens or clicks” only includes people who were sent
            at least that many campaigns with tracking on.
          </Notice>
        ) : null}
        <div className="flex items-center gap-3 rounded-xl border border-line bg-blush/40 px-4 py-3" aria-live="polite">
          <Users className="size-5 shrink-0 text-brand-text" aria-hidden />
          <p className="text-sm">
            {unfinished ? (
              <span className="text-muted">Finish the conditions to see how many people match.</span>
            ) : live.error ? (
              <span className="text-muted">{live.error.fields.conditions ?? live.error.message}</span>
            ) : live.data ? (
              <>
                <strong className="tabular-nums">{plural(live.data.count, "person matches", "people match")}</strong>
                <span className="text-muted"> of {formatCount(live.data.total)} on this list who can get campaigns.</span>
              </>
            ) : (
              <span className="text-muted">Counting…</span>
            )}
          </p>
        </div>
        <FormError error={save.error} known={["name", "match", "conditions"]} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" busy={save.busy}>
            {segment ? "Save segment" : "Create segment"}
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

// --- the list's Segments tab ----------------------------------------------------

export function SegmentsTab({ list }: { list: CampaignList }) {
  const toast = useToast();
  const segments = useQuery(`list-segments:${list.id}`, () => api.campaigns.lists.segments(list.id));
  const sent = useSentCampaigns(list.organizationId);
  const [editing, setEditing] = useState<Segment | "new" | null>(null);
  const [deleting, setDeleting] = useState<Segment | null>(null);

  if (editing) {
    return (
      <SegmentEditor
        key={editing === "new" ? "new" : editing.id}
        list={list}
        segment={editing === "new" ? null : editing}
        onCancel={() => setEditing(null)}
        onDone={() => {
          setEditing(null);
          segments.reload();
        }}
      />
    );
  }

  return (
    <Card>
      <CardHeader
        title="Segments"
        description="Saved parts of this list, such as people on Gmail or everyone who joined this year. A campaign can go to one segment instead of the whole list."
        actions={
          <Button icon={Plus} onClick={() => setEditing("new")}>
            New segment
          </Button>
        }
      />
      <div className="p-5">
        <QueryView query={segments} compact>
          {(data) =>
            data.items.length === 0 ? (
              <EmptyState icon={ListFilter} title="No segments yet" compact action={<Button icon={Plus} onClick={() => setEditing("new")}>Create a segment</Button>}>
                Pick people by their address, name, merge fields, when and how they joined, their address check, or whether they opened or
                clicked earlier campaigns.
              </EmptyState>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {data.items.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-3 py-3.5 first:pt-0 last:pb-0">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2 font-semibold">
                        {s.name}
                        {s.activeCampaigns > 0 ? <Badge tone="brand">{plural(s.activeCampaigns, "campaign")} waiting or sending</Badge> : null}
                      </p>
                      <p className="mt-0.5 text-sm text-muted">{describeRule(s.match, s.conditions, sent.names)}</p>
                    </div>
                    <p className="shrink-0 text-sm tabular-nums">{plural(s.count, "person", "people")}</p>
                    <div className="flex shrink-0">
                      <AddToWorkflowButton listId={list.id} target={{ segmentId: s.id }} who={s.name} />
                      <IconButton icon={Pencil} label={`Edit ${s.name}`} onClick={() => setEditing(s)} />
                      <IconButton icon={Trash2} tone="danger" label={`Delete ${s.name}`} onClick={() => setDeleting(s)} />
                    </div>
                  </li>
                ))}
              </ul>
            )
          }
        </QueryView>
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={`Delete ${deleting?.name ?? "this segment"}?`}
        confirmLabel="Delete segment"
        onConfirm={async () => {
          if (!deleting) return;
          await api.campaigns.segments.remove(deleting.id);
          toast(`${deleting.name} was deleted.`);
          segments.reload();
        }}
      >
        Nobody is removed from the list. Draft campaigns that use this segment go back to everyone on the list. Reports of sent campaigns keep
        its name. A segment used by a scheduled, sending or paused campaign cannot be deleted.
      </ConfirmDialog>
    </Card>
  );
}
