"use client";

import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Flame,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Star,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { ConfirmDialog, FormDialog } from "@/components/dialog";
import { HowToFix } from "@/components/help-link";
import { useToast } from "@/components/toast";
import { Badge, Button, Card, CardHeader, CopyValue, IconButton, SelectField, Switch, TextField, cx, type Tone } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import type { ApiError } from "@/lib/api/client";
import type { DetectedIp, IpCheck, NetworkApply, ServerIp } from "@/lib/api/network";
import { formatCount, relativeTime } from "@/lib/format";
import { helpUrl } from "@/lib/help";
import { checkIpForm, healthPills, ipState, type IpFormValue, PURPOSE_HINT, PURPOSE_LABEL } from "@/lib/network";
import { WarnError } from "./sends-from";

const PILL_ICON = { pass: CircleCheck, warn: CircleAlert, neutral: CircleDashed } as const;

function CheckRow({ title, check, children }: { title: string; check: IpCheck; children?: React.ReactNode }) {
  const Icon = PILL_ICON[check.status === "ok" ? "pass" : check.status === "warn" ? "warn" : "neutral"];
  return (
    <div className="flex gap-3 py-3">
      <Icon className={cx("mt-0.5 size-4 shrink-0", check.status === "ok" ? "text-pass" : check.status === "warn" ? "text-warn" : "text-muted")} aria-hidden />
      <div className="prose-body min-w-0 flex-1 text-sm">
        <p className="font-semibold">{title}</p>
        <p className="text-ink/85">{check.summary}</p>
        {check.fix ? <p className="mt-0.5 text-muted">{check.fix}</p> : null}
        {children}
      </div>
    </div>
  );
}

function HealthDetails({ ip }: { ip: ServerIp }) {
  const h = ip.health;
  return (
    <div className="divide-y divide-line border-t border-line px-5">
      <CheckRow title="Reverse DNS (PTR)" check={h.ptr}>
        {h.ptr.status === "warn" ? <HowToFix href={helpUrl("reverse-dns")} className="mt-1" /> : null}
      </CheckRow>
      <CheckRow title="HELO name" check={h.helo} />
      <CheckRow title="SPF" check={h.spf}>
        {h.spfDomains.filter((d) => d.status !== "ok").length > 0 ? (
          <div className="mt-3 flex flex-col gap-3">
            {h.spfDomains
              .filter((d) => d.status !== "ok")
              .map((d) => (
                <CopyValue key={d.domain} label={`TXT record for ${d.domain}`} value={d.suggested} copyLabel={`Copy the SPF record for ${d.domain}`} />
              ))}
          </div>
        ) : null}
      </CheckRow>
      <CheckRow title="Blocklists" check={h.blocklist}>
        {h.blocklists.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-2">
            {h.blocklists.map((b) => (
              <li key={b.id}>
                <a href={b.lookupUrl} target="_blank" rel="noopener noreferrer" title={b.detail || b.zone}>
                  <Badge tone={b.verdict === "clean" ? "pass" : b.verdict === "listed" ? "warn" : "neutral"}>
                    {b.name}: {b.verdict === "clean" ? "not listed" : b.verdict === "listed" ? `listed${b.detail ? ` (${b.detail})` : ""}` : "no answer"}
                  </Badge>
                </a>
              </li>
            ))}
          </ul>
        ) : null}
      </CheckRow>
      {ip.isNew && ip.enabled && ip.family === 4 ? (
        <div className="flex gap-3 py-3">
          <Flame className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
          <div className="prose-body text-sm">
            <p className="font-semibold">New address: warm it up</p>
            <p className="text-ink/85">
              Mail providers do not know this address yet. Start with a small share of your mail and raise it over two to four weeks. For campaigns, turn on
              warm-up for the sending domains that use it (Campaigns, Sending domains): it raises the daily limit step by step. Warm-up counts per sending domain,
              so a new address is safest in a pool of its own with one warmed-up sending domain.
            </p>
            {ip.sentLast24h > 0 ? <p className="mt-0.5 text-muted">{formatCount(ip.sentLast24h)} campaign messages left from it in the last 24 hours.</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

const STATE_TONE: Record<string, Tone> = { pass: "pass", warn: "warn", neutral: "neutral", sky: "sky" };

function IpRow({ ip, apply, onEdit, onChanged }: { ip: ServerIp; apply: NetworkApply; onEdit: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<ApiError | undefined>();
  const [confirm, setConfirm] = useState<"remove" | "default" | null>(null);
  const state = ipState(ip, apply);
  const pills = healthPills(ip);
  return (
    <li>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3 px-5 py-4">
        <div className="min-w-0 flex-1 basis-72">
          <div className="flex flex-wrap items-center gap-2">
            <span className="nums font-mono text-[0.95rem] font-semibold">{ip.address}</span>
            {ip.label ? <span className="text-sm text-muted">{ip.label}</span> : null}
            {ip.primary ? <Badge tone="brand" icon={Server}>Main address</Badge> : null}
            {ip.isDefault ? <Badge tone="violet" icon={Star}>Server default</Badge> : null}
            {ip.family === 4 && ip.purpose !== "general" ? <Badge tone="mint">{ip.purpose === "campaigns" ? "Campaigns only" : "Campaigns too"}</Badge> : null}
            {!ip.acceptIncoming ? <Badge tone="neutral">Does not receive</Badge> : null}
          </div>
          <p className="mt-1 text-sm text-muted">
            HELO name <span className="font-mono text-ink/85">{ip.heloName || "not set"}</span>
            {ip.usage.domains + ip.usage.organizations > 0
              ? ` · used by ${[ip.usage.organizations ? `${ip.usage.organizations} organisation${ip.usage.organizations === 1 ? "" : "s"}` : "", ip.usage.domains ? `${ip.usage.domains} domain${ip.usage.domains === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ")}`
              : ""}
            {ip.usage.pools ? ` · in ${ip.usage.pools} pool${ip.usage.pools === 1 ? "" : "s"}` : ""}
          </p>
          <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label={`Health of ${ip.address}`}>
            <li>
              <Badge tone={STATE_TONE[state.tone]}>{state.label}</Badge>
            </li>
            {ip.family === 4
              ? pills.map((p) => (
                  <li key={p.id} title={p.check.summary}>
                    <Badge tone={p.tone} icon={PILL_ICON[p.tone]}>
                      {p.label}
                    </Badge>
                  </li>
                ))
              : null}
          </ul>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            icon={RefreshCw}
            busy={checking}
            onClick={async () => {
              setChecking(true);
              setError(undefined);
              try {
                await api.network.check(ip.id);
                setOpen(true);
                onChanged();
              } catch (caught) {
                setError(toApiError(caught));
              } finally {
                setChecking(false);
              }
            }}
          >
            Check
          </Button>
          <IconButton icon={Pencil} label={`Edit ${ip.address}`} onClick={onEdit} />
          {!ip.isDefault && ip.enabled && ip.family === 4 && ip.purpose !== "campaigns" ? (
            <IconButton icon={Star} label={`Make ${ip.address} the server default`} onClick={() => setConfirm("default")} />
          ) : null}
          {!ip.primary && !ip.isDefault ? <IconButton icon={Trash2} label={`Remove ${ip.address}`} onClick={() => setConfirm("remove")} /> : null}
          <IconButton icon={ChevronDown} label={open ? "Hide details" : "Show details"} aria-expanded={open} className={cx("transition-transform", open && "rotate-180")} onClick={() => setOpen((o) => !o)} />
        </div>
      </div>
      {error ? (
        <div className="px-5 pb-4">
          <WarnError error={error} />
        </div>
      ) : null}
      {open ? (
        <>
          <p className="px-5 pb-2 text-sm text-muted">
            {state.detail} {ip.health.checkedAt ? `Checked ${relativeTime(ip.health.checkedAt)}.` : "Not checked yet."}
          </p>
          <HealthDetails ip={ip} />
        </>
      ) : null}
      <ConfirmDialog
        open={confirm === "default"}
        onClose={() => setConfirm(null)}
        danger={false}
        title={`Make ${ip.address} the server default?`}
        confirmLabel="Make default"
        onConfirm={async () => {
          await api.network.setDefault(ip.id);
          toast(`${ip.address} is the server default. Apply the change so the mail server uses it.`);
          onChanged();
        }}
      >
        Mail from every organisation and domain without an address of its own will leave from <strong>{ip.address}</strong> once you apply the change.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "remove"}
        onClose={() => setConfirm(null)}
        danger={false}
        title={`Remove ${ip.address}?`}
        confirmLabel="Remove"
        onConfirm={async () => {
          await api.network.removeIp(ip.id);
          toast(`${ip.address} was removed. Apply the change to stop using it.`);
          onChanged();
        }}
      >
        Organisations and domains that send from <strong>{ip.address}</strong> go back to the next choice (their organisation&apos;s, or the server default). The
        address stays on the server; Rexo just stops using it.
      </ConfirmDialog>
    </li>
  );
}

function blank(address = ""): IpFormValue {
  return { address, label: "", heloName: "", purpose: "general", enabled: true, acceptIncoming: true };
}

/** Add or edit one address. */
export function IpDialog({
  open,
  onClose,
  ip,
  address,
  hostname,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  ip: ServerIp | null;
  address?: string;
  hostname: string;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [value, setValue] = useState<IpFormValue>(() =>
    ip ? { address: ip.address, label: ip.label, heloName: ip.primary ? "" : ip.heloName, purpose: ip.purpose, enabled: ip.enabled, acceptIncoming: ip.acceptIncoming } : blank(address),
  );
  const [errors, setErrors] = useState<Partial<Record<keyof IpFormValue, string>>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | undefined>();
  const set = (patch: Partial<IpFormValue>) => setValue((v) => ({ ...v, ...patch }));
  const primary = ip?.primary ?? false;
  const ipv6 = value.address.includes(":");

  const submit = async () => {
    const found = checkIpForm(value, ip ? "edit" : "new", primary);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setError(undefined);
    try {
      const input = { label: value.label.trim(), purpose: value.purpose, enabled: value.enabled, acceptIncoming: value.acceptIncoming, ...(primary ? {} : { heloName: value.heloName.trim() }) };
      if (ip) await api.network.updateIp(ip.id, input);
      else await api.network.createIp({ address: value.address.trim(), ...input });
      toast(ip ? "Saved. Apply the changes so the mail server uses them." : `${value.address.trim()} was added. Apply the changes so the mail server uses it.`);
      onSaved();
      onClose();
    } catch (caught) {
      setError(toApiError(caught));
    } finally {
      setBusy(false);
    }
  };

  const hint = (field: keyof IpFormValue, text: React.ReactNode) => (errors[field] ? <span className="text-warn">{errors[field]}</span> : text);
  return (
    <FormDialog open={open} onClose={onClose} onSubmit={submit} busy={busy} title={ip ? `Edit ${ip.address}` : "Add an address"} submitLabel={ip ? "Save" : "Add address"}>
      {!ip ? (
        <TextField
          label="Address"
          value={value.address}
          onChange={(address) => set({ address })}
          mono
          autoComplete="off"
          spellCheck={false}
          placeholder="198.51.100.7"
          hint={hint("address", "It must already be on one of this server's network interfaces.")}
        />
      ) : null}
      <TextField label="Name" optional value={value.label} onChange={(label) => set({ label })} placeholder="Newsletters" hint={hint("label", "Only shown here, to tell the addresses apart.")} />
      {primary ? (
        <TextField label="HELO name" value={hostname} onChange={() => undefined} disabled mono hint="The main address always greets other servers with the server's host name." />
      ) : (
        <TextField
          label="HELO name"
          value={value.heloName}
          onChange={(heloName) => set({ heloName })}
          mono
          autoComplete="off"
          spellCheck={false}
          placeholder="mail2.example.org"
          hint={hint(
            "heloName",
            "The name this address greets other servers with. Its A record must point to this address, and the address's reverse DNS (set at your provider) must name it.",
          )}
        />
      )}
      {ipv6 ? (
        <p className="prose-body text-sm text-muted">The mail server sends and receives over IPv4 only for now, so an IPv6 address is listed and checked but not used.</p>
      ) : (
        <>
          <SelectField
            label="Purpose"
            value={value.purpose}
            onChange={(purpose) => set({ purpose: purpose as IpFormValue["purpose"] })}
            options={(["general", "campaigns", "both"] as const).map((p) => ({ value: p, label: PURPOSE_LABEL[p] }))}
            hint={PURPOSE_HINT[value.purpose]}
          />
          <Switch label="Send mail from this address" description="Off keeps it on the list without using it." checked={value.enabled} onChange={(enabled) => set({ enabled })} />
          <Switch
            label="Receive mail on this address"
            description={primary ? "The main address always receives: the server's host name and MX records point to it." : "Off closes the mail ports (25, 465, 587, 993, 4190) on this address. Web stays open."}
            checked={primary ? true : value.acceptIncoming}
            disabled={primary}
            onChange={(acceptIncoming) => set({ acceptIncoming })}
          />
        </>
      )}
      <WarnError error={error} />
    </FormDialog>
  );
}

export function AddressesCard({
  ips,
  detected,
  detectedAt,
  apply,
  hostname,
  onChanged,
  onDetect,
  detecting,
}: {
  ips: ServerIp[];
  detected: DetectedIp[];
  detectedAt: string | null;
  apply: NetworkApply;
  hostname: string;
  onChanged: () => void;
  onDetect: () => void;
  detecting: boolean;
}) {
  const [editing, setEditing] = useState<{ ip: ServerIp | null; address?: string } | null>(null);
  const waiting = detected.filter((d) => !d.configured);
  return (
    <Card>
      <CardHeader
        title="Addresses"
        description="Each public address of this server, with its reverse DNS, HELO name, SPF and blocklist checks."
        actions={
          <Button variant="outline" size="sm" icon={Plus} onClick={() => setEditing({ ip: null })}>
            Add address
          </Button>
        }
      />
      <ul className="divide-y divide-line">
        {ips.map((ip) => (
          <IpRow key={ip.id} ip={ip} apply={apply} onEdit={() => setEditing({ ip })} onChanged={onChanged} />
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-blush/50 px-5 py-4">
        <div className="min-w-0 text-sm">
          {waiting.length > 0 ? (
            <>
              <p className="font-semibold">Found on this server, not set up yet</p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {waiting.map((d) => (
                  <li key={d.address}>
                    <Button variant="outline" size="sm" icon={Plus} onClick={() => setEditing({ ip: null, address: d.address })}>
                      <span className="font-mono">{d.address}</span>
                      {d.family === 6 ? <span className="text-muted">IPv6</span> : null}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-muted">Every public address found on this server is set up.</p>
          )}
          <p className="mt-2 text-muted">
            {detectedAt ? `Looked ${relativeTime(detectedAt)}.` : "The server has not looked for its addresses yet."} A new address must be added to the server&apos;s network settings
            first; your provider&apos;s guide explains how.
          </p>
        </div>
        <Button variant="ghost" size="sm" icon={RefreshCw} busy={detecting} onClick={onDetect}>
          Detect again
        </Button>
      </div>
      {editing ? <IpDialog open onClose={() => setEditing(null)} ip={editing.ip} address={editing.address} hostname={hostname} onSaved={onChanged} /> : null}
    </Card>
  );
}
