/**
 * The installed version, update checks and Update now (/system). Shapes
 * match apps/api/src/system/system.dto.ts; test/contract checks them
 * against the real API.
 */

import type { Http } from "./client";
import type { CommitIds } from "./types";

export interface SystemVersion {
  /** The installed product version, such as 1.0.0. Null on a server installed before the VERSION file, until its next update. */
  installed: string | null;
  /** The commit of the installed source, when known. */
  installedCommit: CommitIds | null;
  /** A release tag, a branch such as main, or local. */
  installedRef: string | null;
  installedSigned: boolean;
  /** release: compared with the newest signed release. branch: with the head of the branch. */
  channel: "release" | "branch";
  /** The newest release tag, or the commit id at the head of the branch. */
  latest: string | null;
  /** The newest product version: the release's, or on a branch its VERSION when higher than the installed one. */
  latestVersion: string | null;
  /** Branch only: the commit at the head of the branch. */
  latestCommit: CommitIds | null;
  /** On a branch: the head is a commit this server does not have. On releases: the newest release is a higher version. */
  updateAvailable: boolean;
  /** Branch only: commits this install does not have yet. */
  newChanges: number | null;
  releaseName: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  checkedAt: string | null;
  checkError: string | null;
  automaticCheck: boolean;
  /** REXO_UPDATE_CHECK=off on the server. */
  checksOffOnServer: boolean;
  nextCheckAt: string | null;
  oneClickAvailable: boolean;
  oneClickReason: "not_installed" | "no_scheduler" | null;
  oneClickMode: "systemd" | "periodic" | null;
}

export type UpdateState = "idle" | "requested" | "running" | "succeeded" | "failed" | "rolled-back";

export interface UpdateStatus {
  state: UpdateState;
  from: string | null;
  to: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  message: string | null;
  requestedAt: string | null;
  requestedBy: string | null;
  /** The version installed right now: 1.2.3, 1.2.3+4be21d0 on a branch, or 4be21d0 when only the commit is known. */
  installed: string;
  /** The last 200 lines of the update's output. */
  log: string[];
}

/** Whether this server signed up for security alerts and release news from rexo.email. */
export interface ReleaseNews {
  email: string | null;
  at: string | null;
  /** failed: rexo.email could not be reached; it is not tried again on its own. */
  status: "sent" | "failed" | null;
}

/* Setup checklist ("Finish setting up"). Shapes match apps/api/src/system/setup-checklist.dto.ts. */

export type SetupItemId =
  | "hostname"
  | "reverse_dns"
  | "firewall"
  | "port25_out"
  | "certificate"
  | "domain"
  | "mailbox"
  | "test_email"
  | "time_sync"
  | "memory";

/** ok: done. warn: needs attention. todo: not started. unknown: could not be checked. */
export type SetupItemStatus = "ok" | "warn" | "todo" | "unknown";

export interface SetupRecord {
  type: "A" | "AAAA" | "PTR";
  name: string;
  value: string;
}

export interface SetupFact {
  label: string;
  value: string;
  ok: boolean | null;
}

export interface SetupItem {
  id: SetupItemId;
  status: SetupItemStatus;
  title: string;
  detail: string;
  fix: string | null;
  facts: SetupFact[];
  records: SetupRecord[];
  ports: number[];
  commands: string[];
  /** live: checked by the API just now. report: from the installer. server: from what Rexo stores. none: nothing to go on. */
  source: "live" | "report" | "server" | "none";
  /** A live check for this item is still running. */
  checking: boolean;
}

export interface SetupDomain {
  id: string;
  name: string;
  displayName: string;
  verified: boolean;
  dnsOk: boolean | null;
  failing: string[];
  dnsCheckedAt: string | null;
}

export interface SetupTestEmail {
  source: "trace" | "owner" | null;
  at: string | null;
  from: string | null;
  to: string | null;
  status: string | null;
  detail: string | null;
}

export interface SetupChecklist {
  hostname: string;
  ipv4: string | null;
  ipv6: string | null;
  report: { state: "ok" | "missing" | "invalid"; problem: string | null; generatedAt: string | null; rexoVersion: string | null };
  items: SetupItem[];
  notes: SetupItem[];
  done: number;
  total: number;
  checkedAt: string | null;
  checking: boolean;
  recheckAfter: string | null;
  hidden: boolean;
  hiddenAt: string | null;
  domain: SetupDomain | null;
  mailbox: { id: string; address: string } | null;
  testEmail: SetupTestEmail;
}

/* Marketing on or off (Server settings). Shapes match apps/api/src/campaigns-switch/campaigns-switch.dto.ts. */

export interface CampaignsSetting {
  enabled: boolean;
  /** Where the value came from. owner: changed in the admin panel. */
  source: "existing-server" | "existing-data" | "installer" | "default" | "owner";
  changedAt: string | null;
  changedBy: string | null;
  /** What is stored. Turning marketing off deletes none of it. */
  kept: { lists: number; subscribers: number; campaigns: number; workflows: number; sendingDomains: number };
}

export function createSystemApi(http: Http) {
  return {
    /** Owner and organisation administrators. */
    version: () => http.get<SystemVersion>("/system/version"),
    /** Owner only. At most once a minute. */
    checkNow: () => http.post<SystemVersion>("/system/version/check"),
    /** Owner only. */
    saveSettings: (automaticCheck: boolean) => http.put<SystemVersion>("/system/version/settings", { body: { automaticCheck } }),
    /** Owner only. */
    updateStatus: (signal?: AbortSignal) => http.get<UpdateStatus>("/system/update/status", { signal }),
    /** Owner only, from the admin panel, with the current password. Updates to the latest version of this server's channel. */
    startUpdate: (currentPassword: string) => http.post<UpdateStatus>("/system/update", { body: { currentPassword } }),
    /** Owner only. */
    news: () => http.get<ReleaseNews>("/system/news"),
    /** Owner only. Signs the caller's own address up; the answer says whether it went. */
    signUpForNews: () => http.post<ReleaseNews>("/system/news"),
    /** Owner only. Answers at once; while `checking` is true, ask again for the live results. */
    setupChecklist: () => http.get<SetupChecklist>("/system/setup-checklist"),
    /** Owner only. Runs the live checks now; at most once every 30 seconds. */
    recheckSetup: () => http.post<SetupChecklist>("/system/setup-checklist/recheck"),
    /** Owner only. Hides the checklist from the dashboard, or shows it again. */
    setSetupHidden: (hidden: boolean) => http.put<SetupChecklist>("/system/setup-checklist/hidden", { body: { hidden } }),
    /** Owner only. Notes that a test message was sent from webmail; 5 times an hour. */
    recordTestEmail: () => http.post<SetupChecklist>("/system/setup-checklist/test-email"),
    /** Owner only. Whether marketing is on, and what is kept. */
    campaigns: () => http.get<CampaignsSetting>("/system/campaigns"),
    /** Owner only. Turns marketing on or off; off deletes nothing. */
    saveCampaigns: (enabled: boolean) => http.put<CampaignsSetting>("/system/campaigns", { body: { enabled } }),
  };
}

export type SystemApi = ReturnType<typeof createSystemApi>;
