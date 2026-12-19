"use client";

import { CircleAlert, CircleCheck, Layers, LoaderCircle, Pencil, Plus, Send, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ConfirmDialog, FormDialog } from "@/components/dialog";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, CardHeader, IconButton, Notice, Spinner, Switch, TextField, type Tone, cx } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import type { ApiError } from "@/lib/api/client";
import type { AssignmentRow, CampaignPoolRow, IpPool, NetworkApply, ServerIp } from "@/lib/api/network";
import { formatDateTime } from "@/lib/format";
import { APPLY_LABEL, applyInProgress, pickupHint, sendsFromLabel } from "@/lib/network";
import { WarnError } from "./sends-from";

const APPLY_TONE: Record<NetworkApply["state"], Tone> = { idle: "neutral", requested: "sky", running: "sky", succeeded: "pass", failed: "warn" };

function LogTail({ lines }: { lines: string[] }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines]);
  if (lines.length === 0) return null;
  return (
    <details className="group">
      <summary className="cursor-pointer text-sm font-semibold text-muted hover:text-ink">Output from the server ({lines.length} lines)</summary>
      <pre ref={ref} tabIndex={0} className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-blush p-4 font-mono text-[0.8125rem] leading-relaxed">
        {lines.join("\n")}
      </pre>
    </details>
  );
}

/** Whether the mail server uses what is set here, and the button that applies it. */
export function ApplyCard({ apply, onApply, busy, error }: { apply: NetworkApply; onApply: () => void; busy: boolean; error?: ApiError }) {
  const [confirm, setConfirm] = useState(false);
  const moving = applyInProgress(apply.state);
  return (
    <Card>
      <CardHeader
        title="Apply to the mail server"
        description="Changes here are saved at once, but the mail server only uses them after they are applied: Postfix gets one network and transport per address and restarts for a few seconds. Mail is never lost; other servers retry."
        actions={
          <Button icon={Send} busy={busy} disabled={moving || !apply.available} onClick={() => setConfirm(true)}>
            Apply changes
          </Button>
        }
      />
      <div className="flex flex-col gap-4 p-5" aria-live="polite">
        <div className="flex flex-wrap items-center gap-3">
          <Badge
            tone={APPLY_TONE[apply.state]}
            icon={moving ? LoaderCircle : apply.state === "succeeded" ? CircleCheck : apply.state === "failed" ? CircleAlert : undefined}
            className={moving ? "[&_svg]:animate-spin" : undefined}
          >
            {apply.kind === "detect" && moving ? "Looking for addresses" : APPLY_LABEL[apply.state]}
          </Badge>
          {apply.changesWaiting && !moving ? <Badge tone="warn">Changes waiting</Badge> : null}
          {apply.finishedAt && !moving ? <span className="text-sm text-muted">Last run {formatDateTime(apply.finishedAt)}</span> : null}
        </div>
        {!apply.available ? (
          <Notice tone="warn" icon={CircleAlert} title="This server cannot apply settings from the admin panel yet">
            Run <code className="font-mono">sudo rexo update</code> once (it adds the host side), or apply by hand with <code className="font-mono">sudo rexo ips apply</code>.
          </Notice>
        ) : null}
        {apply.state === "requested" ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Spinner /> Waiting for the server to start. {pickupHint(apply.mode)}
          </p>
        ) : null}
        {apply.state === "running" ? <p className="text-sm text-muted">{apply.message ?? "Applying."}</p> : null}
        {apply.state === "succeeded" || apply.state === "failed" ? (
          <Notice tone={apply.state === "succeeded" ? "pass" : "warn"} icon={apply.state === "succeeded" ? CircleCheck : CircleAlert} title={apply.state === "succeeded" ? "The mail server uses the settings below" : "The settings were not applied"}>
            {apply.message}
          </Notice>
        ) : null}
        {apply.changesWaiting && !moving && apply.state !== "failed" ? (
          <p className="text-sm text-muted">Some changes are not in use yet. Press Apply changes when you are done editing.</p>
        ) : null}
        <WarnError error={error} />
        <LogTail lines={apply.log} />
      </div>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        danger={false}
        title="Apply the IP address settings?"
        confirmLabel="Apply"
        onConfirm={async () => {
          onApply();
        }}
      >
        The server creates a network for each sending address, sets up Postfix and restarts it and Dovecot. Mail is paused for a few seconds; nothing is lost. If
        the new settings do not start, the previous ones are put back.
      </ConfirmDialog>
    </Card>
  );
}

function PoolDialog({ pool, ips, onClose, onSaved }: { pool: IpPool | null; ips: ServerIp[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const usable = ips.filter((ip) => ip.family === 4 && ip.purpose !== "general");
  const [name, setName] = useState(pool?.name ?? "");
  const [rotate, setRotate] = useState(pool?.rotate ?? true);
  const [chosen, setChosen] = useState<string[]>(pool?.ipIds ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | undefined>();
  return (
    <FormDialog
      open
      onClose={onClose}
      busy={busy}
      title={pool ? `Edit ${pool.name}` : "New IP pool"}
      submitLabel={pool ? "Save" : "Create pool"}
      onSubmit={async () => {
        setBusy(true);
        setError(undefined);
        try {
          const input = { name: name.trim(), rotate, ipIds: chosen };
          if (pool) await api.network.updatePool(pool.id, input);
          else await api.network.createPool(input);
          toast(pool ? "The pool was saved." : "The pool was created. Choose it in a campaign's Delivery section.");
          onSaved();
          onClose();
        } catch (caught) {
          setError(toApiError(caught));
        } finally {
          setBusy(false);
        }
      }}
    >
      <TextField label="Name" value={name} onChange={setName} placeholder="Newsletters" />
      <fieldset className="min-w-0">
        <legend className="mb-1.5 text-sm font-semibold">Addresses</legend>
        {usable.length === 0 ? (
          <p className="prose-body text-sm text-muted">No address may send campaigns yet. Edit an address and set its purpose to Campaigns or Both.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {usable.map((ip) => (
              <li key={ip.id}>
                <label className="flex items-center gap-3 rounded-xl border border-line px-3.5 py-2.5 text-sm hover:border-line-strong">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--brand)]"
                    checked={chosen.includes(ip.id)}
                    onChange={(event) => setChosen((c) => (event.target.checked ? [...c, ip.id] : c.filter((x) => x !== ip.id)))}
                  />
                  <span className="font-mono">{ip.address}</span>
                  {ip.label ? <span className="text-muted">{ip.label}</span> : null}
                  {!ip.enabled ? <Badge tone="neutral">Off</Badge> : null}
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
      <Switch
        label="Take turns"
        description="Each message goes from the next address in the pool. Off: always the first one that is on, the others as standby."
        checked={rotate}
        onChange={setRotate}
      />
      <WarnError error={error} />
    </FormDialog>
  );
}

export function PoolsCard({ pools, ips, onChanged }: { pools: IpPool[]; ips: ServerIp[]; onChanged: () => void }) {
  const toast = useToast();
  const [editing, setEditing] = useState<IpPool | "new" | null>(null);
  const [removing, setRemoving] = useState<IpPool | null>(null);
  const byId = new Map(ips.map((ip) => [ip.id, ip]));
  return (
    <Card>
      <div id="pools" />
      <CardHeader
        title="IP pools for campaigns"
        description="A campaign with a pool sends from the pool's addresses instead of its domain's. Keeps campaign reputation apart from everyday mail."
        actions={
          <Button variant="outline" size="sm" icon={Plus} onClick={() => setEditing("new")}>
            New pool
          </Button>
        }
      />
      {pools.length === 0 ? (
        <p className="px-5 py-6 text-sm text-muted">No pools yet.</p>
      ) : (
        <ul className="divide-y divide-line">
          {pools.map((pool) => (
            <li key={pool.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-semibold">
                  <Layers className="size-4 text-muted" aria-hidden />
                  {pool.name}
                  <Badge tone={pool.rotate ? "sky" : "neutral"}>{pool.rotate ? "Takes turns" : "First address"}</Badge>
                </p>
                <p className="mt-1 font-mono text-[0.8125rem] text-muted">{pool.ipIds.map((id) => byId.get(id)?.address ?? "removed").join(", ")}</p>
                <p className="mt-0.5 text-sm text-muted">
                  {pool.campaigns === 0 ? "No campaign uses it yet." : `${pool.campaigns} campaign${pool.campaigns === 1 ? "" : "s"}`}
                </p>
              </div>
              <span className="flex gap-1">
                <IconButton icon={Pencil} label={`Edit ${pool.name}`} onClick={() => setEditing(pool)} />
                <IconButton icon={Trash2} label={`Remove ${pool.name}`} onClick={() => setRemoving(pool)} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {editing ? <PoolDialog pool={editing === "new" ? null : editing} ips={ips} onClose={() => setEditing(null)} onSaved={onChanged} /> : null}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        danger={false}
        title={`Remove the pool ${removing?.name ?? ""}?`}
        confirmLabel="Remove pool"
        onConfirm={async () => {
          if (!removing) return;
          await api.network.removePool(removing.id);
          toast("The pool was removed.");
          onChanged();
        }}
      >
        Draft campaigns that use it go back to their sending domain&apos;s address. A scheduled or sending campaign must get another pool first.
      </ConfirmDialog>
    </Card>
  );
}

const DEFAULT = "__default__";

function AssignSelect({
  label,
  value,
  options,
  followLabel,
  onSave,
}: {
  label: string;
  value: string | null;
  options: { value: string; label: string }[];
  followLabel: string;
  onSave: (value: string | null) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <span className="flex items-center gap-2">
      <select
        aria-label={label}
        value={value ?? DEFAULT}
        disabled={busy}
        onChange={async (event) => {
          setBusy(true);
          try {
            await onSave(event.target.value === DEFAULT ? null : event.target.value);
          } finally {
            setBusy(false);
          }
        }}
        className="h-9 min-w-0 max-w-[16rem] rounded-xl border border-line-strong bg-surface px-3 text-sm hover:border-ink/40 disabled:opacity-60"
      >
        <option value={DEFAULT}>{followLabel}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {busy ? <Spinner /> : null}
    </span>
  );
}

function AssignTable({ title, rows, render }: { title: string; rows: number; render: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <h3 className="label px-5 pt-4 text-[0.6875rem] text-muted">{title}</h3>
      {rows === 0 ? <p className="px-5 py-3 text-sm text-muted">None yet.</p> : <ul className="divide-y divide-line">{render}</ul>}
    </div>
  );
}

/** Which address each organisation, domain and campaign sends from. */
export function AssignmentsCard({
  ips,
  pools,
  organizations,
  domains,
  campaigns,
  serverRelay,
  onChanged,
  campaignsOn = true,
}: {
  ips: ServerIp[];
  pools: IpPool[];
  organizations: AssignmentRow[];
  domains: AssignmentRow[];
  campaigns: CampaignPoolRow[];
  serverRelay: string | null;
  onChanged: () => void;
  /** False while marketing is off for the server: the campaigns part is left out. */
  campaignsOn?: boolean;
}) {
  const toast = useToast();
  const [error, setError] = useState<ApiError | undefined>();
  const general = ips.filter((ip) => ip.family === 4 && ip.enabled && ip.purpose !== "campaigns").map((ip) => ({ value: ip.id, label: `${ip.address}${ip.label ? `  ${ip.label}` : ""}` }));
  const orgName = new Map(organizations.map((o) => [o.id, o.name]));
  const save = (run: () => Promise<unknown>) => async () => {
    setError(undefined);
    try {
      await run();
      toast("Saved.");
      onChanged();
    } catch (caught) {
      setError(toApiError(caught));
    }
  };
  const effective = (row: AssignmentRow) => (
    <span className="text-[0.8125rem] text-muted">
      {row.effectiveAddress ? (
        <>
          <span className="font-mono text-ink/85">{row.effectiveAddress}</span>, {sendsFromLabel(row.effectiveFrom)}
        </>
      ) : (
        "the server default"
      )}
    </span>
  );
  return (
    <Card>
      <CardHeader
        title="Who sends from where"
        description="The most specific choice wins: a campaign's IP pool, then the domain, then the organisation, then the server default."
      />
      {serverRelay ? (
        <div className="px-5 pt-4">
          <Notice tone="sky" title={`All mail leaves through the relay ${serverRelay}`}>
            A server-wide outbound relay wins over every address here. A domain with a relay of its own also ignores these choices.
          </Notice>
        </div>
      ) : null}
      {error ? (
        <div className="px-5 pt-4">
          <WarnError error={error} />
        </div>
      ) : null}
      <div className="grid gap-x-2 pb-2 lg:grid-cols-2">
        <AssignTable
          title="Organisations"
          rows={organizations.length}
          render={organizations.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold">{row.name}</p>
                {effective(row)}
              </div>
              <AssignSelect label={`Address for ${row.name}`} value={row.ipId} options={general} followLabel="Server default" onSave={(v) => save(() => api.network.assignOrganization(row.id, v))()} />
            </li>
          ))}
        />
        <AssignTable
          title="Domains"
          rows={domains.length}
          render={domains.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold">
                  {row.name} <span className="font-normal text-muted">{row.organizationId ? orgName.get(row.organizationId) : ""}</span>
                </p>
                {effective(row)}
              </div>
              <AssignSelect label={`Address for ${row.name}`} value={row.ipId} options={general} followLabel="Organisation's choice" onSave={(v) => save(() => api.network.assignDomain(row.id, v))()} />
            </li>
          ))}
        />
      </div>
      {campaignsOn ? (
        <div className={cx("border-t border-line", campaigns.length === 0 && "pb-2")}>
          <AssignTable
            title="Campaigns"
            rows={campaigns.length}
            render={campaigns.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-3">
                <p className="min-w-0 text-sm">
                  <span className="font-semibold">{row.name}</span> <span className="text-muted">{orgName.get(row.organizationId) ?? ""}, {row.status}</span>
                </p>
                <AssignSelect
                  label={`IP pool for ${row.name}`}
                  value={row.poolId}
                  options={pools.map((p) => ({ value: p.id, label: p.name }))}
                  followLabel="No pool"
                  onSave={(v) => save(() => api.network.assignCampaign(row.id, v))()}
                />
              </li>
            ))}
          />
        </div>
      ) : null}
    </Card>
  );
}
