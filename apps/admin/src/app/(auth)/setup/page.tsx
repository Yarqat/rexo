"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { CircleAlert, CircleCheck, Info } from "lucide-react";
import { useState } from "react";
import { useAuth } from "@/components/auth";
import { AuthCard, AuthFrame } from "@/components/auth-frame";
import { DnsPanel, DomainCreateForm, VerifyPanel, isCorrect } from "@/components/domain-parts";
import { MailboxCreateForm } from "@/components/mailboxes";
import { ErrorState, FullScreenLoader, LoadingState } from "@/components/states";
import { Stepper } from "@/components/stepper";
import { Button, FormError, LinkButton, Notice, PasswordField, TextField } from "@/components/ui";
import { api, toApiError } from "@/lib/api";
import type { Domain } from "@/lib/api/types";
import { useAction, useQuery, useStored } from "@/lib/hooks";
import { type SetupPhase, setupStage, setupStepper } from "@/lib/domain-steps";
import { checkEmail, checkPassword, collect, required } from "@/lib/validate";

/**
 * Where the wizard has got to. Only ids and step names are kept in the
 * browser, never the token or a password. Everything else is read back from
 * the server, so setup can be continued later or on another device.
 */
type Phase = SetupPhase;
interface Progress {
  domainId?: string;
  phase?: Phase;
}
const PROGRESS_KEY = "rexo-admin-setup";

function parseProgress(text: string): Progress {
  try {
    const value: unknown = JSON.parse(text || "{}");
    if (typeof value !== "object" || value === null) return {};
    const raw = value as Record<string, unknown>;
    const phase = raw.phase === "dns" || raw.phase === "mailbox" || raw.phase === "done" ? raw.phase : undefined;
    return { domainId: typeof raw.domainId === "string" ? raw.domainId : undefined, phase };
  } catch {
    return {};
  }
}

type AccountField = "token" | "name" | "email" | "password" | "confirm" | "organizationName";

function AccountStep({ onDone }: { onDone: () => void }) {
  const router = useRouter();
  const { refresh } = useAuth();
  // `rexo setup-link` on the server prints a link that carries the token.
  // Either form is accepted: ?token=... or #token=... (the second never reaches server logs).
  const [token, setToken] = useState(
    () =>
      new URLSearchParams(window.location.hash.slice(1)).get("token") ??
      new URLSearchParams(window.location.search).get("token") ??
      "",
  );
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  // Ticked to start with, as the owner asked; unticking sends nothing.
  const [releaseNews, setReleaseNews] = useState(true);
  const [errors, setErrors] = useState<Partial<Record<AccountField, string>>>({});

  const bootstrap = useAction(async () => {
    await api.setup.bootstrap({
      token: token.trim(),
      name: name.trim(),
      email: email.trim().toLowerCase(),
      password,
      organizationName: organizationName.trim(),
      releaseNews,
    });
    // Bootstrap sets the session cookies itself, so the owner is already signed in.
    return (await refresh()).status;
  });

  const submit = async () => {
    const checked = collect<AccountField>({
      token: required(token, "the setup token"),
      name: required(name, "your name"),
      email: checkEmail(email, "your email address"),
      password: checkPassword(password),
      confirm: confirm === password ? null : "The two passwords are not the same.",
      organizationName: required(organizationName, "a name for your organisation"),
    });
    setErrors(checked.errors);
    if (!checked.ok) return;
    const result = await bootstrap.run();
    if (!result.ok) return;
    if (result.value === "signed-in") {
      // Drop the token from the address bar and history.
      router.replace("/setup");
      onDone();
    } else {
      // The account exists but the browser did not keep the session (cookies blocked, for example).
      router.replace("/login?next=/setup");
    }
  };

  const fieldError = (field: AccountField) => errors[field] ?? bootstrap.error?.fields[field];

  return (
    <form
      noValidate
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div>
        <h1 className="heading text-2xl">Welcome. Let&apos;s set up your mail server.</h1>
        <p className="prose-body mt-2 text-[0.95rem] text-muted">
          First, create the owner account. The owner can manage everything on this server.
        </p>
      </div>
      <TextField
        label="Setup token"
        value={token}
        onChange={setToken}
        mono
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={fieldError("token")}
        hint={
          <>
            Shown once at the end of installation. Lost it? Run <code className="font-mono text-xs text-ink">rexo setup-link</code> on the
            server.
          </>
        }
      />
      <div className="grid gap-5 sm:grid-cols-2">
        <TextField label="Your name" value={name} onChange={setName} autoComplete="name" error={fieldError("name")} />
        <TextField
          label="Your email address"
          type="email"
          value={email}
          onChange={setEmail}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          error={fieldError("email")}
          hint="You will sign in with this. Use one you can already read."
        />
      </div>
      <PasswordField
        label="Password"
        value={password}
        onChange={setPassword}
        error={fieldError("password")}
        hint="At least 10 characters. A few unrelated words work well."
      />
      <PasswordField label="Password again" value={confirm} onChange={setConfirm} error={fieldError("confirm")} />
      <TextField
        label="Organisation name"
        value={organizationName}
        onChange={setOrganizationName}
        autoComplete="organization"
        placeholder="Example Trading Ltd"
        error={fieldError("organizationName")}
        hint="Your company or group. Domains and mailboxes are kept under it. You can add more organisations later."
      />
      <label htmlFor="setup-release-news" className="flex cursor-pointer items-start gap-3">
        <input
          id="setup-release-news"
          type="checkbox"
          checked={releaseNews}
          onChange={(event) => setReleaseNews(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]"
        />
        <span className="min-w-0">
          <span className="block text-sm font-semibold">Email me security alerts and release news from Rexo (unsubscribe in any email)</span>
          <span className="prose-body block text-sm text-muted">
            Sent to the address above. Only that address and the Rexo version go to rexo.email, once.
          </span>
        </span>
      </label>
      <FormError error={bootstrap.error} known={["token", "name", "email", "password", "organizationName"]} />
      <div>
        <Button type="submit" size="lg" busy={bootstrap.busy}>
          Create owner account
        </Button>
      </div>
    </form>
  );
}

function StepHeading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="heading text-2xl">{title}</h1>
      {children ? <p className="prose-body mt-2 text-[0.95rem] text-muted">{children}</p> : null}
    </div>
  );
}

function ReadyStep({ domain }: { domain: Domain }) {
  const dns = useQuery(`setup-dns:${domain.id}`, () => api.domains.dns(domain.id));
  // Asked from the server, so the answer is right after a reload or on another device.
  const mailboxes = useQuery(`setup-mailboxes:${domain.id}`, () => api.mailboxes.list({ domainId: domain.id, pageSize: 1 }));
  const outstanding = dns.data ? dns.data.records.filter((record) => !isCorrect(record)) : [];
  return (
    <div className="flex flex-col gap-5">
      <StepHeading title="Setup is finished">Here is where things stand for {domain.displayName}.</StepHeading>
      <ul className="flex flex-col gap-3">
        <li>
          <Notice tone="pass" icon={CircleCheck} title={`${domain.displayName} is verified`} />
        </li>
        <li>
          {dns.loading ? (
            <LoadingState label="Checking DNS records" compact />
          ) : dns.error ? (
            <Notice tone="warn" icon={CircleAlert} title="DNS records could not be checked just now">
              {dns.error.message} You can check them at any time from the domain&apos;s page.
            </Notice>
          ) : outstanding.length === 0 ? (
            <Notice tone="pass" icon={CircleCheck} title="All DNS records are correct" />
          ) : (
            <Notice tone="warn" icon={CircleAlert} title={`${outstanding.length} DNS record${outstanding.length === 1 ? " still needs" : "s still need"} attention`}>
              Still to fix: {outstanding.map((record) => record.type).join(", ")}. Until then, mail may not arrive or may be treated as spam
              by other providers. Open the domain&apos;s DNS page to see what to change.
            </Notice>
          )}
        </li>
        <li>
          {mailboxes.loading ? (
            <LoadingState label="Checking mailboxes" compact />
          ) : mailboxes.error ? (
            <Notice tone="warn" icon={CircleAlert} title="Mailboxes could not be checked just now">
              {mailboxes.error.message}
            </Notice>
          ) : mailboxes.data && mailboxes.data.total > 0 ? (
            <Notice tone="pass" icon={CircleCheck} title="Your first mailbox exists" />
          ) : (
            <Notice tone="neutral" icon={Info} title="No mailbox yet">
              Create one from the Mailboxes page when you are ready.
            </Notice>
          )}
        </li>
      </ul>
      <Notice tone="brand" icon={Info} title="Protect your owner account">
        Turn on two-step sign-in under Account security. It asks for a code from your phone as well as your password.
      </Notice>
      <div className="flex flex-wrap gap-2">
        {/* The server checks (name, reverse DNS, firewall, port 25, certificate) and a test message come next. */}
        <LinkButton href="/get-started" size="lg">
          Finish setting up
        </LinkButton>
        <LinkButton href={`/domains/${domain.id}#dns`} variant="outline" size="lg">
          View DNS records
        </LinkButton>
      </div>
    </div>
  );
}

function SignedInSteps() {
  const [progressText, setProgressText] = useStored(PROGRESS_KEY, "");
  const progress = parseProgress(progressText);
  const save = (next: Progress) => setProgressText(JSON.stringify(next));
  const [dnsCorrect, setDnsCorrect] = useState(false);
  const [madeMailbox, setMadeMailbox] = useState(false);

  const organizations = useQuery("setup-organizations", () => api.organizations.list({ pageSize: 100 }));
  // Without a remembered domain (new browser, cleared storage), pick up the first one that exists.
  const domain = useQuery(`setup-domain:${progress.domainId ?? ""}`, async (): Promise<Domain | null> => {
    if (progress.domainId) {
      try {
        return await api.domains.get(progress.domainId);
      } catch (caught) {
        // It was deleted since; start the domain step again.
        if (toApiError(caught).isNotFound) return null;
        throw caught;
      }
    }
    const first = await api.domains.list({ pageSize: 1 });
    return first.items[0] ?? null;
  });

  if (domain.error) return <ErrorState error={domain.error} onRetry={domain.reload} compact />;
  if (domain.loading || domain.data === undefined) return <LoadingState label="Loading your setup" compact />;

  const current = domain.data;
  const phase: Phase = progress.phase ?? "dns";
  // The owner's own domain comes back verified, so "Prove ownership" is
  // shown only for a domain that still needs it (one added before that).
  const stage = setupStage(current, phase);
  const stepper = setupStepper(current, stage);

  const later = (
    <p className="prose-body mt-6 border-t border-line pt-5 text-sm text-muted">
      Need a break? Your progress is saved.{" "}
      <Link href="/get-started" className="font-semibold text-brand-text hover:underline">
        Leave setup and see what is left to do
      </Link>
      . You can come back to this page at any time.
    </p>
  );

  return (
    <>
      <div className="mb-7">
        <Stepper steps={stepper.steps} current={stepper.current} />
      </div>

      {stage === "domain" ? (
        <>
          <StepHeading title="Add your domain">Mail needs a domain of your own. You can add more later.</StepHeading>
          {organizations.error ? (
            <ErrorState error={organizations.error} onRetry={organizations.reload} compact />
          ) : !organizations.data ? (
            <LoadingState compact />
          ) : (
            <DomainCreateForm
              organizations={organizations.data.items}
              onCreated={(created) => {
                save({ domainId: created.id, phase: "dns" });
              }}
              submitLabel="Add domain and continue"
            />
          )}
        </>
      ) : null}

      {stage === "prove" && current ? (
        <>
          <StepHeading title={`Prove you own ${current.displayName}`} />
          {current.status === "suspended" ? (
            <Notice tone="danger" icon={CircleAlert} title="This domain is suspended">
              Open the domain&apos;s page in the admin panel to resume it, then come back here.
            </Notice>
          ) : (
            <VerifyPanel
              domain={current}
              onVerified={(verified) => {
                save({ domainId: verified.id, phase: "dns" });
                domain.reload();
              }}
            />
          )}
        </>
      ) : null}

      {stage === "dns" && current ? (
        <>
          <StepHeading title="Add the DNS records for mail">
            These records tell the rest of the internet to deliver {current.displayName} mail to this server and to trust what it sends.
          </StepHeading>
          <DnsPanel domainId={current.id} onAllCorrect={setDnsCorrect} />
          <div className="mt-6 flex flex-wrap gap-2">
            <Button variant={dnsCorrect ? "ink" : "outline"} onClick={() => save({ domainId: current.id, phase: "mailbox" })}>
              {dnsCorrect ? "Continue" : "Continue and finish DNS later"}
            </Button>
          </div>
          {!dnsCorrect ? (
            <p className="prose-body mt-3 text-sm text-muted">
              You can carry on while DNS catches up, but mail will not work reliably until every record is correct.
            </p>
          ) : null}
        </>
      ) : null}

      {stage === "mailbox" && current ? (
        <>
          <StepHeading title="Create your first mailbox">
            A mailbox is an email address with its own password and storage. Start with your own.
          </StepHeading>
          <MailboxCreateForm
            domains={[current]}
            fixedDomain={current}
            onCreated={() => setMadeMailbox(true)}
            onDone={() => save({ domainId: current.id, phase: "done" })}
            doneLabel="Continue"
          />
          {!madeMailbox ? (
            // Hidden once the mailbox exists, so its password is not lost by a stray click.
            <div className="mt-6 flex flex-wrap gap-2">
              <Button variant="ghost" onClick={() => save({ domainId: current.id, phase: "dns" })}>
                Back to DNS records
              </Button>
              <Button variant="ghost" onClick={() => save({ domainId: current.id, phase: "done" })}>
                Skip for now
              </Button>
            </div>
          ) : null}
        </>
      ) : null}

      {stage === "ready" && current ? <ReadyStep domain={current} /> : null}

      {stage !== "ready" ? later : null}
    </>
  );
}

export default function SetupPage() {
  const { state, refresh } = useAuth();
  const [accountDone, setAccountDone] = useState(false);

  if (state.status === "loading") return <FullScreenLoader label="Checking this server" />;

  return (
    <AuthFrame title="Set up your server" wide>
      <AuthCard>
        {state.status === "error" ? (
          <ErrorState error={state.error} onRetry={() => void refresh()} compact />
        ) : state.status === "needs-setup" ? (
          <>
            <div className="mb-7">
              <Stepper {...setupStepper(null, "account")} />
            </div>
            <AccountStep onDone={() => setAccountDone(true)} />
          </>
        ) : state.status === "signed-out" ? (
          <div className="flex flex-col gap-5">
            <StepHeading title="This server already has an owner">
              The owner account was created earlier. Sign in with it to continue setting up, or to open the admin panel.
            </StepHeading>
            <div>
              <LinkButton href="/login?next=/setup" size="lg">
                Sign in
              </LinkButton>
            </div>
          </div>
        ) : (
          <>
            {accountDone ? (
              <Notice tone="pass" icon={CircleCheck} title="Owner account created" className="mb-6">
                You are signed in. Next, connect your domain.
              </Notice>
            ) : null}
            <SignedInSteps />
          </>
        )}
      </AuthCard>
    </AuthFrame>
  );
}
