"use client";

import { Plus, X } from "lucide-react";
import type { AudienceTarget, CampaignEstimate } from "@/lib/api/campaign-sending-types";
import type { CampaignInput } from "@/lib/api/campaigns-types";
import { formatCount, plural } from "@/lib/format";
import { Button, IconButton, SelectField, TextField } from "../../ui";
import { useCampaignOptions } from "../common";
import { useSegmentOptions } from "../segments";

function TargetRow({
  target,
  onChange,
  onRemove,
  lists,
  index,
  mode,
}: {
  target: AudienceTarget;
  onChange: (target: AudienceTarget) => void;
  onRemove: () => void;
  lists: { id: string; name: string; subscribed: number }[];
  index: number;
  mode: "include" | "exclude";
}) {
  const segments = useSegmentOptions(target.listId || undefined);
  const word = mode === "include" ? "Also send to" : "Leave out";
  return (
    <div className="grid items-end gap-3 rounded-xl border border-line p-3 sm:grid-cols-[1fr_1fr_auto]">
      <SelectField
        label={`${word}: list ${index + 1}`}
        value={target.listId}
        onChange={(listId) => onChange({ listId, segmentId: null })}
        placeholder="Choose a list"
        options={lists.map((l) => ({ value: l.id, label: `${l.name} (${formatCount(l.subscribed)})` }))}
      />
      <SelectField
        label="Who on it"
        value={target.segmentId ?? ""}
        disabled={!target.listId}
        onChange={(segmentId) => onChange({ ...target, segmentId: segmentId || null })}
        options={[
          { value: "", label: mode === "include" ? "Everyone subscribed" : "Everyone on the list" },
          ...(segments.data?.items ?? []).map((s) => ({ value: s.id, label: `${s.name} (${formatCount(s.count)})` })),
        ]}
      />
      <IconButton icon={X} label={`Remove list ${index + 1}`} onClick={onRemove} className="mb-1" />
    </div>
  );
}

/** More lists or segments to send to, or to leave out. */
export function TargetsField({
  mode,
  value,
  onChange,
  organizationId,
  error,
}: {
  mode: "include" | "exclude";
  value: AudienceTarget[];
  onChange: (value: AudienceTarget[]) => void;
  organizationId: string;
  error?: string;
}) {
  const { lists } = useCampaignOptions(organizationId);
  const options = (lists.data?.items ?? []).map((l) => ({ id: l.id, name: l.name, subscribed: l.counts.subscribed }));
  return (
    <fieldset className="flex min-w-0 flex-col gap-2.5">
      <legend className="mb-1 block text-sm font-semibold">{mode === "include" ? "Also send to" : "Don't send to people in"}</legend>
      <p className="prose-body -mt-1 text-sm text-muted">
        {mode === "include"
          ? "More lists or segments. Someone on several of them still gets one message."
          : "Anyone on these lists (or in these segments) is left out, even if they unsubscribed from that list or are on the main list too."}
      </p>
      {value.map((t, i) => (
        <TargetRow
          key={i}
          index={i}
          mode={mode}
          target={t}
          lists={options}
          onChange={(next) => onChange(value.map((x, j) => (j === i ? next : x)))}
          onRemove={() => onChange(value.filter((_x, j) => j !== i))}
        />
      ))}
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      {value.length < 10 ? (
        <div>
          <Button variant="outline" size="sm" icon={Plus} onClick={() => onChange([...value, { listId: "", segmentId: null }])}>
            {mode === "include" ? "Add a list or segment" : "Add a list or segment to leave out"}
          </Button>
        </div>
      ) : null}
    </fieldset>
  );
}

export function FrequencyCapField({ value, onChange, error }: { value: CampaignInput; onChange: (patch: CampaignInput) => void; error?: string }) {
  const hours = value.frequencyCapHours ?? 0;
  return (
    <TextField
      label="Skip people who got a campaign or workflow email in the last"
      type="number"
      inputMode="numeric"
      min={0}
      max={2160}
      value={String(hours)}
      onChange={(text) => onChange({ frequencyCapHours: text.trim() === "" ? 0 : Number(text) })}
      suffix="hours"
      error={error}
      hint={
        hours > 0
          ? `Anyone who received another campaign, or any workflow email, from your organisation in the last ${hours} hours (${hours >= 48 ? `${Math.round(hours / 24)} days` : "about a day or less"}) is skipped. 0 turns this off.`
          : "Off. Enter a number of hours, such as 72 for three days, so nobody gets too much marketing mail."
      }
    />
  );
}

/** "X people would receive it", after de-duplication, exclusions and the frequency cap. */
export function AudienceCount({ estimate, dirty }: { estimate: CampaignEstimate | null; dirty: boolean }) {
  if (!estimate) return null;
  const r = estimate.recipients;
  return (
    <div className="rounded-xl border border-line bg-blush/50 px-4 py-3 text-sm" aria-live="polite">
      <p className="font-semibold">{plural(estimate.total, "person", "people")} would receive it now</p>
      <p className="mt-0.5 text-muted">
        {formatCount(r.matched)} on the chosen lists, each counted once
        {r.excluded ? `, ${formatCount(r.excluded)} left out by your exclusions` : ""}
        {r.capped ? `, ${formatCount(r.capped)} skipped by the frequency cap` : ""}. Suppressed, unsubscribed and bad addresses never count.
        {dirty ? " Save to update these numbers." : ""}
      </p>
    </div>
  );
}
