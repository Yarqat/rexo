"use client";

import { CalendarClock, CircleCheck, CircleHelp, Info, ListChecks, OctagonAlert, Send, TriangleAlert, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { CheckLevel, PresendCheck } from "@/lib/api/campaign-sending-types";
import type { Campaign } from "@/lib/api/campaigns-types";
import { browserZone, countLevels, formatIn, groupChecks, SECTION_LABEL } from "@/lib/campaign-sending";
import { formatCount, formatDateTime, plural } from "@/lib/format";
import { useAction } from "@/lib/hooks";
import { ConfirmDialog } from "../../dialog";
import { useToast } from "../../toast";
import { Badge, Button, FormError, Notice, type Tone } from "../../ui";
import { TestSendForm } from "../campaigns";

// No red here: what blocks sending is marked with words and a stop icon.
const LEVEL: Record<CheckLevel, { label: string; tone: Tone; icon: LucideIcon }> = {
  block: { label: "Must fix", tone: "warn", icon: OctagonAlert },
  warn: { label: "Worth fixing", tone: "sun", icon: TriangleAlert },
  unknown: { label: "Couldn't check", tone: "neutral", icon: CircleHelp },
  info: { label: "Note", tone: "sky", icon: Info },
  pass: { label: "Fine", tone: "pass", icon: CircleCheck },
};

function ChecksList({ result }: { result: PresendCheck }) {
  const counts = countLevels(result.items);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm" aria-live="polite">
        {counts.block ? <strong>{plural(counts.block, "thing stops", "things stop")} sending. </strong> : <strong>Nothing stops sending. </strong>}
        {counts.warn ? `${plural(counts.warn, "warning")}. ` : ""}
        <span className="text-muted">Checked {formatDateTime(result.checkedAt)}.</span>
      </p>
      {groupChecks(result.items).map((group) => (
        <div key={group.section}>
          <h3 className="label mb-1.5 text-[0.6875rem] text-muted">{SECTION_LABEL[group.section]}</h3>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {group.items.map((item) => {
              const level = LEVEL[item.level];
              return (
                <li key={item.id} className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-start sm:gap-3">
                  <Badge tone={level.tone} icon={level.icon} className="self-start">
                    {level.label}
                  </Badge>
                  <div className="min-w-0 text-sm">
                    <p className="font-semibold">{item.title}</p>
                    {item.detail ? <p className="prose-body mt-0.5 break-words text-muted">{item.detail}</p> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {result.spam.status === "ok" && result.spam.symbols.length > 0 ? (
        <details className="rounded-xl border border-line px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold">
            Why the spam score is {result.spam.score} (the server&apos;s filter treats {result.spam.required} or more as spam)
          </summary>
          <ul className="mt-2 flex flex-col gap-1.5 text-sm">
            {result.spam.symbols.map((s) => (
              <li key={s.name} className="flex justify-between gap-4">
                <span className="min-w-0">{s.description}</span>
                <span className="shrink-0 tabular-nums text-muted">+{s.score}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {result.links.length > 0 ? (
        <details className="rounded-xl border border-line px-4 py-3">
          <summary className="cursor-pointer text-sm font-semibold">{plural(result.links.length, "link")} checked</summary>
          <ul className="mt-2 flex flex-col gap-1.5 text-sm">
            {result.links.map((l) => (
              <li key={l.url} className="flex flex-col gap-0.5 sm:flex-row sm:justify-between sm:gap-4">
                <span className="min-w-0 truncate">{l.url}</span>
                <span className="shrink-0 text-muted">
                  {l.status === "ok" ? "Works" : l.status === "redirect" ? "Moves on" : l.status === "blocked" ? "Not checked" : l.status === "broken" ? "Broken" : "No answer"}
                  {l.detail ? `: ${l.detail}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

/**
 * The last section: a test message, the pre-send check, and the button
 * that sends (or schedules) after a confirmation that sums everything up.
 */
export function CheckAndSend({ campaign, dirty, onChanged }: { campaign: Campaign; dirty: boolean; onChanged: () => void }) {
  const toast = useToast();
  const [result, setResult] = useState<PresendCheck | null>(null);
  const [confirming, setConfirming] = useState(false);
  const check = useAction(api.campaigns.campaigns.checks);
  const mine = browserZone();
  const later = Boolean(campaign.sendAtLocal);
  const action = campaign.localDelivery ? "Schedule in each person's time zone" : later ? "Schedule" : "Send now";

  const run = async (): Promise<PresendCheck | null> => {
    const r = await check.run(campaign.id);
    if (!r.ok) return null;
    setResult(r.value);
    return r.value;
  };

  return (
    <>
      <div className="flex max-w-xl flex-col gap-3">
        <TestSendForm campaign={campaign} />
      </div>
      <div className="flex flex-col gap-4 border-t border-line pt-5">
        {dirty ? (
          <Notice tone="sun" icon={TriangleAlert} title="You have changes that are not saved">
            Save them first: the check and sending use the saved campaign.
          </Notice>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" icon={ListChecks} busy={check.busy && !confirming} disabled={dirty} onClick={() => void run()}>
            {result ? "Check again" : "Run the checks"}
          </Button>
          <Button
            icon={later ? CalendarClock : Send}
            disabled={dirty || (result !== null && !result.ready)}
            busy={check.busy && confirming}
            onClick={async () => {
              setConfirming(true);
              const fresh = await run();
              if (fresh?.ready) return;
              setConfirming(false);
            }}
          >
            {action}
          </Button>
        </div>
        <FormError error={check.error} />
        <p className="text-sm text-muted">
          The check looks at the recipients, the sending domain, the spam score from your server&apos;s own filter, links, pictures, size and the schedule.
          Sending never passes the domain&apos;s daily limit, and a campaign pauses by itself if bounces or spam reports pass safe levels.
        </p>
        {result ? <ChecksList result={result} /> : null}
      </div>
      <ConfirmDialog
        open={confirming && Boolean(result?.ready) && !check.busy}
        onClose={() => setConfirming(false)}
        title={later ? "Schedule this campaign?" : "Send this campaign now?"}
        confirmLabel={action}
        danger={false}
        onConfirm={async () => {
          const input = later ? { localTime: campaign.sendAtLocal, timeZone: campaign.timeZone, localDelivery: campaign.localDelivery } : {};
          await api.campaigns.campaigns.scheduleAt(campaign.id, input);
          toast(later ? "The campaign is scheduled." : "Sending has started.");
          setConfirming(false);
          onChanged();
        }}
      >
        {result ? (
          <dl className="flex flex-col gap-2 text-sm">
            <div>
              <dt className="text-muted">Recipients</dt>
              <dd>
                <strong>{plural(result.summary.total, "person", "people")}</strong>
                <span className="text-muted">
                  {" "}
                  ({formatCount(result.summary.recipients.matched)} on the lists, each once
                  {result.summary.recipients.excluded ? `, ${formatCount(result.summary.recipients.excluded)} excluded` : ""}
                  {result.summary.recipients.capped ? `, ${formatCount(result.summary.recipients.capped)} skipped by the frequency cap` : ""})
                </span>
              </dd>
            </div>
            <div>
              <dt className="text-muted">From</dt>
              <dd className="break-all">{result.summary.sender}</dd>
            </div>
            <div>
              <dt className="text-muted">{result.summary.subjects.length > 1 ? "Subjects" : "Subject"}</dt>
              <dd>
                {result.summary.subjects.map((s) => (
                  <span key={s} className="block font-semibold">
                    {s}
                  </span>
                ))}
              </dd>
            </div>
            <div>
              <dt className="text-muted">When</dt>
              <dd>
                {result.summary.schedule}
                {later ? <span className="block text-muted">Starts {formatIn(result.summary.startAt, mine)} your time.</span> : null}
              </dd>
            </div>
            <div>
              <dt className="text-muted">Done by about</dt>
              <dd>{result.summary.finishAt ? `${formatIn(result.summary.finishAt, mine)} your time` : "More than 60 days at the current limits"}</dd>
            </div>
            <p className="text-muted">This cannot be undone, but it can be paused or cancelled while it is sending.</p>
          </dl>
        ) : (
          <span />
        )}
      </ConfirmDialog>
    </>
  );
}
