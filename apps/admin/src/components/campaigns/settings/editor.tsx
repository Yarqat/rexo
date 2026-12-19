"use client";

import { AtSign, CalendarClock, Gauge, MousePointerClick, PenLine, Rocket, Save, Users } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { CampaignEstimate } from "@/lib/api/campaign-sending-types";
import type { Campaign, CampaignInput } from "@/lib/api/campaigns-types";
import { sendingProblems } from "@/lib/campaign-sending";
import { useAction, useQuery } from "@/lib/hooks";
import { CampaignPoolField } from "../../network/sends-from";
import { useToast } from "../../toast";
import { Button, FormError } from "../../ui";
import { abInputOf } from "../ab-test";
import { CampaignFields, checkCampaign, KNOWN_FIELDS, PreviewCard } from "../campaigns";
import { CheckAndSend } from "./checks";
import { EstimatePanel, ResendFields, SpeedFields } from "./delivery";
import { FooterTextField, PreheaderField } from "./message";
import { AudienceCount, FrequencyCapField, TargetsField } from "./recipients";
import { ScheduleFields } from "./schedule";
import { type EditorSection, Section, SectionNav } from "./section";
import { UtmFields } from "./tracking";

/** The editor's value for a saved campaign. */
export function inputOf(c: Campaign): CampaignInput {
  return {
    name: c.name,
    listId: c.listId,
    sendingDomainId: c.sendingDomainId,
    subject: c.subject,
    fromName: c.fromName,
    fromLocalPart: c.fromLocalPart,
    replyTo: c.replyTo,
    html: c.html,
    text: c.text,
    design: c.design,
    trackOpens: c.trackOpens,
    trackClicks: c.trackClicks,
    skipRisky: c.skipRisky,
    webVersionLink: c.webVersionLink,
    segmentId: c.segmentId,
    abTest: abInputOf(c.abTest),
    preheader: c.preheader,
    footerText: c.footerText,
    includeTargets: c.includeTargets.map((t) => ({ listId: t.listId, segmentId: t.segmentId })),
    excludeTargets: c.excludeTargets.map((t) => ({ listId: t.listId, segmentId: t.segmentId })),
    frequencyCapHours: c.frequencyCapHours,
    timeZone: c.timeZone,
    localDelivery: c.localDelivery,
    sendAtLocal: c.sendAtLocal,
    maxPerHour: c.maxPerHour,
    spreadHours: c.spreadHours,
    utm: { ...c.utm },
    resend: { enabled: c.resend.enabled, afterDays: c.resend.afterDays, subject: c.resend.subject },
  };
}

const SECTION_OF: Record<string, EditorSection> = {
  name: "recipients",
  listId: "recipients",
  segmentId: "recipients",
  includeTargets: "recipients",
  excludeTargets: "recipients",
  frequencyCapHours: "recipients",
  subject: "message",
  abTest: "message",
  html: "message",
  text: "message",
  design: "message",
  preheader: "message",
  webVersionLink: "message",
  sendingDomainId: "sender",
  fromName: "sender",
  fromLocalPart: "sender",
  replyTo: "sender",
  footerText: "sender",
  timeZone: "schedule",
  localDelivery: "schedule",
  sendAtLocal: "schedule",
  maxPerHour: "delivery",
  spreadHours: "delivery",
  resend: "delivery",
  utm: "tracking",
};

const SENDING_FIELDS = Object.keys(SECTION_OF);

/**
 * A draft or scheduled campaign, in sections: Recipients, Message, Sender,
 * Schedule, Delivery, Tracking, and Check and send. One form and one save
 * button for the first six; the last one checks and sends what is saved.
 */
export function CampaignEditor({ campaign, onChanged }: { campaign: Campaign; onChanged: () => void }) {
  const toast = useToast();
  const [value, setValue] = useState<CampaignInput>(() => inputOf(campaign));
  const [saved, setSaved] = useState(() => JSON.stringify(inputOf(campaign)));
  const [errors, setErrors] = useState<Partial<Record<string, string>>>({});
  const save = useAction(api.campaigns.campaigns.update);
  const settings = useQuery(`campaign-settings:${campaign.organizationId}`, () => api.campaigns.settings.get(campaign.organizationId));
  const [estimate, setEstimate] = useState<CampaignEstimate | null>(null);
  const estimating = useAction(api.campaigns.campaigns.estimate);
  const estimateQuery = useQuery(`campaign-estimate:${campaign.id}:${saved}`, () => api.campaigns.campaigns.estimate(campaign.id));
  const shown = estimate ?? estimateQuery.data ?? null;
  const dirty = JSON.stringify(value) !== saved;
  const set = (patch: CampaignInput) => setValue((v) => ({ ...v, ...patch }));
  const allErrors: Partial<Record<string, string>> = { ...save.error?.fields, ...errors };
  const problems: Partial<Record<EditorSection, boolean>> = {};
  for (const key of Object.keys(allErrors)) if (allErrors[key]) problems[SECTION_OF[key] ?? "message"] = true;
  const quiet = settings.data?.quietHoursEnabled ? `${settings.data.quietStart}–${settings.data.quietEnd}` : null;
  const org = campaign.organizationId;

  const submit = async () => {
    const found = { ...checkCampaign(value, false), ...sendingProblems(value) };
    setErrors(found);
    if (Object.values(found).some(Boolean)) return;
    const input: CampaignInput = {
      ...value,
      includeTargets: (value.includeTargets ?? []).filter((t) => t.listId),
      excludeTargets: (value.excludeTargets ?? []).filter((t) => t.listId),
    };
    const result = await save.run(campaign.id, input);
    if (result.ok) {
      const next = inputOf(result.value);
      setValue(next);
      setSaved(JSON.stringify(next));
      setEstimate(null);
      toast("The campaign was saved.");
      onChanged();
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <SectionNav problems={problems} />
      <form
        noValidate
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Section id="recipients" icon={Users} title="Recipients" description="Who gets it: one or more lists or segments, minus the people you leave out. Each person gets one message.">
          <CampaignFields value={value} onChange={setValue} organizationId={org} errors={allErrors} creating={false} only="recipients" />
          <TargetsField mode="include" value={value.includeTargets ?? []} onChange={(includeTargets) => set({ includeTargets })} organizationId={org} error={allErrors.includeTargets} />
          <TargetsField mode="exclude" value={value.excludeTargets ?? []} onChange={(excludeTargets) => set({ excludeTargets })} organizationId={org} error={allErrors.excludeTargets} />
          <FrequencyCapField value={value} onChange={set} error={allErrors.frequencyCapHours} />
          <AudienceCount estimate={shown} dirty={dirty} />
        </Section>

        <Section id="message" icon={PenLine} title="Message" description="The subject, the preview text and the message itself. Merge fields fill in each person's details.">
          <CampaignFields value={value} onChange={setValue} organizationId={org} errors={allErrors} creating={false} only="message" />
          <PreheaderField value={value} onChange={set} error={allErrors.preheader} />
        </Section>

        <Section id="sender" icon={AtSign} title="Sender" description="Who it comes from and where replies go. The address must be on a sending domain whose DNS records pass.">
          <CampaignFields value={value} onChange={setValue} organizationId={org} errors={allErrors} creating={false} only="sender" />
          <FooterTextField value={value} onChange={set} error={allErrors.footerText} />
        </Section>

        <Section id="schedule" icon={CalendarClock} title="Schedule" description="Send when you press the button, at a set time, or at the same local time for everyone.">
          <ScheduleFields value={value} onChange={set} errors={allErrors} quietHours={quiet} scheduledAt={campaign.status === "scheduled" ? campaign.scheduledAt : null} />
        </Section>

        <Section id="delivery" icon={Gauge} title="Delivery" description="How fast it goes out, and an optional second try for people who did not open it.">
          <SpeedFields value={value} onChange={set} errors={allErrors} />
          {/* multi-ip: owner only, saved on its own. */}
          <CampaignPoolField campaignId={campaign.id} />
          <EstimatePanel
            estimate={shown}
            busy={estimating.busy}
            error={estimating.error?.message}
            onRefresh={async () => {
              const r = await estimating.run(campaign.id, {
                maxPerHour: value.maxPerHour ?? null,
                spreadHours: value.spreadHours ?? null,
                timeZone: value.timeZone,
                localDelivery: value.localDelivery,
                sendAtLocal: value.sendAtLocal,
              });
              if (r.ok) setEstimate(r.value);
            }}
          />
          {quiet ? (
            <p className="text-sm text-muted">
              Your organisation&apos;s quiet hours ({quiet}) also apply: in the campaign&apos;s time zone, or where each person lives when delivering in each
              person&apos;s time zone. They are set under Campaigns → Settings.
            </p>
          ) : null}
          <ResendFields value={value} onChange={set} error={allErrors.resend} />
        </Section>

        <Section id="tracking" icon={MousePointerClick} title="Tracking" description="What is counted, and tags for your website's analytics. Off by default; new campaigns start with your organisation's defaults.">
          <CampaignFields value={value} onChange={setValue} organizationId={org} errors={allErrors} creating={false} only="tracking" />
          <UtmFields value={value.utm ?? { enabled: false }} onChange={(utm) => set({ utm })} error={allErrors.utm} campaignName={value.name} />
        </Section>

        <div className="sticky bottom-0 z-10 -mx-1 flex flex-col gap-2 border-t border-line bg-bg/95 px-1 py-3 backdrop-blur sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <FormError error={save.error} known={[...KNOWN_FIELDS, ...SENDING_FIELDS]} />
            {!save.error ? <p className="text-sm text-muted">{dirty ? "You have changes that are not saved." : "All changes are saved."}</p> : null}
          </div>
          <Button type="submit" icon={Save} busy={save.busy} disabled={!dirty && !save.error}>
            Save changes
          </Button>
        </div>
      </form>

      <PreviewCard campaign={campaign} />

      <Section id="send" icon={Rocket} title="Check and send" description="Send yourself a test, run the checks, then send or schedule. The final step shows everything once more.">
        <CheckAndSend campaign={campaign} dirty={dirty} onChanged={onChanged} />
      </Section>
    </div>
  );
}
