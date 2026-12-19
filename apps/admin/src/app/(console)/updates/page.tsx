"use client";

import { BadgeCheck, CircleAlert, CircleArrowUp, CircleCheck, ExternalLink, MailCheck, RefreshCw, RotateCcw, TerminalSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useMe } from "@/components/auth";
import { FormDialog } from "@/components/dialog";
import { DeniedState, ErrorState, LoadingState } from "@/components/states";
import { useToast } from "@/components/toast";
import { UpdateProgress } from "@/components/updates/progress";
import { Badge, Button, Card, CardHeader, CopyValue, DefinitionList, FormError, Notice, PageHeader, PasswordField, Switch } from "@/components/ui";
import { api } from "@/lib/api";
import { type ApiError, toApiError } from "@/lib/api/client";
import type { SystemVersion, UpdateStatus } from "@/lib/api/system";
import { formatDate, formatDateTime, relativeTime } from "@/lib/format";
import { changelogUrl } from "@/lib/help";
import { useAction, useQuery } from "@/lib/hooks";
import { can } from "@/lib/permissions";
import {
  buildIdentity,
  installedLabel,
  latestLabel,
  pickupHint,
  plainCount,
  pollDelay,
  productName,
  shouldReload,
  upToDate,
  updateFinished,
  updateInProgress,
} from "@/lib/updates";

const UPDATE_COMMAND = "sudo rexo update";
/** On a systemd server a request is picked up within seconds; after this, say where to look. */
const WAITING_LONG_MS = 2 * 60 * 1000;

/** "Rexo 1.0.0", the short commit small beside it, and where it came from. */
function InstalledValue({ version }: { version: SystemVersion }) {
  const commit = version.installedCommit;
  // A release's ref is its own tag (v1.0.0): saying "from v1.0.0" would repeat the version.
  const ref = version.installedRef && version.installedRef !== `v${version.installed}` && version.installedRef !== version.installed ? version.installedRef : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="nums font-medium">{version.installed ? productName(version.installed) : "Rexo"}</span>
      {commit ? (
        <span className="nums text-xs text-muted" title={`Commit ${commit.full}`}>
          {version.installed ? commit.short : `commit ${commit.short}`}
        </span>
      ) : null}
      {ref ? <span className="text-sm text-muted">from {ref}</span> : null}
      {version.installedSigned ? (
        <Badge tone="pass" icon={BadgeCheck}>
          Signed release
        </Badge>
      ) : null}
    </span>
  );
}

function LatestValue({ version }: { version: SystemVersion }) {
  if (!version.latest) return <span className="text-muted">{version.checkedAt ? "No release published yet" : "Not checked yet"}</span>;
  const label = latestLabel(version);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="nums font-medium">{label.charAt(0).toUpperCase() + label.slice(1)}</span>
      {version.updateAvailable ? (
        <Badge tone="sun" icon={CircleArrowUp}>
          {version.newChanges ? plainCount(version.newChanges, "new change") : "Update available"}
        </Badge>
      ) : (
        <Badge tone="pass" icon={CircleCheck}>
          Up to date
        </Badge>
      )}
    </span>
  );
}

function VersionCard({ version, onChanged }: { version: SystemVersion; onChanged: () => void }) {
  const toast = useToast();
  const check = useAction(() => api.system.checkNow());
  const run = async () => {
    const result = await check.run();
    if (result.ok) {
      toast(result.value.checkError ? `GitHub did not answer: ${result.value.checkError}` : result.value.updateAvailable ? "Checked. A newer version is available." : "Checked. This server is up to date.");
      onChanged();
    } else {
      toast(result.error.message, "error");
    }
  };
  const lastChecked = version.checkedAt ? `${relativeTime(version.checkedAt)} (${formatDateTime(version.checkedAt)})` : "Never";
  return (
    <Card>
      <CardHeader
        title="Version"
        description={version.channel === "branch" ? "No signed release is published yet, so this server follows the development version on GitHub." : "Compared with the newest signed release on GitHub."}
        actions={
          <>
            {/* What changed, in plain words, on the website's changelog (not GitHub). */}
            <a
              href={changelogUrl(version.updateAvailable ? version.latestVersion : version.installed)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line-strong bg-surface px-3.5 text-[0.8125rem] font-semibold hover:border-ink"
            >
              {version.updateAvailable ? "See what's new" : "What's in this version"}
              <ExternalLink className="size-3.5" aria-hidden />
              <span className="sr-only">(opens the changelog on rexo.email in a new tab)</span>
            </a>
            <Button variant="outline" size="sm" icon={RefreshCw} busy={check.busy} disabled={version.checksOffOnServer} onClick={() => void run()}>
              Check now
            </Button>
          </>
        }
      />
      <div className="flex flex-col gap-4 px-5 pb-5 pt-4 sm:px-6">
        {version.checkError ? (
          <Notice tone="warn" icon={CircleAlert} title="The last check did not get an answer">
            {version.checkError} What is shown here is the last answer GitHub gave.
          </Notice>
        ) : null}
        <DefinitionList
          items={[
            { term: "Installed", value: <InstalledValue version={version} /> },
            { term: "Latest", value: <LatestValue version={version} /> },
            { term: version.channel === "branch" ? "Last change" : "Released", value: version.publishedAt ? formatDate(version.publishedAt) : "Unknown" },
            { term: "Last checked", value: lastChecked },
          ]}
        />
      </div>
    </Card>
  );
}

function AutomaticCheckCard({ version, onChanged }: { version: SystemVersion; onChanged: () => void }) {
  const toast = useToast();
  const save = useAction((enabled: boolean) => api.system.saveSettings(enabled));
  return (
    <Card>
      <CardHeader title="Automatic check" />
      <div className="flex flex-col gap-4 px-5 pb-5 pt-4 sm:px-6">
        <Switch
          label="Check for new versions every 6 hours"
          description="The server asks GitHub for the latest version of Rexo every 6 hours. The request is a plain question to GitHub: nothing about this server, its domains or its mail is sent."
          checked={version.automaticCheck}
          disabled={version.checksOffOnServer}
          busy={save.busy}
          onChange={async (enabled) => {
            const result = await save.run(enabled);
            if (result.ok) {
              toast(enabled ? "Automatic checks are on." : "Automatic checks are off. Check now still works.");
              onChanged();
            } else {
              toast(result.error.message, "error");
            }
          }}
        />
        {version.checksOffOnServer ? (
          <Notice tone="neutral" title="Turned off on the server">
            <p>
              <code className="font-mono">REXO_UPDATE_CHECK=off</code> is set in <code className="font-mono">/opt/rexo/.env</code>, so this server never asks
              GitHub. Remove that line and run <code className="font-mono">sudo rexo restart api</code> to allow checks again.
            </p>
          </Notice>
        ) : version.nextCheckAt ? (
          <p className="text-sm text-muted">Next check: {formatDateTime(version.nextCheckAt)}.</p>
        ) : null}
      </div>
    </Card>
  );
}

function ReleaseNewsCard() {
  const me = useMe();
  const toast = useToast();
  const news = useQuery("release-news", () => api.system.news());
  const signUp = useAction(() => api.system.signUpForNews());
  const run = async () => {
    const result = await signUp.run();
    if (!result.ok) {
      toast(result.error.message, "error");
      return;
    }
    toast(result.value.status === "sent" ? `Signed up ${result.value.email ?? me.admin.email}.` : "The sign-up could not be sent. Try again later.", result.value.status === "sent" ? undefined : "error");
    news.reload();
  };
  const state = news.data;
  return (
    <Card>
      <CardHeader
        title="Release news and security alerts"
        description="Emails from rexo.email when a new version is out or a security fix needs installing."
        actions={
          state && state.status !== "sent" ? (
            <Button variant="outline" size="sm" icon={MailCheck} busy={signUp.busy} onClick={() => void run()}>
              {state.status === "failed" ? "Try again" : `Sign up ${me.admin.email}`}
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-3 px-5 pb-5 pt-4 sm:px-6">
        {news.error ? (
          <ErrorState error={news.error} onRetry={news.reload} compact />
        ) : !state ? (
          <LoadingState compact />
        ) : state.status === "sent" ? (
          <p className="flex items-center gap-2 text-[0.95rem]">
            <Badge tone="pass" icon={CircleCheck}>
              Signed up
            </Badge>
            <span>
              {state.email}
              {state.at ? `, since ${formatDate(state.at)}` : ""}.
            </span>
          </p>
        ) : state.status === "failed" ? (
          <Notice tone="warn" icon={CircleAlert} title="The sign-up could not be sent">
            {state.email} was to be signed up{state.at ? ` on ${formatDateTime(state.at)}` : ""}, but rexo.email could not be reached. It is not tried
            again on its own.
          </Notice>
        ) : (
          <p className="text-[0.95rem]">This server is not signed up.</p>
        )}
        <p className="prose-body text-sm text-muted">
          Signing up sends only the address and the Rexo version to rexo.email. To stop the emails, use the unsubscribe link in any of them.
        </p>
      </div>
    </Card>
  );
}

function ConfirmUpdate({
  open,
  version,
  onClose,
  onStarted,
}: {
  open: boolean;
  version: SystemVersion;
  onClose: () => void;
  onStarted: (status: UpdateStatus) => void;
}) {
  const [password, setPassword] = useState("");
  const [missing, setMissing] = useState(false);
  const start = useAction((currentPassword: string) => api.system.startUpdate(currentPassword));
  const close = () => {
    setPassword("");
    setMissing(false);
    start.reset();
    onClose();
  };
  const submit = async () => {
    if (!password) {
      setMissing(true);
      return;
    }
    const result = await start.run(password);
    if (result.ok) {
      setPassword("");
      onStarted(result.value);
    }
  };
  const target = version.updateAvailable && version.latest ? latestLabel(version) : "the latest version";
  // Nothing newer: the same request rebuilds what is installed (rexo update finds nothing newer).
  const rebuild = upToDate(version);
  return (
    <FormDialog
      open={open}
      onClose={close}
      onSubmit={() => void submit()}
      title={rebuild ? "Rebuild Rexo?" : "Update Rexo now?"}
      submitLabel={rebuild ? "Rebuild" : "Update now"}
      busy={start.busy}
    >
      <div className="prose-body flex flex-col gap-3 text-[0.95rem] text-ink/85">
        {rebuild ? (
          <p>
            This server already runs the latest version, <strong className="font-semibold text-ink">{installedLabel(version)}</strong>. Rebuilding
            restarts the mail services for a minute or two. It does exactly what <code className="font-mono text-sm">{UPDATE_COMMAND}</code> does.
          </p>
        ) : (
          <p>
            The server updates from <strong className="font-semibold text-ink">{installedLabel(version)}</strong> to{" "}
            <strong className="font-semibold text-ink">{target}</strong>, exactly as <code className="font-mono text-sm">{UPDATE_COMMAND}</code> would.
          </p>
        )}
        <ul className="list-disc space-y-1.5 pl-5">
          <li>The database is backed up first.</li>
          <li>The services restart, which takes a minute or two. Webmail and mail apps disconnect briefly and reconnect by themselves.</li>
          <li>If the {rebuild ? "rebuilt" : "new"} version does not start, the server goes back to the version it has now on its own.</li>
          <li>Mail is never touched: no message is moved, changed or deleted.</li>
        </ul>
      </div>
      <PasswordField
        label="Your current password"
        value={password}
        onChange={(value) => {
          setPassword(value);
          setMissing(false);
        }}
        autoComplete="current-password"
        error={missing ? "Enter your current password." : start.error?.fields.currentPassword}
        hint="Updating restarts every service, so your password is asked for again."
      />
      <FormError error={start.error} known={["currentPassword"]} />
    </FormDialog>
  );
}

function UpdateCard({
  version,
  status,
  reconnecting,
  waitingLong,
  onUpdate,
}: {
  version: SystemVersion;
  status: UpdateStatus | undefined;
  reconnecting: boolean;
  waitingLong: boolean;
  onUpdate: () => void;
}) {
  const busy = status ? updateInProgress(status.state) : false;
  const showProgress = status && status.state !== "idle";
  const current = upToDate(version);
  return (
    <Card>
      <CardHeader
        title="Update"
        description="Updates this server to the latest version of its channel. The database is backed up first, and mail is never touched."
        actions={
          current && !busy ? (
            <>
              <Button variant="ghost" size="sm" icon={RotateCcw} disabled={!version.oneClickAvailable} onClick={onUpdate} className="text-muted hover:text-ink">
                Rebuild anyway
              </Button>
              <button
                type="button"
                disabled
                className="inline-flex h-10 shrink-0 cursor-default items-center gap-2 whitespace-nowrap rounded-full bg-pass-tint px-4 text-sm font-semibold text-pass"
              >
                <CircleCheck className="size-4" aria-hidden />
                You&apos;re up to date
              </button>
            </>
          ) : (
            <Button icon={CircleArrowUp} disabled={!version.oneClickAvailable || busy} busy={busy} onClick={onUpdate}>
              Update now
            </Button>
          )
        }
      />
      <div className="flex flex-col gap-5 px-5 pb-5 pt-4 sm:px-6">
        {!version.oneClickAvailable ? (
          <Notice tone="sky" icon={TerminalSquare} title={version.oneClickReason === "no_scheduler" ? "Updates cannot be started from here on this server" : "Updates from here are not turned on yet"}>
            {version.oneClickReason === "no_scheduler" ? (
              <p>This server has neither systemd nor Alpine&apos;s periodic jobs, so the admin panel cannot start an update. Update from a terminal on the server instead.</p>
            ) : (
              <p>
                Run <code className="font-mono">{UPDATE_COMMAND}</code> on the server once to turn on updates from here.
              </p>
            )}
          </Notice>
        ) : null}
        {showProgress && status ? (
          <UpdateProgress status={status} reconnecting={reconnecting} pickupHint={pickupHint(version.oneClickMode)} waitingLong={waitingLong && version.oneClickMode === "systemd"} />
        ) : null}
        <CopyValue label={version.oneClickAvailable ? "Or update from a terminal on the server" : "Run on the server"} value={UPDATE_COMMAND} copyLabel="Copy the update command" />
      </div>
    </Card>
  );
}

export default function UpdatesPage() {
  const me = useMe();
  const toast = useToast();
  const allowed = can(me.roles, "services");
  const version = useQuery(allowed ? "updates-version" : null, () => api.system.version());
  const [status, setStatus] = useState<UpdateStatus>();
  const [statusError, setStatusError] = useState<ApiError>();
  const [reconnecting, setReconnecting] = useState(false);
  const [waitingLong, setWaitingLong] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /** Bumped to start following an update again (after Update now). */
  const [follow, setFollow] = useState(0);
  const versionAtLoad = useRef<string | null>(null);
  const reloadVersion = version.reload;

  // The panel's own version when this page opened, to notice the new one after an update.
  useEffect(() => {
    let live = true;
    api.health().then(
      (health) => {
        if (live && versionAtLoad.current === null) versionAtLoad.current = buildIdentity(health);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  // The banner's Update now opens the confirmation here.
  useEffect(() => {
    if (!allowed || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("confirm") === "1") {
      window.history.replaceState(null, "", window.location.pathname);
      queueMicrotask(() => setConfirming(true));
    }
  }, [allowed]);

  // Status: loaded once, then followed while an update waits or runs. Failures
  // while following mean the API is restarting: keep trying, more slowly.
  useEffect(() => {
    if (!allowed) return;
    let live = true;
    let failures = 0;
    let following = follow > 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finished = async (next: UpdateStatus) => {
      reloadVersion();
      try {
        const health = await api.health();
        if (live && shouldReload(next.state, versionAtLoad.current, buildIdentity(health))) {
          setReloading(true);
          timer = setTimeout(() => window.location.reload(), 1500);
        }
      } catch {
        // The result is on screen either way.
      }
    };
    const run = async () => {
      try {
        const next = await api.system.updateStatus();
        if (!live) return;
        failures = 0;
        setReconnecting(false);
        setStatusError(undefined);
        setStatus(next);
        setWaitingLong(next.state === "requested" && next.requestedAt !== null && Date.now() - Date.parse(next.requestedAt) > WAITING_LONG_MS);
        if (updateInProgress(next.state)) {
          following = true;
          timer = setTimeout(() => void run(), pollDelay(0));
        } else if (following && updateFinished(next.state)) {
          following = false;
          void finished(next);
        }
      } catch (caught) {
        if (!live) return;
        const error = toApiError(caught);
        if (!following || error.isUnauthorized || error.isForbidden) {
          setStatusError(error);
          return;
        }
        failures += 1;
        setReconnecting(true);
        timer = setTimeout(() => void run(), pollDelay(failures));
      }
    };
    void run();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [allowed, follow, reloadVersion]);

  return (
    <>
      <PageHeader
        icon={CircleArrowUp}
        tone="sun"
        title="Updates"
        description="Which version of Rexo this server runs, whether a newer one is out, and updating to it."
      />
      {!allowed ? (
        <Card>
          <DeniedState what="Only the server owner can update Rexo." />
        </Card>
      ) : version.error ? (
        <Card>
          <ErrorState error={version.error} onRetry={version.reload} />
        </Card>
      ) : !version.data ? (
        <Card>
          <LoadingState />
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {reloading ? (
            <Notice tone="pass" icon={CircleCheck} title="Loading the new version of the admin panel…" />
          ) : null}
          <VersionCard version={version.data} onChanged={version.reload} />
          {statusError ? (
            <Card>
              <ErrorState error={statusError} onRetry={() => setFollow((n) => n + 1)} />
            </Card>
          ) : (
            <UpdateCard version={version.data} status={status} reconnecting={reconnecting} waitingLong={waitingLong} onUpdate={() => setConfirming(true)} />
          )}
          <AutomaticCheckCard version={version.data} onChanged={version.reload} />
          <ReleaseNewsCard />
          <ConfirmUpdate
            open={confirming && version.data.oneClickAvailable}
            version={version.data}
            onClose={() => setConfirming(false)}
            onStarted={(started) => {
              setConfirming(false);
              setStatus(started);
              toast("Update asked for. The server starts it shortly.");
              setFollow((n) => n + 1);
            }}
          />
        </div>
      )}
    </>
  );
}
