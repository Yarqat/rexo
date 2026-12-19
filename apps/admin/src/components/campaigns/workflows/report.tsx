"use client";

import { UserMinus } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import type { RunStatus, StepReport, Workflow, WorkflowPerson } from "@/lib/api/workflows-types";
import { formatCount, formatDateTime, plural } from "@/lib/format";
import { useInterval, useListControls, useQuery } from "@/lib/hooks";
import { type Graph, STEP_INFO, exitReasonLabel, outputLabel, stepNumbers } from "@/lib/workflows";
import { ConfirmDialog, Dialog } from "../../dialog";
import { QueryView } from "../../states";
import { FilterSelect, ListCard, type Column } from "../../table";
import { useToast } from "../../toast";
import { Badge, Button, Card, CardHeader, type Tone } from "../../ui";
import { Stats, rate } from "../common";

const PERSON_STATUS: Record<RunStatus, { label: string; tone: Tone }> = {
  active: { label: "In it now", tone: "brand" },
  finished: { label: "Finished", tone: "pass" },
  stopped: { label: "Left early", tone: "neutral" },
};

function graphOf(workflow: Workflow): Graph {
  return { rootId: workflow.rootId, steps: workflow.steps };
}

function pathSummary(step: StepReport, workflow: Workflow): string {
  const live = workflow.steps.find((s) => s.id === step.stepId);
  const entries = Object.entries(step.paths).filter(([key, n]) => key !== "next" && n > 0);
  if (!live || entries.length === 0) return "";
  return entries.map(([key, n]) => `${outputLabel(live, key) || key}: ${formatCount(n)}`).join(", ");
}

export function ReportTab({ workflow }: { workflow: Workflow }) {
  const report = useQuery(`workflow-report:${workflow.id}`, () => api.workflows.report(workflow.id));
  useInterval(report.reload, 15_000, workflow.status === "active");
  const numbers = stepNumbers(graphOf(workflow));
  return (
    <Card>
      <CardHeader
        title="Report"
        description="Delivered, bounced and spam reports come from what receiving servers send back. Opens are an estimate. Figures of deleted steps are kept."
      />
      <div className="flex flex-col gap-5 p-5">
        <QueryView query={report} compact>
          {(r) => {
            const exits = Object.entries(r.people.exitedBy).filter(([, n]) => n > 0);
            const emails = r.steps.filter((s) => s.email);
            const actions = r.steps.filter((s) => !s.email);
            const opens = emails.some((s) => s.email?.opens);
            const clicks = emails.some((s) => s.email?.clicks);
            return (
              <>
                <Stats
                  items={[
                    { label: "Started", value: formatCount(r.people.active + r.people.finished + r.people.stopped) },
                    { label: "In it now", value: formatCount(r.people.active) },
                    { label: "Finished", value: formatCount(r.people.finished) },
                    { label: "Left early", value: formatCount(r.people.stopped) },
                  ]}
                />
                {exits.length ? (
                  <div>
                    <h3 className="heading text-sm">Why people left</h3>
                    <ul className="mt-2 flex flex-wrap gap-2">
                      {exits.map(([reason, n]) => (
                        <li key={reason}>
                          <Badge tone="neutral">
                            {exitReasonLabel(reason)}: {formatCount(n)}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {emails.length ? (
                  <div className="overflow-x-auto rounded-xl border border-line">
                    <table className="w-full text-left text-sm">
                      <caption className="sr-only">Results by email</caption>
                      <thead>
                        <tr className="border-b border-line">
                          {["Email", "Sent", "Delivered", "Bounced", "Unsubscribed", "Spam reports", ...(opens ? ["Opened (estimate)"] : []), ...(clicks ? ["Clicked"] : []), "Waiting"].map((h) => (
                            <th key={h} scope="col" className="label whitespace-nowrap px-4 py-2.5 text-[0.6875rem] text-muted">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {emails.map((s) => {
                          const e = s.email!;
                          return (
                            <tr key={s.stepId}>
                              <td className="max-w-72 px-4 py-2">
                                <span className="block truncate">
                                  {s.deleted ? "Deleted: " : numbers.get(s.stepId) ? `${numbers.get(s.stepId)}. ` : ""}
                                  {s.name || s.label}
                                </span>
                                {e.failed || e.skipped || e.queued ? (
                                  <span className="block text-xs text-muted">
                                    {[e.queued ? `${formatCount(e.queued)} on the way` : "", e.failed ? `${formatCount(e.failed)} failed` : "", e.skipped ? `${formatCount(e.skipped)} left out` : ""]
                                      .filter(Boolean)
                                      .join(", ")}
                                  </span>
                                ) : null}
                              </td>
                              <td className="px-4 py-2 tabular-nums">{formatCount(e.sent)}</td>
                              <td className="px-4 py-2 tabular-nums">{formatCount(e.delivered)}</td>
                              <td className="px-4 py-2 tabular-nums">
                                {formatCount(e.bounced)} <span className="text-xs text-muted">{rate(e.bounced, e.sent)}</span>
                              </td>
                              <td className="px-4 py-2 tabular-nums">{formatCount(e.unsubscribed)}</td>
                              <td className="px-4 py-2 tabular-nums">{formatCount(e.complained)}</td>
                              {opens ? <td className="px-4 py-2 tabular-nums">{e.opens ? `${formatCount(e.opens.unique)} (${rate(e.opens.unique, e.sent)})` : "–"}</td> : null}
                              {clicks ? <td className="px-4 py-2 tabular-nums">{e.clicks ? `${formatCount(e.clicks.unique)} (${rate(e.clicks.unique, e.sent)})` : "–"}</td> : null}
                              <td className="px-4 py-2 tabular-nums">{s.deleted ? "–" : formatCount(s.waiting)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-sm text-muted">This workflow has no email steps yet.</p>
                )}
                {emails.length && !opens && !clicks ? <p className="text-sm text-muted">Opens and clicks are not counted for this workflow. Turn them on in Settings.</p> : null}
                {actions.length ? (
                  <div className="overflow-x-auto rounded-xl border border-line">
                    <table className="w-full text-left text-sm">
                      <caption className="sr-only">Other steps</caption>
                      <thead>
                        <tr className="border-b border-line">
                          {["Step", "Entered", "Here now", "Paths taken"].map((h) => (
                            <th key={h} scope="col" className="label whitespace-nowrap px-4 py-2.5 text-[0.6875rem] text-muted">
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {actions.map((s) => (
                          <tr key={s.stepId}>
                            <td className="max-w-72 px-4 py-2">
                              <span className="block truncate">
                                {s.deleted ? "Deleted: " : numbers.get(s.stepId) ? `${numbers.get(s.stepId)}. ` : ""}
                                {STEP_INFO[s.type]?.label ?? s.type}
                              </span>
                              <span className="block truncate text-xs text-muted">{s.name || s.label}</span>
                            </td>
                            <td className="px-4 py-2 tabular-nums">{formatCount(s.entered)}</td>
                            <td className="px-4 py-2 tabular-nums">{s.deleted ? "–" : formatCount(s.waiting)}</td>
                            <td className="px-4 py-2 text-xs">
                              {pathSummary(s, workflow) ||
                                (s.actions
                                  ? Object.entries(s.actions)
                                      .filter(([, n]) => n > 0)
                                      .map(([k, n]) => `${k}: ${formatCount(n)}`)
                                      .join(", ")
                                  : "–")}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
                {emails
                  .filter((s) => s.email?.clicks && s.email.clicks.links.length > 0)
                  .map((s) => (
                    <div key={s.stepId}>
                      <h3 className="heading text-sm">Links in {s.name || s.label}</h3>
                      <ul className="mt-2 flex flex-col gap-1 text-sm">
                        {s.email?.clicks?.links.map((l) => (
                          <li key={l.url} className="flex justify-between gap-4">
                            <span className="min-w-0 truncate">{l.url}</span>
                            <span className="shrink-0 tabular-nums">{plural(l.clicks, "click")}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
              </>
            );
          }}
        </QueryView>
      </div>
    </Card>
  );
}

const PEOPLE_FILTER = [
  { value: "", label: "Everyone" },
  { value: "active", label: "In it now" },
  { value: "finished", label: "Finished" },
  { value: "stopped", label: "Left early" },
];

export function ActivityTab({ workflow }: { workflow: Workflow }) {
  const toast = useToast();
  const controls = useListControls();
  const [status, setStatus] = useState("");
  const [viewing, setViewing] = useState<WorkflowPerson | null>(null);
  const [removing, setRemoving] = useState<WorkflowPerson | null>(null);
  const params = { page: controls.page, pageSize: controls.pageSize, q: controls.q || undefined, status: (status || undefined) as RunStatus | undefined };
  const people = useQuery(`workflow-people:${workflow.id}:${JSON.stringify(params)}`, () => api.workflows.people(workflow.id, params));
  const graph = graphOf(workflow);
  const numbers = stepNumbers(graph);
  const where = (p: WorkflowPerson): string => {
    if (p.status !== "active") return exitReasonLabel(p.exitReason);
    const step = p.stepId ? workflow.steps.find((s) => s.id === p.stepId) : undefined;
    if (!step) return "Moving on";
    return `Step ${numbers.get(step.id) ?? "?"}: ${step.name || STEP_INFO[step.type].label}`;
  };
  const columns: Column<WorkflowPerson>[] = [
    {
      id: "email",
      header: "Person",
      cell: (p) => (
        <button type="button" className="block max-w-[60vw] truncate text-left font-semibold hover:underline sm:max-w-xs" onClick={() => setViewing(p)}>
          {p.email}
        </button>
      ),
    },
    { id: "status", header: "Status", cell: (p) => <Badge tone={PERSON_STATUS[p.status].tone}>{PERSON_STATUS[p.status].label}</Badge> },
    {
      id: "where",
      header: "Where",
      hideBelow: "md",
      cell: (p) => (
        <span className="block max-w-64">
          <span className="block truncate">{where(p)}</span>
          {p.status === "active" && p.dueAt ? <span className="block text-xs text-muted">until {formatDateTime(p.dueAt)}</span> : null}
        </span>
      ),
    },
    { id: "entered", header: "Started", hideBelow: "lg", cell: (p) => formatDateTime(p.enteredAt) },
    {
      id: "actions",
      header: "Actions",
      align: "right",
      cell: (p) =>
        p.status === "active" ? (
          <Button variant="ghost" size="sm" icon={UserMinus} onClick={() => setRemoving(p)}>
            Remove
          </Button>
        ) : null,
    },
  ];
  return (
    <>
      <ListCard
        query={people}
        controls={controls}
        columns={columns}
        rowKey={(p) => p.id}
        caption="People in this workflow"
        searchLabel="Search by email address"
        filtered={Boolean(status)}
        filters={
          <FilterSelect
            label="Show"
            value={status}
            onChange={(v) => {
              setStatus(v);
              controls.setPage(1);
            }}
            options={PEOPLE_FILTER}
          />
        }
        empty={<p className="px-5 py-10 text-center text-sm text-muted">Nobody has started this workflow yet.</p>}
      />
      {viewing ? <PersonDialog workflow={workflow} person={viewing} onClose={() => setViewing(null)} /> : null}
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title="Remove this person from the workflow?"
        confirmLabel="Remove from workflow"
        danger={false}
        onConfirm={async () => {
          if (!removing) return;
          await api.workflows.removePerson(workflow.id, removing.id);
          toast(`${removing.email} was removed from the workflow.`);
          people.reload();
        }}
      >
        <strong>{removing?.email}</strong> leaves the workflow now. Emails still waiting to go are not sent. They stay on the list and keep their tags.
        {workflow.allowReentry ? " They can start again when the trigger happens again." : " They will not start this workflow again."}
      </ConfirmDialog>
    </>
  );
}

function PersonDialog({ workflow, person, onClose }: { workflow: Workflow; person: WorkflowPerson; onClose: () => void }) {
  const detail = useQuery(`workflow-person:${workflow.id}:${person.id}`, () => api.workflows.person(workflow.id, person.id));
  const numbers = stepNumbers(graphOf(workflow));
  return (
    <Dialog open onClose={onClose} title={person.email} size="lg" description={`${PERSON_STATUS[person.status].label}. Started ${formatDateTime(person.enteredAt)}.`}>
      <QueryView query={detail} compact>
        {(d) => (
          <div className="flex flex-col gap-4">
            {d.status !== "active" ? (
              <p className="text-sm">
                <span className="text-muted">Left:</span> {exitReasonLabel(d.exitReason)}
                {d.endedAt ? `, ${formatDateTime(d.endedAt)}` : ""}
              </p>
            ) : null}
            {d.round > 1 ? <p className="text-sm text-muted">This is their {ordinal(d.round)} time through the workflow; the path below is this time&apos;s.</p> : null}
            {d.context.event ? (
              <p className="text-sm">
                <span className="text-muted">Started by the event</span> <strong>{d.context.event.name}</strong>
                {Object.keys(d.context.event.properties).length
                  ? ` with ${Object.entries(d.context.event.properties)
                      .map(([k, v]) => `${k} = ${String(v)}`)
                      .join(", ")}`
                  : ""}
              </p>
            ) : null}
            <ol className="relative flex flex-col gap-0 border-l-2 border-line pl-5" aria-label="Path through the workflow">
              {d.activity.length === 0 ? <li className="py-2 text-sm text-muted">No steps yet.</li> : null}
              {d.activity.map((v, i) => {
                const live = workflow.steps.find((s) => s.id === v.stepId);
                return (
                  <li key={`${v.stepId}:${v.enteredAt}:${i}`} className="relative py-2.5">
                    <span className={`absolute -left-[1.6rem] top-3.5 size-2.5 rounded-full ${v.leftAt ? "bg-line-strong" : "bg-brand"}`} aria-hidden />
                    <p className="text-sm font-semibold">
                      {numbers.get(v.stepId) ? `${numbers.get(v.stepId)}. ` : ""}
                      {v.stepLabel}
                    </p>
                    <p className="text-xs text-muted">
                      {formatDateTime(v.enteredAt)}
                      {v.detail ? ` · ${v.detail}` : ""}
                      {v.outcome && v.outcome !== "next" ? ` · went down ${live ? outputLabel(live, v.outcome) || v.outcome : v.outcome}` : ""}
                      {!v.leftAt ? " · here now" : ""}
                    </p>
                  </li>
                );
              })}
            </ol>
          </div>
        )}
      </QueryView>
    </Dialog>
  );
}

function ordinal(n: number): string {
  const words = ["", "first", "second", "third", "fourth", "fifth"];
  return words[n] ?? `${n}th`;
}
