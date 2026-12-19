"use client";

import { Repeat2, Users } from "lucide-react";
import Link from "next/link";
import type { Campaign } from "@/lib/api/campaigns-types";
import { formatCount, formatDateTime, plural } from "@/lib/format";
import { Card, CardHeader, LinkButton, Notice } from "../../ui";
import { CampaignStatusBadge } from "../common";

/**
 * On a campaign that has started: who it went to (several lists,
 * exclusions, frequency cap) and the automatic resend to people who did
 * not open, with a link to the resend's own report.
 */
export function SendingSummary({ campaign }: { campaign: Campaign }) {
  const a = campaign.audience;
  const r = campaign.resend;
  const hasTargets = campaign.includeTargets.length > 0 || campaign.excludeTargets.length > 0;
  if (!hasTargets && !(a && (a.excluded || a.capped)) && !r.enabled && !campaign.resendOf && !campaign.localDelivery) return null;
  return (
    <Card>
      <CardHeader title="How it was sent" />
      <div className="flex flex-col gap-4 p-5 text-sm">
        {campaign.resendOf ? (
          <Notice tone="sky" icon={Repeat2} title="An automatic resend">
            It went to the people who showed no open or click on{" "}
            <Link className="font-semibold text-brand-text underline underline-offset-4" href={`/campaigns/mailings/${campaign.resendOf.id}`}>
              {campaign.resendOf.name}
            </Link>
            . Opens are estimates, so some who read the first one may have got it too.
          </Notice>
        ) : null}
        {hasTargets ? (
          <p className="flex gap-2">
            <Users className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
            <span>
              {campaign.listName}
              {campaign.includeTargets.map((t) => `, ${t.listName}${t.segmentName ? ` (${t.segmentName})` : ""}`).join("")}
              {campaign.excludeTargets.length
                ? `; leaving out ${campaign.excludeTargets.map((t) => `${t.listName}${t.segmentName ? ` (${t.segmentName})` : ""}`).join(", ")}`
                : ""}
              .
            </span>
          </p>
        ) : null}
        {a ? (
          <p className="text-muted">
            {formatCount(a.matched)} people on the lists, each counted once{a.excluded ? `; ${formatCount(a.excluded)} left out by exclusions` : ""}
            {a.capped ? `; ${formatCount(a.capped)} skipped by the frequency cap` : ""}.
          </p>
        ) : null}
        {campaign.localDelivery && campaign.sendAtLocal ? (
          <p className="text-muted">Delivered at {campaign.sendAtLocal.slice(11)} on {campaign.sendAtLocal.slice(0, 10)} in each person&apos;s time zone ({campaign.timeZone} for people without one).</p>
        ) : null}
        {r.enabled && !campaign.resendOf ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line px-4 py-3">
            <div className="min-w-0">
              <p className="font-semibold">Resend to people who did not open</p>
              <p className="text-muted">
                {r.campaignId
                  ? `Made ${plural(r.afterDays, "day")} after sending finished${r.subject ? `, with the subject "${r.subject}"` : ""}.`
                  : r.dueAt
                    ? `Goes out around ${formatDateTime(r.dueAt)}${r.subject ? `, with the subject "${r.subject}"` : ""}.`
                    : `${plural(r.afterDays, "day")} after sending finishes.`}
              </p>
            </div>
            {r.campaignId ? (
              <div className="flex items-center gap-2">
                {r.campaignStatus ? <CampaignStatusBadge status={r.campaignStatus as Campaign["status"]} /> : null}
                <LinkButton href={`/campaigns/mailings/${r.campaignId}`} variant="outline" size="sm" icon={Repeat2}>
                  Its report
                </LinkButton>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </Card>
  );
}
