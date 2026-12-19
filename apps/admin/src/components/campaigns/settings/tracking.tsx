"use client";

import { useState } from "react";
import type { UtmInput } from "@/lib/api/campaign-sending-types";
import { splitDomains } from "@/lib/campaign-sending";
import { Switch, TextAreaField, TextField } from "../../ui";

/**
 * UTM tags for the links of a campaign, or the organisation's defaults for
 * them. Never added to unsubscribe and other Rexo links.
 */
export function UtmFields({
  value,
  onChange,
  error,
  campaignName,
  disabled,
}: {
  value: UtmInput;
  onChange: (value: UtmInput) => void;
  error?: string;
  /** Shown as what an empty campaign tag becomes; omitted on the organisation settings page. */
  campaignName?: string;
  disabled?: boolean;
}) {
  // The domains are edited as text and turned into a list as they are typed.
  const [domainsText, setDomainsText] = useState((value.domains ?? []).join("\n"));
  const set = (patch: Partial<UtmInput>) => onChange({ ...value, ...patch });
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-line p-4">
      <Switch
        label="Add UTM tags to links"
        description="Adds utm_source, utm_medium and utm_campaign to the links in the message, so your website's analytics can show visits from this campaign. Unsubscribe links, the web version and other Rexo links are never changed, and tags already in a link are kept."
        checked={value.enabled}
        onChange={(enabled) => set({ enabled })}
        disabled={disabled}
      />
      {value.enabled ? (
        <>
          <div className="grid gap-5 sm:grid-cols-3">
            <TextField label="Source" value={value.source ?? ""} onChange={(source) => set({ source })} placeholder="newsletter" disabled={disabled} />
            <TextField label="Medium" value={value.medium ?? ""} onChange={(medium) => set({ medium })} placeholder="email" disabled={disabled} />
            <TextField
              label="Campaign"
              optional
              value={value.campaign ?? ""}
              onChange={(campaign) => set({ campaign })}
              placeholder={campaignName ? "From the campaign name" : "Each campaign's name"}
              disabled={disabled}
            />
          </div>
          <TextAreaField
            label="Only links to these domains"
            rows={3}
            value={domainsText}
            onChange={(text) => {
              setDomainsText(text);
              set({ domains: splitDomains(text) });
            }}
            placeholder="shop.example.com"
            hint="One per line; their subdomains count too. Leave empty to tag every web link, including links to other people's sites."
          />
        </>
      ) : null}
      {error ? (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
