/**
 * Marketing on or off for the whole server (lists, segments, campaigns,
 * workflows, sending domains, IP pools for campaigns, address checking and
 * reports). The owner changes it under Server settings; the API answers 409
 * campaigns_off on campaign routes while it is off. Pure helpers, unit tested.
 */

import type { CampaignsSetting } from "./api/system";
import type { Me } from "./api/types";
import { isActivePath } from "./nav";

/** The error code campaign routes answer with while marketing is off. */
export const CAMPAIGNS_OFF = "campaigns_off";

/** On unless the API says it is off (an older API does not send the field). */
export function marketingOn(me: Pick<Me, "campaignsEnabled">): boolean {
  return me.campaignsEnabled !== false;
}

/** Pages that belong to marketing and close while it is off. */
export function isMarketingPath(pathname: string): boolean {
  return isActivePath(pathname, "/campaigns");
}

/** While marketing is off, drops anything that leads to a campaign page (recent searches, for one). */
export function withoutMarketing<T extends { href?: string }>(items: T[], campaignsOn: boolean): T[] {
  if (campaignsOn) return items;
  return items.filter((item) => !item.href || !isMarketingPath(item.href.split(/[?#]/)[0]));
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

/** "2 lists, 140 subscribers and 3 campaigns", or null when nothing is stored. */
export function keptSummary(kept: CampaignsSetting["kept"]): string | null {
  const parts = [
    kept.lists ? count(kept.lists, "list") : null,
    kept.subscribers ? count(kept.subscribers, "subscriber") : null,
    kept.campaigns ? count(kept.campaigns, "campaign") : null,
    kept.workflows ? count(kept.workflows, "workflow") : null,
    kept.sendingDomains ? count(kept.sendingDomains, "sending domain") : null,
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** What the switch's toast says after a change. */
export function switchedMessage(enabled: boolean): string {
  return enabled
    ? "Marketing is on. Campaigns, lists and workflows are back as they were."
    : "Marketing is off. Nothing was deleted; turn it on again to carry on where you left off.";
}
