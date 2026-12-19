/**
 * Wording and small decisions for the update banner and the Updates page,
 * kept apart from the components so they can be tested on their own.
 */

import type { SystemVersion, UpdateState } from "./api/system";
import type { CommitIds, Health } from "./api/types";

const COMMIT_RE = /^[0-9a-f]{40}$/;
const RELEASE_TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

/**
 * A version as the installer records it, for people: a commit id by its
 * first 7 characters as GitHub shows it, "1.2.3+4be21d0" as "1.2.3
 * (4be21d0)", a release tag without its "v". Anything else as it is.
 */
export function shortVersion(version: string | null | undefined): string {
  if (!version) return "unknown";
  if (COMMIT_RE.test(version)) return version.slice(0, 7);
  if (RELEASE_TAG_RE.test(version)) return version.slice(1);
  const plus = /^(.+)\+([0-9a-f]{7,40})$/.exec(version);
  if (plus) return `${plus[1]} (${plus[2].slice(0, 7)})`;
  return version;
}

/** "Rexo 1.0.0"; "Rexo" alone when the version is not known (the commit is then shown apart). */
export function productName(version: string | null | undefined): string {
  return version ? `Rexo ${shortVersion(version)}` : "Rexo";
}

/** The sidebar's line: "Rexo 1.0.0", with the short commit kept for the tooltip only. */
export function sidebarVersion(health: Pick<Health, "version" | "commit"> | undefined): { label: string; commit: string | null } | null {
  if (!health || (!health.version && !health.commit)) return null;
  return { label: productName(health.version), commit: health.commit?.short ?? null };
}

/** What identifies the running build: the version and the commit, so a rebuild of a new commit on the same version is noticed. */
export function buildIdentity(health: Pick<Health, "version" | "commit">): string {
  return `${health.version ?? ""}+${health.commit?.full ?? ""}`;
}

/** "Rexo 1.0.0", or "Rexo, commit 3f2a9c1" for a server that knows only its commit. */
export function installedLabel(version: Pick<SystemVersion, "installed" | "installedCommit">): string {
  if (version.installed) return productName(version.installed);
  return version.installedCommit ? `Rexo, commit ${version.installedCommit.short}` : "Rexo, version unknown";
}

function shortCommit(commit: CommitIds | null, latest: string | null): string | null {
  return commit?.short ?? (latest && COMMIT_RE.test(latest) ? latest.slice(0, 7) : null);
}

/**
 * "Rexo 1.3.0" for a release; on a branch "newest changes on main (4be21d0)",
 * or "Rexo 1.1.0 (4be21d0)" when the branch carries a higher version.
 */
export function latestLabel(version: Pick<SystemVersion, "channel" | "latest" | "latestVersion" | "latestCommit" | "releaseName">): string {
  if (!version.latest) return "unknown";
  if (version.channel === "branch") {
    const commit = shortCommit(version.latestCommit, version.latest);
    const suffix = commit ? ` (${commit})` : "";
    if (version.latestVersion) return `Rexo ${version.latestVersion}${suffix}`;
    return `newest changes on ${version.releaseName ?? "main"}${suffix}`;
  }
  return productName(version.latestVersion ?? version.latest);
}

/** Checked, and nothing newer than what is installed: the Update button rests. */
export function upToDate(version: Pick<SystemVersion, "updateAvailable" | "latest">): boolean {
  return !version.updateAvailable && Boolean(version.latest);
}

export function plainCount(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The banner's sentence: "Rexo 1.3.0 is available. You have Rexo 1.2.0." */
export function bannerText(version: SystemVersion): string {
  const extra = version.channel === "branch" && version.newChanges ? `, with ${plainCount(version.newChanges, "new change")}` : "";
  const latest = latestLabel(version);
  const lead = latest.startsWith("Rexo ") ? `${latest} is available` : `A new version of Rexo is available: the ${latest}`;
  return `${lead}${extra}. You have ${installedLabel(version)}.`;
}

export const BANNER_DISMISS_KEY = "rexo-admin-update-banner";
export const BANNER_DISMISS_MS = 24 * 60 * 60 * 1000;

/** What is stored when the banner is dismissed: the version it was about and when. */
export function dismissValue(latest: string, now: number = Date.now()): string {
  return `${latest}|${now}`;
}

/** Hidden for 24 hours after it was dismissed, unless a newer version has appeared since. */
export function bannerDismissed(stored: string, latest: string, now: number = Date.now()): boolean {
  const bar = stored.lastIndexOf("|");
  if (bar < 1) return false;
  const when = Number(stored.slice(bar + 1));
  return stored.slice(0, bar) === latest && Number.isFinite(when) && now - when >= 0 && now - when < BANNER_DISMISS_MS;
}

export function showBanner(version: SystemVersion | undefined, stored: string, now: number = Date.now()): boolean {
  if (!version || !version.updateAvailable || !version.latest) return false;
  return !bannerDismissed(stored, version.latest, now);
}

/** Waiting, starting or running: the progress view keeps polling. */
export function updateInProgress(state: UpdateState): boolean {
  return state === "requested" || state === "running";
}

export function updateFinished(state: UpdateState): boolean {
  return state === "succeeded" || state === "failed" || state === "rolled-back";
}

/** Milliseconds before the next status poll: every 2 seconds, backing off to 15 while the API does not answer. */
export function pollDelay(failures: number): number {
  if (failures <= 0) return 2000;
  return Math.min(2000 * 2 ** failures, 15000);
}

export const STATE_LABEL: Record<UpdateState, string> = {
  idle: "No update started here yet",
  requested: "Waiting for the server to start",
  running: "Updating",
  succeeded: "Updated",
  failed: "Did not finish",
  "rolled-back": "Went back to the previous version",
};

/** How soon the server starts an update after Update now. */
export function pickupHint(mode: SystemVersion["oneClickMode"]): string {
  return mode === "periodic"
    ? "This server looks for update requests every 15 minutes, so it can take up to 15 minutes to start."
    : "The server starts it within a few seconds.";
}

/**
 * After a good update the panel itself was rebuilt: load the new one once
 * the API answers with a build (buildIdentity) other than the one this page
 * started with.
 */
export function shouldReload(state: UpdateState, versionAtLoad: string | null, versionNow: string | null): boolean {
  return state === "succeeded" && Boolean(versionAtLoad) && Boolean(versionNow) && versionAtLoad !== versionNow;
}
