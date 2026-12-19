"use client";

import { KeyRound, ShieldAlert } from "lucide-react";
import { useId, useState } from "react";
import { api } from "@/lib/api";
import type { Workflow, WorkflowInput } from "@/lib/api/workflows-types";
import { formatCount } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { checkLocalPart, collect } from "@/lib/validate";
import { WEEKDAYS, checkWindow, timeZones } from "@/lib/workflows";
import { Dialog } from "../../dialog";
import { useToast } from "../../toast";
import { Button, Card, CardHeader, CopyValue, FormError, Notice, SelectField, Switch, TextAreaField, TextField, cx } from "../../ui";
import { useCampaignOptions } from "../common";
import { useSegmentOptions } from "../segments";

interface WindowDraft {
  on: boolean;
  start: string;
  end: string;
  days: number[];
}

const KNOWN = ["name", "description", "listId", "sendingDomainId", "fromName", "fromLocalPart", "replyTo", "timeZone", "window", "maxVisits", "segmentId", "frequencyCapHours"];

export function SettingsTab({ workflow, onSaved }: { workflow: Workflow; onSaved: (w: Workflow) => void }) {
  const toast = useToast();
  const { lists, domains } = useCampaignOptions(workflow.organizationId);
  const [value, setValue] = useState<WorkflowInput>({
    name: workflow.name,
    description: workflow.description,
    listId: workflow.listId,
    sendingDomainId: workflow.sendingDomainId,
    fromName: workflow.fromName,
    fromLocalPart: workflow.fromLocalPart,
    replyTo: workflow.replyTo,
    trackOpens: workflow.trackOpens,
    trackClicks: workflow.trackClicks,
    timeZone: workflow.timeZone,
    allowReentry: workflow.allowReentry,
    maxVisits: workflow.maxVisits,
    segmentId: workflow.segmentId,
    exitOnSegmentLeave: workflow.exitOnSegmentLeave,
    frequencyCapHours: workflow.frequencyCapHours,
  });
  const [windowDraft, setWindowDraft] = useState<WindowDraft>(() =>
    workflow.window ? { on: true, start: workflow.window.start, end: workflow.window.end, days: workflow.window.days } : { on: false, start: "09:00", end: "17:00", days: [1, 2, 3, 4, 5] },
  );
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const save = useAction(api.workflows.update);
  const segments = useSegmentOptions(value.listId ?? workflow.listId);
  const started = workflow.people.active + workflow.people.finished + workflow.people.stopped > 0;
  const listLocked = workflow.status !== "draft" || started;
  const set = (patch: WorkflowInput) => setValue({ ...value, ...patch });
  const domain = domains.data?.items.find((d) => d.id === value.sendingDomainId);
  const zoneOptions = timeZones(value.timeZone).map((z) => ({ value: z, label: z.replace(/_/g, " ") }));
  const all = { ...save.error?.fields, ...errors };

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader title="Settings" description="Changes apply to steps people have not reached yet." />
        <form
          noValidate
          className="flex max-w-3xl flex-col gap-5 p-5"
          onSubmit={async (event) => {
            event.preventDefault();
            const maxVisits = Number(value.maxVisits);
            const cap = value.frequencyCapHours ?? 0;
            const found = collect<"name" | "fromLocalPart" | "window" | "maxVisits" | "frequencyCapHours">({
              name: value.name?.trim() ? null : "Give the workflow a name.",
              fromLocalPart: value.sendingDomainId ? checkLocalPart(value.fromLocalPart ?? "") : null,
              window: windowDraft.on ? checkWindow(windowDraft.start, windowDraft.end, value.timeZone ?? "") : null,
              maxVisits: Number.isInteger(maxVisits) && maxVisits >= 1 && maxVisits <= 10 ? null : "Choose 1 to 10.",
              frequencyCapHours: cap === 0 || (Number.isInteger(cap) && cap >= 1 && cap <= 2160) ? null : "Choose 1 to 2160 hours, or turn this off.",
            }).errors;
            setErrors(found);
            if (Object.values(found).some(Boolean)) return;
            const { listId, ...rest } = value;
            const result = await save.run(workflow.id, {
              ...rest,
              ...(listLocked ? {} : { listId }),
              maxVisits,
              window: windowDraft.on ? { start: windowDraft.start, end: windowDraft.end, days: [...windowDraft.days].sort((a, b) => a - b), timeZone: value.timeZone ?? "UTC" } : null,
            });
            if (result.ok) {
              toast("The settings were saved.");
              onSaved(result.value);
            }
          }}
        >
          <TextField label="Name" value={value.name ?? ""} onChange={(name) => set({ name })} error={all.name} maxLength={100} />
          <TextAreaField label="Description" value={value.description ?? ""} onChange={(description) => set({ description })} rows={2} hint="For you and your team: what this workflow is for." />
          <SelectField
            label="List"
            value={value.listId ?? ""}
            disabled={listLocked}
            onChange={(listId) => set({ listId, segmentId: null })}
            options={(lists.data?.items ?? []).map((l) => ({ value: l.id, label: `${l.name} (${formatCount(l.counts.subscribed)})` }))}
            error={all.listId}
            hint={
              listLocked
                ? started
                  ? "People have been through this workflow, so its list stays. Duplicate it to use another list."
                  : "Turn the workflow off to change this."
                : "Everyone in the workflow is a subscriber of this list; its emails carry this list's unsubscribe link and postal address."
            }
          />
          <div className="grid gap-5 sm:grid-cols-2">
            <SelectField
              label="Sending domain"
              value={value.sendingDomainId ?? ""}
              onChange={(sendingDomainId) => set({ sendingDomainId: sendingDomainId || null })}
              options={[{ value: "", label: "None (no email steps)" }, ...(domains.data?.items ?? []).map((d) => ({ value: d.id, label: `${d.name}${d.status === "verified" ? "" : " (DNS not ready)"}` }))]}
              error={all.sendingDomainId}
              hint="Shares its daily limit and warm-up with campaigns."
            />
            <TextField
              label="Sender address"
              value={value.fromLocalPart ?? ""}
              onChange={(fromLocalPart) => set({ fromLocalPart })}
              suffix={domain ? `@${domain.name}` : "@ sending domain"}
              autoCapitalize="none"
              spellCheck={false}
              error={all.fromLocalPart}
            />
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField label="Sender name" optional value={value.fromName ?? ""} onChange={(fromName) => set({ fromName })} error={all.fromName} />
            <TextField label="Replies go to" optional type="email" value={value.replyTo ?? ""} onChange={(replyTo) => set({ replyTo })} error={all.replyTo} />
          </div>
          <Switch
            label="Count link clicks"
            description="Links go through this server first so clicks can be counted per step and used in waits and conditions."
            checked={Boolean(value.trackClicks)}
            onChange={(trackClicks) => set({ trackClicks })}
          />
          <Switch
            label="Estimate opens"
            description="Adds a tiny image to each email. Many mail apps block it or load it on their own, so opens are only an estimate."
            checked={Boolean(value.trackOpens)}
            onChange={(trackOpens) => set({ trackOpens })}
          />
          <SelectField
            label="Time zone"
            value={value.timeZone ?? "UTC"}
            onChange={(timeZone) => set({ timeZone })}
            options={zoneOptions}
            error={all.timeZone}
            hint="Used by the sending window, date triggers, and waits until a day or date."
          />
          <WindowFields value={windowDraft} onChange={setWindowDraft} error={all.window} />
          <div className="flex flex-col gap-4">
            <Switch
              label="Respect the frequency limit"
              description="Skip an email of this workflow when the person got other marketing mail lately: a campaign, or an email from another workflow. They still move on to the next step. Off by default, so welcome and other expected mail always arrives."
              checked={(value.frequencyCapHours ?? 0) !== 0}
              onChange={(on) => set({ frequencyCapHours: on ? 72 : 0 })}
            />
            {(value.frequencyCapHours ?? 0) !== 0 ? (
              <TextField
                label="Skip this email if they got marketing mail in the last"
                type="number"
                inputMode="numeric"
                min={1}
                max={2160}
                suffix="hours"
                value={Number.isNaN(value.frequencyCapHours) ? "" : String(value.frequencyCapHours)}
                onChange={(v) => set({ frequencyCapHours: v.trim() === "" ? Number.NaN : Number(v) })}
                error={all.frequencyCapHours}
                hint="1 to 2160 hours; 72 is three days. Emails from this workflow itself do not count, so a series keeps its own spacing. Its emails always count toward the campaigns' frequency cap."
                className="max-w-md"
              />
            ) : (
              <p className="text-sm text-muted">Emails from this workflow still count when a campaign skips people who got a campaign or workflow email lately.</p>
            )}
          </div>
          <div className="flex flex-col gap-5 border-t border-line pt-5">
            <h3 className="heading text-sm">Who stays in it</h3>
            <Switch
              label="Let people start again"
              description="Someone who left or finished starts from the top when the trigger happens again. Off: each person goes through once."
              checked={Boolean(value.allowReentry)}
              onChange={(allowReentry) => set({ allowReentry })}
            />
            <TextField
              label="Times one person may pass the same step"
              type="number"
              inputMode="numeric"
              min={1}
              max={10}
              value={String(value.maxVisits ?? 1)}
              onChange={(v) => set({ maxVisits: Number(v) })}
              error={all.maxVisits}
              hint="Guards against loops made with “Go to step”. Someone who would pass a step more often leaves the workflow."
              className="w-28"
            />
            <SelectField
              label="Only people in this segment"
              value={value.segmentId ?? ""}
              onChange={(segmentId) => set({ segmentId: segmentId || null, ...(segmentId ? {} : { exitOnSegmentLeave: false }) })}
              options={[{ value: "", label: "Everyone on the list" }, ...(segments.data?.items ?? []).map((s) => ({ value: s.id, label: s.name }))]}
              error={all.segmentId}
              hint="People outside it do not start."
            />
            <Switch
              label="Leave when they no longer match the segment"
              description="Checked every few minutes."
              checked={Boolean(value.exitOnSegmentLeave)}
              disabled={!value.segmentId}
              onChange={(exitOnSegmentLeave) => set({ exitOnSegmentLeave })}
            />
            <p className="text-sm text-muted">Everyone leaves when they unsubscribe, bounce, report spam, are suppressed or are removed from the list.</p>
          </div>
          <FormError error={save.error} known={KNOWN} />
          <div>
            <Button type="submit" busy={save.busy}>
              Save settings
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}

function WindowFields({ value, onChange, error }: { value: WindowDraft; onChange: (v: WindowDraft) => void; error?: string }) {
  const groupId = useId();
  return (
    <div className="flex flex-col gap-4">
      <Switch
        label="Only send email at certain times"
        description="Emails that fall due outside these hours wait until the window opens. Other steps run at any time."
        checked={value.on}
        onChange={(on) => onChange({ ...value, on })}
      />
      {value.on ? (
        <div className="flex flex-col gap-4 rounded-xl border border-line p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="From" type="time" value={value.start} onChange={(start) => onChange({ ...value, start })} />
            <TextField label="Until" type="time" value={value.end} onChange={(end) => onChange({ ...value, end })} />
          </div>
          <fieldset>
            <legend id={groupId} className="text-sm font-semibold">
              On these days
            </legend>
            <div className="mt-2 flex flex-wrap gap-2" aria-labelledby={groupId}>
              {WEEKDAYS.map((d) => {
                const on = value.days.includes(d.value);
                return (
                  <button
                    key={d.value}
                    type="button"
                    aria-pressed={on}
                    aria-label={d.label}
                    onClick={() => onChange({ ...value, days: on ? value.days.filter((x) => x !== d.value) : [...value.days, d.value] })}
                    className={cx(
                      "h-9 min-w-12 rounded-full border px-3 text-sm font-semibold transition-colors",
                      on ? "border-brand bg-brand-tint text-brand-text" : "border-line-strong text-muted hover:border-ink hover:text-ink",
                    )}
                  >
                    {d.short}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-sm text-muted">No day chosen means every day.</p>
          </fieldset>
          {error ? (
            <p className="text-sm font-medium text-warn" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The organisation's workflow settings: internal webhook addresses and the signing secret. Organisation administrators only. */
export function WorkflowOrgSettingsCard({ organizationId, canManage, onChanged }: { organizationId: string; canManage: boolean; onChanged?: () => void }) {
  const toast = useToast();
  const settings = useQuery(`workflow-org-settings:${organizationId}`, () => api.workflows.settings(organizationId));
  const update = useAction(api.workflows.updateSettings);
  const rotate = useAction(api.workflows.rotateSecret);
  const [secret, setSecret] = useState<string | null>(null);
  const [confirmRotate, setConfirmRotate] = useState(false);
  if (!canManage) return null;
  const s = settings.data;
  return (
    <Card>
      <CardHeader title="Webhook steps in this organisation" description="These settings apply to every workflow of the organisation. Only organisation administrators see them." />
      <div className="flex max-w-3xl flex-col gap-5 p-5">
        <FormError error={settings.error ?? update.error ?? rotate.error} />
        {s ? (
          <>
            <Switch
              label="Allow webhook steps to reach internal addresses"
              description="Off: webhook steps reach only public internet addresses, never private, loopback or link-local ones. On: a step an administrator marks “may reach internal addresses” can post to your own network."
              checked={s.allowInternalWebhooks}
              busy={update.busy}
              onChange={async (allowInternalWebhooks) => {
                const r = await update.run({ organizationId, allowInternalWebhooks });
                if (r.ok) {
                  settings.reload();
                  onChanged?.();
                  toast(allowInternalWebhooks ? "Webhook steps may now reach internal addresses when allowed." : "Webhook steps reach only public addresses now.");
                }
              }}
            />
            {s.allowInternalWebhooks ? (
              <Notice tone="warn" icon={ShieldAlert}>
                Anyone who can edit a workflow can see where its webhook steps post. Allow internal addresses only for services that check the
                signature.
              </Notice>
            ) : null}
            <div className="flex flex-col gap-2">
              <p className="text-sm font-semibold">Signing secret</p>
              <p className="text-sm text-muted">
                Webhook steps sign each request with this secret: <code className="font-mono text-[0.8125rem]">X-Rexo-Signature: sha256=…</code> is an
                HMAC of the timestamp and the body. {s.secretLast4 ? `It ends in ${s.secretLast4}.` : "No secret has been made yet."}
              </p>
              {secret ? <CopyValue value={secret} label="New signing secret" /> : null}
              {secret ? <p className="text-sm text-muted">Copy it now: it is not shown again.</p> : null}
              <div>
                <Button variant="outline" size="sm" icon={KeyRound} busy={rotate.busy} onClick={() => setConfirmRotate(true)}>
                  {s.secretLast4 ? "Make a new secret" : "Make a secret"}
                </Button>
              </div>
            </div>
          </>
        ) : null}
      </div>
      <Dialog
        open={confirmRotate}
        onClose={() => setConfirmRotate(false)}
        title="Make a new signing secret?"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmRotate(false)}>
              Cancel
            </Button>
            <Button
              busy={rotate.busy}
              onClick={async () => {
                const r = await rotate.run(organizationId);
                setConfirmRotate(false);
                if (r.ok) {
                  setSecret(r.value.secret);
                  settings.reload();
                }
              }}
            >
              Make a new secret
            </Button>
          </>
        }
      >
        <p className="text-sm">Webhook steps sign with the new secret straight away. Update the receiving services, or they will reject the requests.</p>
      </Dialog>
    </Card>
  );
}
