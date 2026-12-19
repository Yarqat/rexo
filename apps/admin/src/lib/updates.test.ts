import { describe, expect, it } from "vitest";
import type { SystemVersion } from "./api/system";
import {
  BANNER_DISMISS_MS,
  bannerDismissed,
  bannerText,
  buildIdentity,
  dismissValue,
  installedLabel,
  latestLabel,
  pickupHint,
  pollDelay,
  productName,
  shortVersion,
  shouldReload,
  showBanner,
  sidebarVersion,
  upToDate,
  updateFinished,
  updateInProgress,
} from "./updates";

const SHA_A = "3f2a9c1".padEnd(40, "0");
const SHA_B = "4be21d0".padEnd(40, "1");
const commit = (full: string) => ({ full, short: full.slice(0, 7) });

function version(fields: Partial<SystemVersion> = {}): SystemVersion {
  return {
    installed: "1.2.0",
    installedCommit: null,
    installedRef: "v1.2.0",
    installedSigned: true,
    channel: "release",
    latest: "v1.3.0",
    latestVersion: "1.3.0",
    latestCommit: null,
    updateAvailable: true,
    newChanges: null,
    releaseName: "Rexo v1.3.0",
    releaseUrl: "https://github.com/Yarqat/rexo/releases/tag/v1.3.0",
    publishedAt: "2026-12-18T09:00:00Z",
    checkedAt: "2026-12-19T10:00:00Z",
    checkError: null,
    automaticCheck: true,
    checksOffOnServer: false,
    nextCheckAt: "2026-12-19T16:00:00Z",
    oneClickAvailable: true,
    oneClickReason: null,
    oneClickMode: "systemd",
    ...fields,
  };
}

describe("version wording", () => {
  it("never shows a whole commit id", () => {
    expect(shortVersion(SHA_A)).toBe("3f2a9c1");
    expect(shortVersion("1.2.0")).toBe("1.2.0");
    expect(shortVersion("v1.2.0")).toBe("1.2.0");
    expect(shortVersion("1.0.0+3f2a9c1")).toBe("1.0.0 (3f2a9c1)");
    expect(shortVersion(null)).toBe("unknown");
    expect(productName("1.0.0")).toBe("Rexo 1.0.0");
    expect(productName(SHA_A)).toBe("Rexo 3f2a9c1");
    expect(productName(null)).toBe("Rexo");
  });

  it("puts the version in the sidebar and keeps the commit for the tooltip", () => {
    expect(sidebarVersion({ version: "1.0.0", commit: commit(SHA_A) })).toEqual({ label: "Rexo 1.0.0", commit: "3f2a9c1" });
    expect(sidebarVersion({ version: "1.0.0", commit: null })).toEqual({ label: "Rexo 1.0.0", commit: null });
    // A server that knows only its commit (installed before the VERSION file): the name alone, the commit on hover.
    expect(sidebarVersion({ version: null, commit: commit(SHA_A) })).toEqual({ label: "Rexo", commit: "3f2a9c1" });
    expect(sidebarVersion({ version: null, commit: null })).toBeNull();
    expect(sidebarVersion(undefined)).toBeNull();
  });

  it("names the installed and the latest version", () => {
    expect(installedLabel(version())).toBe("Rexo 1.2.0");
    expect(installedLabel(version({ installed: null, installedCommit: commit(SHA_A) }))).toBe("Rexo, commit 3f2a9c1");
    expect(latestLabel(version())).toBe("Rexo 1.3.0");
    const branch = version({ channel: "branch", installed: "1.0.0", installedCommit: commit(SHA_A), latest: SHA_B, latestVersion: null, latestCommit: commit(SHA_B), releaseName: "main" });
    expect(latestLabel(branch)).toBe("newest changes on main (4be21d0)");
    expect(latestLabel({ ...branch, latestVersion: "1.1.0" })).toBe("Rexo 1.1.0 (4be21d0)");
    expect(latestLabel({ ...branch, latest: null })).toBe("unknown");
  });

  it("says what is available and what is installed", () => {
    expect(bannerText(version())).toBe("Rexo 1.3.0 is available. You have Rexo 1.2.0.");
    const branch = version({ channel: "branch", installed: "1.0.0", installedCommit: commit(SHA_A), latest: SHA_B, latestVersion: null, latestCommit: commit(SHA_B), releaseName: "main", newChanges: 3 });
    expect(bannerText(branch)).toBe("A new version of Rexo is available: the newest changes on main (4be21d0), with 3 new changes. You have Rexo 1.0.0.");
    expect(bannerText({ ...branch, newChanges: 1 })).toContain("with 1 new change.");
    expect(bannerText({ ...branch, newChanges: null, latestVersion: "1.1.0" })).toBe("Rexo 1.1.0 (4be21d0) is available. You have Rexo 1.0.0.");
    expect(bannerText({ ...branch, installed: null })).toContain("You have Rexo, commit 3f2a9c1.");
  });

  it("rests the Update button only when a check found nothing newer", () => {
    expect(upToDate(version())).toBe(false);
    expect(upToDate(version({ updateAvailable: false }))).toBe(true);
    // Never checked: not claimed to be up to date.
    expect(upToDate(version({ updateAvailable: false, latest: null }))).toBe(false);
  });
});

describe("the banner", () => {
  const now = Date.UTC(2026, 11, 19, 12);

  it("shows only when an update is available", () => {
    expect(showBanner(version(), "", now)).toBe(true);
    expect(showBanner(version({ updateAvailable: false }), "", now)).toBe(false);
    expect(showBanner(undefined, "", now)).toBe(false);
  });

  it("stays hidden for 24 hours after it is dismissed, unless a newer version appears", () => {
    const stored = dismissValue("v1.3.0", now);
    expect(bannerDismissed(stored, "v1.3.0", now + 60_000)).toBe(true);
    expect(showBanner(version(), stored, now + BANNER_DISMISS_MS - 1)).toBe(false);
    expect(showBanner(version(), stored, now + BANNER_DISMISS_MS)).toBe(true);
    expect(showBanner(version({ latest: "v1.4.0" }), stored, now + 60_000)).toBe(true);
    expect(bannerDismissed("garbage", "v1.3.0", now)).toBe(false);
  });
});

describe("the progress view", () => {
  it("knows which states are still moving", () => {
    expect(updateInProgress("requested")).toBe(true);
    expect(updateInProgress("running")).toBe(true);
    expect(updateInProgress("succeeded")).toBe(false);
    expect(updateFinished("rolled-back")).toBe(true);
    expect(updateFinished("idle")).toBe(false);
  });

  it("backs off while the API is restarting", () => {
    expect(pollDelay(0)).toBe(2000);
    expect(pollDelay(1)).toBe(4000);
    expect(pollDelay(2)).toBe(8000);
    expect(pollDelay(10)).toBe(15000);
  });

  it("reloads only after a good update has put a new version in place", () => {
    expect(shouldReload("succeeded", "v1.2.0", "v1.3.0")).toBe(true);
    expect(shouldReload("succeeded", "v1.2.0", "v1.2.0")).toBe(false);
    expect(shouldReload("rolled-back", "v1.2.0", "v1.3.0")).toBe(false);
    expect(shouldReload("succeeded", null, "v1.3.0")).toBe(false);
    // On a branch the version often stays the same while the commit moves on.
    const before = buildIdentity({ version: "1.0.0", commit: commit(SHA_A) });
    expect(shouldReload("succeeded", before, buildIdentity({ version: "1.0.0", commit: commit(SHA_B) }))).toBe(true);
    expect(shouldReload("succeeded", before, buildIdentity({ version: "1.0.0", commit: commit(SHA_A) }))).toBe(false);
  });

  it("says how soon the server starts", () => {
    expect(pickupHint("systemd")).toContain("within a few seconds");
    expect(pickupHint("periodic")).toContain("15 minutes");
  });
});
