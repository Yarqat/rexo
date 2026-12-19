"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { CircleAlert, CircleCheck, Globe, Inbox } from "lucide-react";
import { Suspense, useState } from "react";
import { useMe } from "@/components/auth";
import { DnsPanel, DomainCreateForm, VerifyPanel } from "@/components/domain-parts";
import { useScope } from "@/components/shell";
import { DeniedState, ErrorState, LoadingState } from "@/components/states";
import { Stepper } from "@/components/stepper";
import { Button, Card, LinkButton, Notice, PageHeader } from "@/components/ui";
import { api } from "@/lib/api";
import { newDomainStage, newDomainStepper } from "@/lib/domain-steps";
import { useQuery } from "@/lib/hooks";
import { can, isOwner } from "@/lib/permissions";

function Wizard() {
  const router = useRouter();
  const search = useSearchParams();
  const me = useMe();
  const { organizations, organizationId, reloadOrganizations, organizationsLoading, organizationsError } = useScope();
  // Once the domain exists its id lives in the address, so a reload or a
  // return visit lands on the right step.
  const domainId = search.get("id");
  const presetOrganization = search.get("organization") ?? organizationId;
  const [finished, setFinished] = useState(false);
  const [dnsCorrect, setDnsCorrect] = useState(false);

  const domain = useQuery(domainId ? `wizard-domain:${domainId}` : null, () => api.domains.get(domainId ?? ""));

  if (!can(me.roles, "domains.manage")) {
    return (
      <Card>
        <DeniedState what="Your account can manage mailboxes on existing domains, but cannot add new domains." />
      </Card>
    );
  }

  const current = domain.data;
  // A domain the server owner adds comes back verified: no "Prove ownership" step.
  const owner = isOwner(me.roles);
  const stage = newDomainStage(domainId, current, finished, owner);
  const stepper = newDomainStepper(current, owner, stage);

  return (
    <Card className="p-5 sm:p-7">
      <div className="mb-7">
        <Stepper steps={stepper.steps} current={stepper.current} />
      </div>

      {!domainId ? (
        organizationsError ? (
          <ErrorState error={organizationsError} onRetry={reloadOrganizations} compact />
        ) : organizationsLoading ? (
          <LoadingState label="Loading organisations" compact />
        ) : organizations.length === 0 ? (
          <Notice tone="warn" icon={CircleAlert} title="There is no organisation to add a domain to">
            A domain always belongs to an organisation. Ask the server owner to create one, or to give your account access to one.
          </Notice>
        ) : (
          <div className="max-w-xl">
            <DomainCreateForm
              organizations={organizations}
              defaultOrganizationId={organizations.some((org) => org.id === presetOrganization) ? presetOrganization : undefined}
              submitLabel="Add domain and continue"
              onCreated={(created) => {
                reloadOrganizations();
                router.replace(`/domains/new?id=${encodeURIComponent(created.id)}`);
              }}
            />
          </div>
        )
      ) : domain.error ? (
        <ErrorState error={domain.error} onRetry={domain.reload} compact />
      ) : !current ? (
        <LoadingState compact />
      ) : current.status === "suspended" ? (
        <Notice tone="danger" icon={CircleAlert} title={`${current.displayName} is suspended`}>
          Resume it from the domain&apos;s settings before continuing.
          <div className="mt-3">
            <LinkButton href={`/domains/${current.id}#settings`} variant="outline" size="sm">
              Open domain settings
            </LinkButton>
          </div>
        </Notice>
      ) : stage === "prove" ? (
        <div className="max-w-xl">
          <h2 className="heading mb-4 text-xl">Prove you own {current.displayName}</h2>
          <VerifyPanel domain={current} onVerified={() => domain.reload()} />
        </div>
      ) : stage === "dns" ? (
        <>
          <Notice tone="pass" icon={CircleCheck} title={`${current.displayName} is verified`} className="mb-6">
            Now add the records that make mail work for it.
          </Notice>
          <DnsPanel domainId={current.id} onAllCorrect={setDnsCorrect} />
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button variant={dnsCorrect ? "ink" : "outline"} onClick={() => setFinished(true)}>
              {dnsCorrect ? "Continue" : "Continue and finish DNS later"}
            </Button>
            {!dnsCorrect ? (
              <p className="prose-body min-w-0 flex-1 basis-60 text-sm text-muted">
                Mail will not work reliably until every record is correct. You can return to them from the domain&apos;s DNS tab.
              </p>
            ) : null}
          </div>
        </>
      ) : (
        <div className="flex max-w-xl flex-col gap-5">
          <div>
            <h2 className="heading text-xl">{current.displayName} has been added</h2>
            <p className="prose-body mt-2 text-[0.95rem] text-muted">
              {dnsCorrect
                ? "It is verified and every DNS record is correct. The domain is ready for mail."
                : "It is verified. Some DNS records still need attention before mail works reliably."}
            </p>
          </div>
          {!dnsCorrect ? (
            <Notice tone="warn" icon={CircleAlert} title="DNS records are not all correct yet">
              Open the domain&apos;s DNS tab to see which ones are outstanding and how to fix them.
            </Notice>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <LinkButton href={`/domains/${current.id}#mailboxes`} icon={Inbox}>
              Create mailboxes
            </LinkButton>
            <LinkButton href={`/domains/${current.id}#dns`} variant="outline">
              View DNS records
            </LinkButton>
          </div>
        </div>
      )}
    </Card>
  );
}

export default function NewDomainPage() {
  const me = useMe();
  return (
    <>
      <PageHeader
        icon={Globe}
        tone="mint"
        title="Add a domain"
        description={
          isOwner(me.roles)
            ? "Tell Rexo the domain, then point its mail here. As the server owner you do not need to prove you own it."
            : "Three steps: tell Rexo the domain, prove it is yours, then point its mail here."
        }
        back={{ href: "/domains", label: "Domains" }}
      />
      {/* useSearchParams needs a Suspense boundary so the page shell can be prerendered. */}
      <Suspense fallback={<LoadingState />}>
        <Wizard />
      </Suspense>
    </>
  );
}
