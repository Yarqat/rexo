"use client";

import { BarChart3, Pencil } from "lucide-react";
import { useState } from "react";
import { useMe } from "@/components/auth";
import { FormDialog } from "@/components/dialog";
import { useScope } from "@/components/shell";
import { EmptyState, QueryView } from "@/components/states";
import { FilterSelect } from "@/components/table";
import { useToast } from "@/components/toast";
import { Button, Card, CardHeader, FormError, Meter, Switch, TextField } from "@/components/ui";
import { api } from "@/lib/api";
import type { AiLimitValues, AiOrgUsage } from "@/lib/api/ai-types";
import { formatCount } from "@/lib/format";
import { useAction, useQuery } from "@/lib/hooks";
import { isOwner } from "@/lib/permissions";
import { MAX_MONTHLY_REQUESTS, MAX_MONTHLY_TOKENS, formatLimit, monthOptions, parseLimit, usagePercent } from "./logic";

function LimitsDialog({
  title,
  current,
  usesDefault,
  forOrganization,
  onClose,
  onSave,
}: {
  title: string;
  current: AiLimitValues;
  usesDefault?: boolean;
  /** Offers "use the server default" when set. */
  forOrganization: boolean;
  onClose: () => void;
  onSave: (input: AiLimitValues & { useDefault?: boolean }) => Promise<unknown>;
}) {
  const [requests, setRequests] = useState(current.monthlyRequests === null ? "" : String(current.monthlyRequests));
  const [tokens, setTokens] = useState(current.monthlyTokens === null ? "" : String(current.monthlyTokens));
  const [useDefault, setUseDefault] = useState(usesDefault ?? false);
  const [errors, setErrors] = useState<{ requests?: string; tokens?: string }>({});
  const save = useAction(onSave);

  const submit = async () => {
    if (forOrganization && useDefault) {
      const result = await save.run({ monthlyRequests: null, monthlyTokens: null, useDefault: true });
      if (result.ok) onClose();
      return;
    }
    const r = parseLimit(requests, MAX_MONTHLY_REQUESTS);
    const t = parseLimit(tokens, MAX_MONTHLY_TOKENS);
    setErrors({ requests: r.ok ? undefined : r.error, tokens: t.ok ? undefined : t.error });
    if (!r.ok || !t.ok) return;
    const result = await save.run({ monthlyRequests: r.value, monthlyTokens: t.value });
    if (result.ok) onClose();
  };

  return (
    <FormDialog open onClose={onClose} onSubmit={() => void submit()} title={title} submitLabel="Save limits" busy={save.busy}>
      <p className="prose-body text-sm text-muted">
        Counted per calendar month and checked on the server before every draft. When a limit is reached, people see a message saying so until the 1st of the next month.
      </p>
      {forOrganization ? (
        <Switch label="Use the server default" description="Follow the limits set for every organisation." checked={useDefault} onChange={setUseDefault} />
      ) : null}
      {!forOrganization || !useDefault ? (
        <>
          <TextField
            label="Drafts per month"
            value={requests}
            onChange={setRequests}
            inputMode="numeric"
            placeholder="No limit"
            optional
            error={errors.requests ?? save.error?.fields.monthlyRequests}
            hint="Each “Draft with AI”, “Improve”, “Shorter” or “More formal” counts as one. Leave empty for no limit."
          />
          <TextField
            label="Tokens per month"
            value={tokens}
            onChange={setTokens}
            inputMode="numeric"
            placeholder="No limit"
            optional
            error={errors.tokens ?? save.error?.fields.monthlyTokens}
            hint="Providers charge by tokens: roughly four characters of text each, counting what is sent and what is written. A typical reply uses a few thousand."
          />
        </>
      ) : null}
      <FormError error={save.error} known={["monthlyRequests", "monthlyTokens"]} />
    </FormDialog>
  );
}

function LimitLine({ label, used, limit, unit }: { label: string; used: number; limit: number | null; unit: string }) {
  const percent = usagePercent(used, limit);
  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted">
          {formatCount(used)} of {formatLimit(limit, unit).toLowerCase()}
        </span>
      </div>
      {percent !== null ? (
        <div className="mt-1.5">
          <Meter percent={percent} tone={percent >= 100 ? "danger" : percent >= 80 ? "warn" : "brand"} label={`${label}: ${percent}% of the monthly limit`} />
        </div>
      ) : null}
    </div>
  );
}

function OrgUsage({ org, onEditLimits }: { org: AiOrgUsage; onEditLimits?: () => void }) {
  const tokens = org.totals.inputTokens + org.totals.outputTokens;
  return (
    <div className="flex flex-col gap-4 px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="heading text-[0.95rem]">{org.organizationName}</h3>
        {onEditLimits ? (
          <Button size="sm" variant="outline" icon={Pencil} onClick={onEditLimits}>
            Change limits
          </Button>
        ) : null}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <LimitLine label="Drafts" used={org.totals.requests} limit={org.limits.monthlyRequests} unit="drafts" />
        <LimitLine label="Tokens" used={tokens} limit={org.limits.monthlyTokens} unit="tokens" />
      </div>
      {org.domains.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">AI drafting use by domain in {org.organizationName}</caption>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="label py-2 pr-4 text-[0.6875rem] text-muted">Domain</th>
                <th scope="col" className="label py-2 pr-4 text-right text-[0.6875rem] text-muted">Drafts</th>
                <th scope="col" className="label py-2 pr-4 text-right text-[0.6875rem] text-muted max-sm:hidden">Failed</th>
                <th scope="col" className="label py-2 text-right text-[0.6875rem] text-muted">Tokens</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {org.domains.map((d) => (
                <tr key={d.domainId ?? d.domainName}>
                  <td className="py-2 pr-4">
                    {d.domainName}
                    {d.domainId === null ? <span className="text-muted"> (deleted)</span> : null}
                  </td>
                  <td className="py-2 pr-4 text-right tabular-nums">{formatCount(d.requests)}</td>
                  <td className="py-2 pr-4 text-right tabular-nums text-muted max-sm:hidden">{formatCount(d.failedRequests)}</td>
                  <td className="py-2 text-right tabular-nums">{formatCount(d.inputTokens + d.outputTokens)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted">No drafts this month.</p>
      )}
    </div>
  );
}

/** Use this month (or an earlier one) per organisation and domain, with the limits; the owner changes limits here. */
export function UsagePanel() {
  const me = useMe();
  const toast = useToast();
  const { organizationId } = useScope();
  const owner = isOwner(me.roles);
  const months = monthOptions();
  const [month, setMonth] = useState(months[0]?.value ?? "");
  const params = { month, ...(organizationId ? { organizationId } : {}) };
  const usage = useQuery(`ai-usage:${JSON.stringify(params)}`, () => api.ai.usage(params));
  const limits = useQuery(owner ? "ai-limits" : null, () => api.ai.limits.get());
  const [editing, setEditing] = useState<{ organizationId: string | null; name: string } | null>(null);

  const reload = () => {
    usage.reload();
    limits.reload();
  };
  const orgLimits = editing?.organizationId ? limits.data?.organizations.find((o) => o.organizationId === editing.organizationId) : undefined;

  return (
    <Card>
      <CardHeader
        title="Use and limits"
        description="Drafts and tokens used, counted per calendar month. Only counts are kept: no message content is stored."
        actions={
          <>
            <FilterSelect label="Month" value={month} onChange={setMonth} options={months} />
            {owner && limits.data ? (
              <Button size="sm" variant="outline" icon={Pencil} onClick={() => setEditing({ organizationId: null, name: "every organisation" })}>
                Default limits
              </Button>
            ) : null}
          </>
        }
      />
      <QueryView query={usage} compact>
        {(data) =>
          data.organizations.length === 0 ? (
            <EmptyState compact icon={BarChart3} title="Nothing to show">
              There are no organisations to report on.
            </EmptyState>
          ) : (
            <div className="divide-y divide-line">
              {data.organizations.map((org) => (
                <OrgUsage
                  key={org.organizationId}
                  org={org}
                  onEditLimits={owner && limits.data ? () => setEditing({ organizationId: org.organizationId, name: org.organizationName }) : undefined}
                />
              ))}
            </div>
          )
        }
      </QueryView>
      {editing && limits.data ? (
        <LimitsDialog
          title={editing.organizationId ? `Limits for ${editing.name}` : "Default limits for every organisation"}
          current={editing.organizationId ? (orgLimits ?? limits.data.default) : limits.data.default}
          usesDefault={orgLimits?.usesDefault}
          forOrganization={editing.organizationId !== null}
          onClose={() => setEditing(null)}
          onSave={async (input) => {
            if (editing.organizationId) await api.ai.limits.setForOrganization(editing.organizationId, input);
            else await api.ai.limits.setDefault({ monthlyRequests: input.monthlyRequests, monthlyTokens: input.monthlyTokens });
            toast("The limits were saved.");
            reload();
          }}
        />
      ) : null}
    </Card>
  );
}
