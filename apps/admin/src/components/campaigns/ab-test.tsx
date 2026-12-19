"use client";

import { CircleAlert, Clock, FlaskConical, Plus, Trophy, X } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { AbReport, AbResult, AbTest, AbTestInput, Campaign, CampaignInput, WinnerBy } from "@/lib/api/campaigns-types";
import {
  abProblem,
  aheadBasis,
  chooseHoursProblem,
  DEFAULT_CHOOSE_HOURS,
  deadlineLine,
  letter,
  MAX_CHOOSE_HOURS,
  MIN_CHOOSE_HOURS,
  splitSummary,
  WINNER_OPTIONS,
} from "@/lib/campaign-segments";
import { formatCount, formatDateTime } from "@/lib/format";
import { ConfirmDialog } from "../dialog";
import { useToast } from "../toast";
import { Badge, Button, IconButton, Notice, SelectField, Switch, TextField } from "../ui";
import { rate } from "./common";

/** The editor's input for a campaign's saved test. */
export function abInputOf(ab: AbTest | null): AbTestInput | null {
  if (!ab) return null;
  return {
    variants: ab.variants.map((v) => ({ subject: v.subject, fromName: v.fromName })),
    testPercent: ab.testPercent,
    waitHours: ab.waitHours,
    winnerBy: ab.winnerBy,
    chooseHours: ab.chooseHours,
  };
}

/** Problems in the test settings, for the editor's checks before saving. */
export function abError(value: CampaignInput): string | null {
  if (!value.abTest) return null;
  const problem = abProblem(value.abTest, Boolean(value.trackClicks), Boolean(value.trackOpens));
  if (problem) return problem;
  const percent = value.abTest.testPercent ?? 20;
  const hours = value.abTest.waitHours ?? 4;
  if (value.abTest.winnerBy !== "split" && (!Number.isInteger(percent) || percent < 10 || percent > 50)) return "Choose a test group of 10 to 50 percent.";
  if (value.abTest.winnerBy !== "split" && value.abTest.winnerBy !== "manual" && (!Number.isInteger(hours) || hours < 1 || hours > 72)) {
    return "Wait 1 to 72 hours before picking the winner.";
  }
  if (value.abTest.winnerBy === "manual") return chooseHoursProblem(value.abTest.chooseHours);
  return null;
}

function numberOr(text: string): number {
  return text.trim() === "" ? Number.NaN : Number(text);
}

/**
 * "Test subject lines" in the campaign editor: 2 to 4 subjects (each with
 * an optional sender name), the size of the test group, the wait, and how
 * the winner is picked.
 */
export function AbTestFields({
  value,
  onChange,
  recipients,
  error,
}: {
  value: CampaignInput;
  onChange: (patch: CampaignInput) => void;
  /** People the campaign would go to now, for the split summary. */
  recipients: number | undefined;
  error?: string;
}) {
  const ab = value.abTest ?? null;
  const set = (patch: Partial<AbTestInput>) => ab && onChange({ abTest: { ...ab, ...patch } });
  const chooseHours = ab?.chooseHours === undefined ? DEFAULT_CHOOSE_HOURS : ab.chooseHours;
  const tracking =
    ab?.winnerBy === "clicks" && !value.trackClicks ? "clicks" : ab?.winnerBy === "opens" && !value.trackOpens ? "opens" : null;
  return (
    <div className="flex flex-col gap-4 rounded-xl border border-line p-4">
      <Switch
        label="Test subject lines"
        description="Send 2 to 4 subjects to a small test group first, then the one that does best to everyone else."
        checked={Boolean(ab)}
        onChange={(on) =>
          onChange(
            on
              ? {
                  abTest: {
                    variants: [
                      { subject: value.subject ?? "", fromName: "" },
                      { subject: "", fromName: "" },
                    ],
                    testPercent: 20,
                    waitHours: 4,
                    chooseHours: DEFAULT_CHOOSE_HOURS,
                    winnerBy: value.trackClicks ? "clicks" : value.trackOpens ? "opens" : "manual",
                  },
                }
              : { abTest: null, subject: ab?.variants[0]?.subject ?? value.subject },
          )
        }
      />
      {ab ? (
        <>
          <ul className="flex flex-col gap-3">
            {ab.variants.map((v, index) => (
              <li key={index} className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto] sm:items-end">
                <TextField
                  label={`Subject ${letter(index)}`}
                  value={v.subject}
                  onChange={(subject) => set({ variants: ab.variants.map((x, i) => (i === index ? { ...x, subject } : x)) })}
                />
                <TextField
                  label="Sender name"
                  optional
                  value={v.fromName ?? ""}
                  placeholder={value.fromName || "The campaign's"}
                  onChange={(fromName) => set({ variants: ab.variants.map((x, i) => (i === index ? { ...x, fromName } : x)) })}
                />
                <IconButton
                  icon={X}
                  label={`Remove subject ${letter(index)}`}
                  className="mb-1"
                  disabled={ab.variants.length <= 2}
                  onClick={() => set({ variants: ab.variants.filter((_x, i) => i !== index) })}
                />
              </li>
            ))}
          </ul>
          <div>
            <Button
              variant="outline"
              size="sm"
              icon={Plus}
              disabled={ab.variants.length >= 4}
              onClick={() => set({ variants: [...ab.variants, { subject: "", fromName: "" }] })}
            >
              Add a subject
            </Button>
          </div>
          <SelectField label="Pick the winner by" value={ab.winnerBy} onChange={(winnerBy) => set({ winnerBy: winnerBy as WinnerBy })} options={WINNER_OPTIONS} />
          {ab.winnerBy !== "split" ? (
            <div className="grid gap-5 sm:grid-cols-2">
              <TextField
                label="Test group"
                type="number"
                inputMode="numeric"
                min={10}
                max={50}
                suffix="% of recipients"
                value={Number.isNaN(ab.testPercent ?? 20) ? "" : String(ab.testPercent ?? 20)}
                onChange={(text) => set({ testPercent: numberOr(text) })}
                hint="10 to 50 percent, split evenly and at random between the subjects."
              />
              {ab.winnerBy !== "manual" ? (
                <TextField
                  label="Wait before picking"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={72}
                  suffix="hours"
                  value={Number.isNaN(ab.waitHours ?? 4) ? "" : String(ab.waitHours ?? 4)}
                  onChange={(text) => set({ waitHours: numberOr(text) })}
                  hint="1 to 72 hours, counted from when the test group has been sent."
                />
              ) : null}
            </div>
          ) : null}
          {tracking ? (
            <Notice tone="warn" icon={CircleAlert} title={tracking === "clicks" ? "Click counting is off" : "Open estimates are off"}>
              <p>
                {tracking === "clicks"
                  ? "Picking the winner by clicks needs click counting. Turn it on, or choose another way to pick the winner."
                  : "Picking the winner by opens needs open estimates. Turn them on, or choose another way to pick the winner."}
              </p>
              <div className="mt-2">
                <Button size="sm" variant="outline" onClick={() => onChange(tracking === "clicks" ? { trackClicks: true } : { trackOpens: true })}>
                  {tracking === "clicks" ? "Turn on click counting" : "Turn on open estimates"}
                </Button>
              </div>
            </Notice>
          ) : null}
          {ab.winnerBy === "opens" ? (
            <p className="text-sm text-muted">
              Opens are estimates: many mail apps block the image that counts them, or load it on their own. Clicks are a more reliable way to
              pick a winner.
            </p>
          ) : null}
          {ab.winnerBy === "manual" ? (
            <>
              <div className="grid gap-5 sm:grid-cols-2">
                <SelectField
                  label="If you haven't chosen"
                  value={chooseHours === null ? "wait" : "ahead"}
                  onChange={(choice) => set({ chooseHours: choice === "wait" ? null : DEFAULT_CHOOSE_HOURS })}
                  options={[
                    { value: "ahead", label: "Send the subject that's ahead" },
                    { value: "wait", label: "Keep waiting" },
                  ]}
                />
                {chooseHours !== null ? (
                  <TextField
                    label="After"
                    type="number"
                    inputMode="numeric"
                    min={MIN_CHOOSE_HOURS}
                    max={MAX_CHOOSE_HOURS}
                    suffix="hours"
                    value={Number.isNaN(chooseHours) ? "" : String(chooseHours)}
                    onChange={(text) => set({ chooseHours: numberOr(text) })}
                    hint="1 to 168 hours (a week), counted from when the test group has been sent."
                  />
                ) : null}
              </div>
              <p className="text-sm text-muted">
                {chooseHours === null
                  ? "Once the test group has been sent, the campaign waits on its report page until you choose a subject."
                  : `Once the test group has been sent, the campaign waits on its report page for you to choose a subject. If you haven't chosen in time, Rexo sends the subject that's ahead: ${aheadBasis(Boolean(value.trackClicks), Boolean(value.trackOpens))}, and subject A on a tie.`}
              </p>
            </>
          ) : null}
          {recipients !== undefined && recipients > 0 && ab.variants.length >= 2 ? <p className="text-sm text-muted">{splitSummary(recipients, ab)}</p> : null}
          <p className="text-sm text-muted">
            Bounce and spam-report checks, the daily limit and pacing apply to the test and the winner alike. Pausing the campaign also holds
            back the winner{ab.winnerBy === "manual" && chooseHours !== null ? ", and moves the deadline for choosing later by the time it stays paused" : ""}.
          </p>
          {error ? (
            <p className="text-sm text-danger" role="alert">
              {error}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

// --- the report ------------------------------------------------------------------

const HEADS = ["Subject", "Sent", "Delivered", "Bounced", "Opens (est.)", "Clicks", "Unsubscribed", "Spam reports"];

function Cells({ r }: { r: AbResult }) {
  const cell = (n: number | null, of = r.sent) => (n === null ? "—" : `${formatCount(n)}${r.sent ? ` (${rate(n, of)})` : ""}`);
  return (
    <>
      <td className="px-4 py-2 tabular-nums">
        {formatCount(r.sent)}
        {r.recipients !== r.sent ? <span className="text-muted"> of {formatCount(r.recipients)}</span> : null}
      </td>
      <td className="px-4 py-2 tabular-nums">{cell(r.delivered)}</td>
      <td className="px-4 py-2 tabular-nums">{cell(r.bounced)}</td>
      <td className="px-4 py-2 tabular-nums">{cell(r.opens)}</td>
      <td className="px-4 py-2 tabular-nums">{cell(r.clicks)}</td>
      <td className="px-4 py-2 tabular-nums">{cell(r.unsubscribed)}</td>
      <td className="px-4 py-2 tabular-nums">{cell(r.complained)}</td>
    </>
  );
}

function phaseLine(ab: AbReport): string {
  const how = WINNER_OPTIONS.find((o) => o.value === ab.winnerBy)?.label.toLowerCase() ?? ab.winnerBy;
  switch (ab.phase) {
    case "":
      return ab.winnerBy === "split" ? "The whole list will be split evenly between the subjects." : `The test group is ${ab.testPercent}% of recipients; the winner is picked by ${how}.`;
    case "testing":
      return "The test group is being sent.";
    case "waiting":
      return ab.winnerBy === "manual"
        ? `The test group has been sent. ${formatCount(ab.waiting)} people are waiting for the subject you choose${ab.decideAt ? "" : "; Rexo keeps waiting until you do"}.`
        : `The test group has been sent. The winner is picked by ${how} at ${formatDateTime(ab.decideAt)}, then sent to the other ${formatCount(ab.waiting)} people.`;
    case "split":
      return "The whole list was split evenly between the subjects, with no winner.";
    default:
      return "";
  }
}

/** Per-variant results, which subject won and why, and the buttons for "I'll choose". */
export function AbTestReport({ campaign, ab, onChosen }: { campaign: Campaign; ab: AbReport; onChosen: () => void }) {
  const toast = useToast();
  const [choosing, setChoosing] = useState<number | null>(null);
  // The clock for "today" in the deadline line; fixed when the report loads.
  const [now] = useState(() => new Date());
  const winner = ab.variants.find((v) => v.winner);
  const ahead = ab.canChoose && ab.decideAt && ab.ahead !== null ? ab.variants[ab.ahead] : undefined;
  return (
    <section className="flex flex-col gap-4" aria-labelledby={`ab-${campaign.id}`}>
      <div className="flex items-start gap-3">
        <FlaskConical className="mt-0.5 size-5 shrink-0 text-brand-text" aria-hidden />
        <div className="min-w-0">
          <h3 id={`ab-${campaign.id}`} className="heading text-sm">
            Subject-line test
          </h3>
          {phaseLine(ab) ? <p className="mt-0.5 text-sm text-muted">{phaseLine(ab)}</p> : null}
        </div>
      </div>
      {winner ? (
        <Notice
          tone="pass"
          icon={Trophy}
          title={ab.decidedBy === "deadline" ? `Subject ${winner.letter} was ahead at the deadline: ${winner.subject}` : `Subject ${winner.letter} won: ${winner.subject}`}
        >
          {ab.decidedBy === "deadline" ? (
            <span className="mb-1 block">
              <Badge tone="brand" icon={Clock}>
                Chosen automatically after the deadline
              </Badge>
            </span>
          ) : null}
          {ab.winnerReason}
          {ab.rest ? ` The other ${formatCount(ab.rest.recipients)} people were sent subject ${winner.letter}.` : ""}
        </Notice>
      ) : null}
      {ahead && ab.decideAt ? (
        <Notice tone="brand" icon={Clock} title={deadlineLine(ahead.letter, ab.decideAt, now, campaign.status === "paused")}>
          Ahead means {aheadBasis(campaign.trackClicks, campaign.trackOpens)} so far, then subject A on a tie. Choose a subject below to send another one,
          or to send it now.
        </Notice>
      ) : null}
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Results by subject</caption>
          <thead>
            <tr className="border-b border-line">
              {HEADS.map((h) => (
                <th key={h} scope="col" className="label whitespace-nowrap px-4 py-2.5 text-[0.6875rem] text-muted">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {ab.variants.map((v) => (
              <tr key={v.index}>
                <th scope="row" className="min-w-56 px-4 py-2 text-left font-normal">
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge tone={v.winner ? "pass" : "neutral"} icon={v.winner ? Trophy : undefined}>
                      {v.letter}
                    </Badge>
                    <span className="font-semibold">{v.subject}</span>
                    {ahead?.index === v.index ? <Badge tone="brand">Ahead</Badge> : null}
                  </span>
                  <span className="mt-0.5 block text-xs text-muted">From {v.fromName || campaign.fromAddress}</span>
                </th>
                <Cells r={v} />
              </tr>
            ))}
            {ab.rest && winner ? (
              <tr className="bg-blush/30">
                <th scope="row" className="px-4 py-2 text-left font-normal">
                  <span className="font-semibold">Rest of the list</span>
                  <span className="mt-0.5 block text-xs text-muted">Sent subject {winner.letter}</span>
                </th>
                <Cells r={ab.rest} />
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {ab.variants.some((v) => v.opens !== null) ? <p className="text-xs text-muted">Opens are estimates: many mail apps block or preload the image that counts them.</p> : null}
      {ab.canChoose ? (
        <div className="flex flex-col gap-2 rounded-xl border border-line p-4">
          <p className="text-sm font-semibold">Choose the subject for the other {formatCount(ab.waiting)} people</p>
          <div className="flex flex-wrap gap-2">
            {ab.variants.map((v) => (
              <Button key={v.index} variant="outline" icon={Trophy} onClick={() => setChoosing(v.index)}>
                Send subject {v.letter}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      <ConfirmDialog
        open={choosing !== null}
        onClose={() => setChoosing(null)}
        title={`Send subject ${choosing === null ? "" : letter(choosing)} to the rest of the list?`}
        confirmLabel="Send it"
        danger={false}
        onConfirm={async () => {
          if (choosing === null) return;
          await api.campaigns.campaigns.chooseWinner(campaign.id, choosing);
          toast(`Subject ${letter(choosing)} is going to the rest of the list.`);
          onChosen();
        }}
      >
        <strong>{choosing === null ? "" : ab.variants[choosing]?.subject}</strong> goes to the {formatCount(ab.waiting)} people who did not get the test.
        {campaign.status === "paused" ? " The campaign is paused, so it is sent once you resume it." : ""} This cannot be changed afterwards.
      </ConfirmDialog>
    </section>
  );
}
