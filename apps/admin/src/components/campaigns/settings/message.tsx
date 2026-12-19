"use client";

import type { CampaignInput } from "@/lib/api/campaigns-types";
import { TextAreaField, TextField } from "../../ui";

export function PreheaderField({ value, onChange, error }: { value: CampaignInput; onChange: (patch: CampaignInput) => void; error?: string }) {
  const length = [...(value.preheader ?? "")].length;
  return (
    <TextField
      label="Preview text"
      optional
      value={value.preheader ?? ""}
      onChange={(preheader) => onChange({ preheader })}
      maxLength={200}
      error={error}
      placeholder="A line that follows the subject in the inbox"
      hint={`Most inboxes show it after the subject; it is hidden in the message itself. Merge fields work here too. ${length ? `${length} characters; about 40 to 90 show.` : "Without it, inboxes show the first words of the message."}`}
    />
  );
}

export function FooterTextField({ value, onChange, error }: { value: CampaignInput; onChange: (patch: CampaignInput) => void; error?: string }) {
  return (
    <TextAreaField
      label="Footer text"
      rows={2}
      value={value.footerText ?? ""}
      onChange={(footerText) => onChange({ footerText })}
      error={error}
      hint="Shown small at the bottom of the message, above the unsubscribe link and postal address, which are always added. New campaigns start with your organisation's default."
    />
  );
}
