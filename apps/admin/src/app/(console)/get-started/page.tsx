"use client";

import { CircleAlert, CircleCheck, EyeOff, Eye, Info, Rocket, RotateCw } from "lucide-react";
import { useMe } from "@/components/auth";
import { ChecklistItemCard } from "@/components/setup-checklist";
import { DeniedState, ErrorState, LoadingState } from "@/components/states";
import { useToast } from "@/components/toast";
import { Button, Card, Meter, Notice, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import type { SetupChecklist } from "@/lib/api/system";
import { formatDateTime, relativeTime } from "@/lib/format";
import { useAction, useInterval, useQuery } from "@/lib/hooks";
import { isOwner } from "@/lib/permissions";
import { progressPercent, progressText, reportAge, reportIsOld } from "@/lib/setup-checklist";

/** While the live checks run, ask again this often. */
const POLL_MS = 1500;

function ReportNote({ checklist }: { checklist: SetupChecklist }) {
  const { report } = checklist;
  if (report.state === "missing") {
    return (
      <Notice tone="neutral" icon={Info} title="No install report on this server">
        This server was installed before Rexo wrote one, so only what Rexo can check itself is shown. Run{" "}
        <code className="font-mono text-xs">sudo rexo update</code> on the server to add the firewall, time and memory checks.
      </Notice>
    );
  }
  if (report.state === "invalid") {
    return (
      <Notice tone="warn" icon={CircleAlert} title="The install report could not be used">
        {report.problem} Only what Rexo can check itself is shown.
      </Notice>
    );
  }
  if (report.generatedAt && reportIsOld(report.generatedAt)) {
    return (
      <Notice tone="neutral" icon={Info} title={`The install report is from ${reportAge(report.generatedAt)}`}>
        The firewall, time and memory checks come from it and may be out of date. Run <code className="font-mono text-xs">sudo rexo update</code> on the
        server to write a new one.
      </Notice>
    );
  }
  return null;
}

function Summary({ checklist, onRecheck, rechecking }: { checklist: SetupChecklist; onRecheck: () => void; rechecking: boolean }) {
  const complete = checklist.done === checklist.total;
  const facts = [
    { term: "Server name", value: checklist.hostname },
    { term: "IPv4 address", value: checklist.ipv4 ?? "Not known" },
    {
      term: "Last checked",
      value: checklist.checking ? "Checking now" : checklist.checkedAt ? relativeTime(checklist.checkedAt) : "Not yet",
      title: checklist.checkedAt ? formatDateTime(checklist.checkedAt) : undefined,
    },
    ...(checklist.report.state === "ok" && checklist.report.generatedAt ? [{ term: "Install report", value: reportAge(checklist.report.generatedAt), title: formatDateTime(checklist.report.generatedAt) }] : []),
  ];
  return (
    <Card className="p-5 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0 flex-1 basis-64">
          <p className="label text-[0.6875rem] text-muted">Progress</p>
          <p className="heading nums mt-1 text-[1.75rem]">{progressText(checklist)}</p>
          <div className="mt-3 max-w-md">
            <Meter percent={progressPercent(checklist)} tone="brand" label={progressText(checklist)} />
          </div>
        </div>
        <Button variant="outline" icon={RotateCw} busy={rechecking || checklist.checking} onClick={onRecheck}>
          {checklist.checking ? "Checking" : "Re-check"}
        </Button>
      </div>
      <dl className="mt-5 grid gap-x-6 gap-y-3 border-t border-line pt-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {facts.map((fact) => (
          <div key={fact.term} className="min-w-0">
            <dt className="text-muted">{fact.term}</dt>
            <dd className="mt-0.5 break-all font-medium" title={fact.title}>
              {fact.value}
            </dd>
          </div>
        ))}
      </dl>
      {complete ? (
        <Notice tone="pass" icon={CircleCheck} title="Everything is set up" className="mt-5">
          Your server is ready for mail. You can hide this checklist; it stays here if you need it again.
        </Notice>
      ) : null}
    </Card>
  );
}

export default function GetStartedPage() {
  const me = useMe();
  const toast = useToast();
  const owner = isOwner(me.roles);
  const checklist = useQuery(owner ? "setup-checklist" : null, () => api.system.setupChecklist());
  useInterval(() => checklist.reload(), POLL_MS, Boolean(checklist.data?.checking) && !checklist.error);

  const recheck = useAction(() => api.system.recheckSetup());
  const hide = useAction((hidden: boolean) => api.system.setSetupHidden(hidden));
  const testSent = useAction(() => api.system.recordTestEmail());

  const runRecheck = async () => {
    const result = await recheck.run();
    if (!result.ok) toast(result.error.message, "error");
    checklist.reload();
  };
  const toggleHidden = async (hidden: boolean) => {
    const result = await hide.run(hidden);
    if (result.ok) toast(hidden ? "The checklist is hidden from the dashboard. It stays here." : "The checklist is back on the dashboard.");
    else toast(result.error.message, "error");
    checklist.reload();
  };
  const noteTestSent = async () => {
    const result = await testSent.run();
    if (result.ok) toast("Noted. Check the message in the other mailbox: SPF, DKIM and DMARC should say PASS.");
    else toast(result.error.message, "error");
    checklist.reload();
  };

  const data = checklist.data;
  return (
    <>
      <PageHeader
        icon={Rocket}
        title="Finish setting up"
        description="A few things to check so mail from this server arrives and is trusted. Each step says exactly what to change."
        actions={
          data ? (
            data.hidden ? (
              <Button variant="ghost" size="sm" icon={Eye} busy={hide.busy} onClick={() => void toggleHidden(false)}>
                Show on dashboard
              </Button>
            ) : (
              <Button variant="ghost" size="sm" icon={EyeOff} busy={hide.busy} onClick={() => void toggleHidden(true)}>
                Hide this checklist
              </Button>
            )
          ) : null
        }
      />
      {!owner ? (
        <Card>
          <DeniedState what="Only the server owner can see the setup checklist." />
        </Card>
      ) : checklist.error ? (
        <ErrorState error={checklist.error} onRetry={checklist.reload} />
      ) : !data ? (
        <LoadingState label="Loading the checklist" />
      ) : (
        <div className="flex flex-col gap-6">
          <Summary checklist={data} onRecheck={() => void runRecheck()} rechecking={recheck.busy} />
          <ReportNote checklist={data} />
          <section aria-labelledby="steps-heading">
            <h2 id="steps-heading" className="sr-only">
              Steps
            </h2>
            <ol className="flex flex-col gap-3">
              {data.items.map((item, index) => (
                <ChecklistItemCard
                  key={item.id}
                  item={item}
                  index={index + 1}
                  checklist={data}
                  onTestSent={() => void noteTestSent()}
                  testBusy={testSent.busy}
                />
              ))}
            </ol>
          </section>
          <section aria-labelledby="notes-heading">
            <h2 id="notes-heading" className="heading text-base">
              Optional notes
            </h2>
            <p className="prose-body mt-1 text-sm text-muted">Worth knowing, but they do not stop mail from working.</p>
            <ul className="mt-3 grid gap-3 lg:grid-cols-2">
              {data.notes.map((item) => (
                <ChecklistItemCard key={item.id} item={item} index={null} checklist={data} />
              ))}
            </ul>
          </section>
        </div>
      )}
    </>
  );
}
