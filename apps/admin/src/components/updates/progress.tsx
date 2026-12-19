"use client";

import { CircleAlert, CircleCheck, LoaderCircle, Undo2, WifiOff } from "lucide-react";
import { useEffect, useRef } from "react";
import type { UpdateStatus } from "@/lib/api/system";
import { formatDateTime } from "@/lib/format";
import { helpUrl } from "@/lib/help";
import { HowToFix } from "../help-link";
import { STATE_LABEL, shortVersion, updateInProgress } from "@/lib/updates";
import { Badge, Notice, Spinner, type Tone } from "../ui";

const TONE: Record<UpdateStatus["state"], Tone> = {
  idle: "neutral",
  requested: "sky",
  running: "sky",
  succeeded: "pass",
  failed: "warn",
  "rolled-back": "warn",
};

export function UpdateStateBadge({ status }: { status: UpdateStatus }) {
  const moving = updateInProgress(status.state);
  return (
    <Badge tone={TONE[status.state]} icon={moving ? LoaderCircle : status.state === "succeeded" ? CircleCheck : status.state === "rolled-back" ? Undo2 : status.state === "failed" ? CircleAlert : undefined} className={moving ? "[&_svg]:animate-spin" : undefined}>
      {STATE_LABEL[status.state]}
    </Badge>
  );
}

/** The end of the update's output, kept scrolled to the newest line. */
function LogTail({ lines }: { lines: string[] }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);
  if (lines.length === 0) return null;
  return (
    <div>
      <p className="label mb-1.5 text-[0.6875rem] text-muted">Output from the server (last {lines.length} lines)</p>
      <pre
        ref={ref}
        tabIndex={0}
        aria-label="Update output"
        className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-2xl bg-blush p-4 font-mono text-[0.8125rem] leading-relaxed"
      >
        {lines.join("\n")}
      </pre>
    </div>
  );
}

/**
 * Where an update from the panel stands: waiting for the server, running
 * (with the log), or how it ended. `reconnecting` while the API restarts.
 */
export function UpdateProgress({
  status,
  reconnecting,
  pickupHint,
  waitingLong,
}: {
  status: UpdateStatus;
  reconnecting: boolean;
  pickupHint: string;
  waitingLong: boolean;
}) {
  const from = status.from ? shortVersion(status.from) : null;
  const to = status.to ? shortVersion(status.to) : null;
  return (
    <div className="flex flex-col gap-4" aria-live="polite">
      <div className="flex flex-wrap items-center gap-3">
        <UpdateStateBadge status={status} />
        {from || to ? (
          <span className="nums text-sm text-muted">
            {from ?? "unknown"} → {to ?? "the latest version"}
          </span>
        ) : null}
      </div>

      {reconnecting ? (
        <Notice tone="sky" icon={WifiOff} title="Reconnecting…">
          The services are restarting, so the admin panel cannot reach the server for a moment. This page keeps trying and
          loads the new version when it answers.
        </Notice>
      ) : null}

      {status.state === "requested" ? (
        <p className="prose-body flex items-start gap-2 text-sm text-muted">
          <Spinner className="mt-0.5 size-4 shrink-0" />
          <span>
            Waiting for the server to start the update. {pickupHint}
            {waitingLong ? (
              <>
                {" "}
                If it does not start, check the watcher on the server: <code className="font-mono text-ink">sudo systemctl status rexo-update.path</code>
              </>
            ) : null}
          </span>
        </p>
      ) : null}

      {status.state === "running" ? (
        <p className="prose-body text-sm text-muted">
          Backing up the database, then fetching, rebuilding and restarting. This usually takes a few minutes. You can leave this
          page; the update carries on.
        </p>
      ) : null}

      {status.state === "succeeded" || status.state === "failed" || status.state === "rolled-back" ? (
        <Notice
          tone={status.state === "succeeded" ? "pass" : "warn"}
          icon={status.state === "succeeded" ? CircleCheck : CircleAlert}
          title={status.state === "succeeded" ? "The update finished" : status.state === "rolled-back" ? "The update did not start, so the server went back" : "The update did not finish"}
        >
          <p>{status.message ?? "See the output below for what happened."}</p>
          {status.finishedAt ? <p className="mt-1 text-muted">Finished {formatDateTime(status.finishedAt)}.</p> : null}
          {status.state !== "succeeded" ? (
            <>
              <p className="mt-1 text-muted">An update never touches mail. The output below says what happened and what to do next.</p>
              <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                <HowToFix href={helpUrl("update-failed")} />
                <HowToFix href={helpUrl("logs")} label="Where the logs are" />
              </p>
            </>
          ) : null}
        </Notice>
      ) : null}

      {status.state !== "requested" ? <LogTail lines={status.log} /> : null}
    </div>
  );
}
