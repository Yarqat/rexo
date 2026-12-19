"use client";

import { Lock, Moon, Save, Settings2 } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { OrgCampaignSettings, OrgCampaignSettingsInput } from "@/lib/api/campaign-sending-types";
import { useAction, useQuery } from "@/lib/hooks";
import { checkLocalPart } from "@/lib/validate";
import { DetailView } from "../../states";
import { useToast } from "../../toast";
import { Button, Card, CardHeader, FormError, Notice, PageHeader, Switch, TextAreaField, TextField } from "../../ui";
import { useOrgChoice } from "../common";
import { TimeZoneField } from "./schedule";
import { UtmFields } from "./tracking";

const FIELDS = ["fromName", "fromLocalPart", "replyTo", "postalAddress", "footerText", "timeZone", "frequencyCapHours", "quietStart", "quietEnd", "utm"];

function inputOf(s: OrgCampaignSettings): OrgCampaignSettingsInput {
  return {
    fromName: s.fromName,
    fromLocalPart: s.fromLocalPart,
    replyTo: s.replyTo,
    postalAddress: s.postalAddress,
    footerText: s.footerText,
    timeZone: s.timeZone,
    frequencyCapHours: s.frequencyCapHours,
    quietHoursEnabled: s.quietHoursEnabled,
    quietStart: s.quietStart,
    quietEnd: s.quietEnd,
    trackClicks: s.trackClicks,
    trackOpens: s.trackOpens,
    utm: { ...s.utm },
  };
}

function SettingsForm({ settings, onSaved }: { settings: OrgCampaignSettings; onSaved: () => void }) {
  const toast = useToast();
  const [value, setValue] = useState<OrgCampaignSettingsInput>(() => inputOf(settings));
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const save = useAction(api.campaigns.settings.update);
  const set = (patch: OrgCampaignSettingsInput) => setValue((v) => ({ ...v, ...patch }));
  const readOnly = !settings.canEdit;
  const all = { ...save.error?.fields, ...errors };
  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={async (event) => {
        event.preventDefault();
        const found: Record<string, string> = {};
        if (value.fromLocalPart) {
          const problem = checkLocalPart(value.fromLocalPart);
          if (problem) found.fromLocalPart = problem;
        }
        const cap = value.frequencyCapHours ?? 0;
        if (!Number.isInteger(cap) || cap < 0 || cap > 2160) found.frequencyCapHours = "Enter 0 to 2160 hours.";
        if (value.quietHoursEnabled && value.quietStart === value.quietEnd) found.quietEnd = "Quiet hours need different start and end times.";
        setErrors(found);
        if (Object.keys(found).length) return;
        const result = await save.run({ ...value, organizationId: settings.organizationId });
        if (result.ok) {
          toast("The campaign settings were saved.");
          onSaved();
        }
      }}
    >
      {readOnly ? (
        <Notice tone="neutral" icon={Lock} title="Only administrators can change these">
          You can see them because new campaigns start with them. Ask your organisation&apos;s administrator for a change.
        </Notice>
      ) : null}
      <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-6">
        <Card>
          <CardHeader title="Sender" description="New campaigns start with these. Each campaign can change them." />
          <div className="flex max-w-3xl flex-col gap-5 p-5">
            <div className="grid gap-5 sm:grid-cols-2">
              <TextField label="Sender name" optional value={value.fromName ?? ""} onChange={(fromName) => set({ fromName })} error={all.fromName} placeholder="Example Shop" />
              <TextField
                label="Sender address"
                optional
                value={value.fromLocalPart ?? ""}
                onChange={(fromLocalPart) => set({ fromLocalPart })}
                suffix="@ sending domain"
                autoCapitalize="none"
                spellCheck={false}
                error={all.fromLocalPart}
                hint="Just the part before the @, such as news. Empty: the list's own."
              />
            </div>
            <TextField
              label="Replies go to"
              optional
              type="email"
              value={value.replyTo ?? ""}
              onChange={(replyTo) => set({ replyTo })}
              error={all.replyTo}
              hint="An address you read. Replies to the sender address are not kept."
            />
            <TextField
              label="Postal address"
              optional
              value={value.postalAddress ?? ""}
              onChange={(postalAddress) => set({ postalAddress })}
              error={all.postalAddress}
              hint="Used in every message whose list has no postal address of its own. Anti-spam laws in many countries require one."
            />
            <TextAreaField
              label="Footer text"
              rows={2}
              value={value.footerText ?? ""}
              onChange={(footerText) => set({ footerText })}
              error={all.footerText}
              hint="Small print above the unsubscribe link, such as why people get your mail."
            />
          </div>
        </Card>

        <Card>
          <CardHeader title="Sending rules" description="These apply to every campaign of the organisation." />
          <div className="flex max-w-3xl flex-col gap-5 p-5">
            <TimeZoneField
              label="Default time zone"
              value={value.timeZone ?? "UTC"}
              onChange={(timeZone) => set({ timeZone })}
              error={all.timeZone}
              hint="New campaigns are scheduled in this zone, and quiet hours are counted in each campaign's zone."
            />
            <TextField
              label="Default frequency cap"
              type="number"
              inputMode="numeric"
              min={0}
              max={2160}
              suffix="hours"
              value={String(value.frequencyCapHours ?? 0)}
              onChange={(text) => set({ frequencyCapHours: text.trim() === "" ? 0 : Number(text) })}
              error={all.frequencyCapHours}
              hint="New campaigns skip people who got a campaign or workflow email from your organisation in this many hours. 0 is off; 72 is three days."
              className="max-w-xs"
            />
            <div className="flex flex-col gap-4 rounded-xl border border-line p-4">
              <Switch
                label="Quiet hours"
                description="No campaign mail goes out between these times, in each campaign's time zone. Sending waits and carries on by itself. When a campaign is delivered in each person's time zone, the quiet hours apply where each person lives instead."
                checked={Boolean(value.quietHoursEnabled)}
                onChange={(quietHoursEnabled) => set({ quietHoursEnabled })}
                disabled={readOnly}
              />
              {value.quietHoursEnabled ? (
                <div className="grid max-w-md gap-5 sm:grid-cols-2">
                  <TextField label="From" type="time" value={value.quietStart ?? "21:00"} onChange={(quietStart) => set({ quietStart })} error={all.quietStart} />
                  <TextField label="Until" type="time" value={value.quietEnd ?? "08:00"} onChange={(quietEnd) => set({ quietEnd })} error={all.quietEnd} />
                </div>
              ) : null}
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader title="Tracking" description="What new campaigns start with. Each campaign can change it." />
          <div className="flex max-w-3xl flex-col gap-5 p-5">
            <Switch
              label="Count link clicks"
              description="Links go through this server first so clicks can be counted."
              checked={Boolean(value.trackClicks)}
              onChange={(trackClicks) => set({ trackClicks })}
              disabled={readOnly}
            />
            <Switch
              label="Estimate opens"
              description="Adds a tiny image to the message. Many mail apps block it or load it on their own, so the figure is only an estimate."
              checked={Boolean(value.trackOpens)}
              onChange={(trackOpens) => set({ trackOpens })}
              disabled={readOnly}
            />
            <UtmFields value={value.utm ?? { enabled: false }} onChange={(utm) => set({ utm })} error={all.utm} disabled={readOnly} />
          </div>
        </Card>
      </fieldset>
      {readOnly ? null : (
        <div className="flex flex-col gap-2">
          <FormError error={save.error} known={FIELDS} />
          <div>
            <Button type="submit" icon={Save} busy={save.busy}>
              Save settings
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}

/** Campaigns -> Settings: the organisation's defaults for new campaigns and its sending rules. */
export function CampaignSettingsPanel() {
  const org = useOrgChoice();
  const query = useQuery(org.organizationId ? `campaign-org-settings:${org.organizationId}` : null, () => api.campaigns.settings.get(org.organizationId));
  if (!org.organizationId) {
    return (
      <>
        <PageHeader icon={Settings2} title="Campaign settings" description="Defaults for new campaigns and rules for all of them." />
        <Card>
          <div className="max-w-md p-5">{org.picker}</div>
        </Card>
      </>
    );
  }
  return (
    <DetailView query={query} title="Campaign settings" icon={Settings2} back={{ href: "/campaigns/mailings", label: "Campaigns" }}>
      {(settings) => (
        <>
          <PageHeader
            icon={Settings2}
            title="Campaign settings"
            description="Defaults for new campaigns and rules for all of them: sender, footer, time zone, frequency cap, quiet hours and tracking."
          />
          {settings.quietHoursEnabled ? (
            <Notice tone="sky" icon={Moon} className="mb-6">
              Quiet hours are on: no campaign mail between {settings.quietStart} and {settings.quietEnd}.
            </Notice>
          ) : null}
          <SettingsForm key={`${settings.organizationId}:${settings.updatedAt ?? ""}`} settings={settings} onSaved={query.reload} />
        </>
      )}
    </DetailView>
  );
}
