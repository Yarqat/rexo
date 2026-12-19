import { describe, expect, it } from "vitest";
import type { RoleGrant } from "./api/types";
import { ssoErrorMessage } from "./identity";
import { CAMPAIGNS_OFF, isMarketingPath, keptSummary, marketingOn, switchedMessage, withoutMarketing } from "./marketing";
import { visibleNav } from "./nav";
import { pageItems } from "./palette/items";

const OWNER: RoleGrant[] = [{ role: "owner", organizationId: null, domainId: null }];
const ORG_ADMIN: RoleGrant[] = [{ role: "org_admin", organizationId: "o1", domainId: null }];
const CAMPAIGNS: RoleGrant[] = [{ role: "campaign_manager", organizationId: "o1", domainId: null }];
const NONE = { lists: 0, subscribers: 0, campaigns: 0, workflows: 0, sendingDomains: 0 };

describe("marketing on or off", () => {
  it("is on unless /auth/me says it is off", () => {
    expect(marketingOn({ campaignsEnabled: true })).toBe(true);
    expect(marketingOn({ campaignsEnabled: false })).toBe(false);
    // An API from before the switch does not send the field.
    expect(marketingOn({})).toBe(true);
    expect(CAMPAIGNS_OFF).toBe("campaigns_off");
  });

  it("removes the Campaigns section from the menu while off, and nothing else", () => {
    for (const roles of [OWNER, ORG_ADMIN]) {
      const on = visibleNav(roles).map((s) => s.id);
      const off = visibleNav(roles, { campaignsOn: false }).map((s) => s.id);
      expect(on).toContain("campaigns");
      expect(off).toEqual(on.filter((id) => id !== "campaigns"));
    }
    // Someone with campaign access only is left with their own account (the API signs them out anyway).
    expect(visibleNav(CAMPAIGNS, { campaignsOn: false }).map((s) => s.id)).toEqual(["account"]);
  });

  it("offers no campaign page in the search window while off", () => {
    const hrefs = (on: boolean) => pageItems(OWNER, on).map((p) => p.href ?? "");
    expect(hrefs(true).some((h) => h.startsWith("/campaigns"))).toBe(true);
    expect(hrefs(false).some((h) => h.startsWith("/campaigns"))).toBe(false);
    expect(hrefs(false)).toContain("/settings");
    // Recent results that lead to campaigns are dropped too.
    const recent = [{ href: "/campaigns/mailings/c1" }, { href: "/campaigns/people?q=sara" }, { href: "/mailboxes" }, {}];
    expect(withoutMarketing(recent, false)).toEqual([{ href: "/mailboxes" }, {}]);
    expect(withoutMarketing(recent, true)).toEqual(recent);
  });

  it("puts Server settings in the Server section, for the owner only", () => {
    const server = visibleNav(OWNER).find((s) => s.id === "server");
    expect(server?.items.at(-1)).toMatchObject({ id: "server-settings", href: "/settings", label: "Server settings" });
    expect(visibleNav(ORG_ADMIN).flatMap((s) => s.items).some((i) => i.id === "server-settings")).toBe(false);
  });

  it("knows which pages close", () => {
    for (const path of ["/campaigns", "/campaigns/mailings", "/campaigns/lists/l1", "/campaigns/people"]) expect(isMarketingPath(path), path).toBe(true);
    for (const path of ["/", "/settings", "/ip-addresses", "/campaignsx", "/account"]) expect(isMarketingPath(path), path).toBe(false);
  });

  it("says what is kept, in plain words", () => {
    expect(keptSummary(NONE)).toBeNull();
    expect(keptSummary({ ...NONE, lists: 1 })).toBe("1 list");
    expect(keptSummary({ ...NONE, lists: 2, subscribers: 1400, campaigns: 3 })).toBe("2 lists, 1,400 subscribers and 3 campaigns");
    expect(keptSummary({ lists: 1, subscribers: 1, campaigns: 1, workflows: 1, sendingDomains: 2 })).toBe("1 list, 1 subscriber, 1 campaign, 1 workflow and 2 sending domains");
    expect(switchedMessage(false)).toMatch(/Nothing was deleted/);
    expect(switchedMessage(true)).toMatch(/back as they were/);
  });

  it("explains a refused single sign-on for campaign access", () => {
    expect(ssoErrorMessage("campaigns_off")).toMatch(/Marketing is turned off on this server/);
  });
});
