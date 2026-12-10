import { Callout, Code, DocPage, H2, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "API and integrations",
  description:
    "Connect your own apps to Rexo.email: the REST API for domains, mailboxes and campaigns, sending mail from your application, signed webhooks, and verification-service connectors.",
  path: "/docs/api",
});

export default function Api() {
  return (
    <DocPage
      href="/docs/api"
      title="API and integrations"
      lede="Anything you can do in the admin panel, your own software can do too. Create mailboxes from your sign-up flow, send mail from your app, and get told the moment something changes."
      planned
    >
      <H2 id="overview">What you can connect</H2>
      <Table
        head={["You want to", "Use"]}
        rows={[
          ["Create domains, mailboxes and aliases from your own system", "The REST API"],
          ["Send receipts, alerts and password resets from your app", "Authenticated sending, over SMTP today in any language"],
          ["Add subscribers and start campaigns from your site", "The REST API"],
          ["React when a domain is verified, a quota fills or a backup fails", "Webhooks"],
          ["Check addresses before sending", "A verification connector such as ZeroBounce"],
        ]}
      />

      <H2 id="rest">The REST API</H2>
      <P>
        The API lives on your own server under <Mono>/api/v1</Mono> and speaks JSON. It is described by an OpenAPI
        document served alongside it, so you can generate a client for your language.
      </P>
      <Code label="List the domains in an organisation">{`curl https://mail.yourdomain.com/api/v1/domains \\
  -H "Authorization: Bearer $REXO_TOKEN"`}</Code>
      <Code label="Create a mailbox">{`curl -X POST https://mail.yourdomain.com/api/v1/mailboxes \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{
    "address": "hana@yourdomain.com",
    "displayName": "Hana Novak",
    "quotaMb": 5120,
    "invite": true
  }'`}</Code>
      <P>Planned resources:</P>
      <Table
        head={["Path", "What it manages"]}
        rows={[
          [<Mono key="o">/organizations</Mono>, "The companies hosted on the server"],
          [<Mono key="d">/domains</Mono>, "Domains, verification and DNS checks"],
          [<Mono key="m">/mailboxes</Mono>, "Mailboxes, quotas and invitations"],
          [<Mono key="a">/aliases, /groups</Mono>, "Aliases and team addresses"],
          [<Mono key="q">/queue, /delivery-events</Mono>, "What is waiting, and what happened to each message"],
          [<Mono key="b">/backups, /restores</Mono>, "Backups and recovery"],
          [<Mono key="h">/health</Mono>, "Service status"],
        ]}
      />

      <H2 id="auth">Tokens and permissions</H2>
      <List
        items={[
          "Create a token in the admin panel. Each token belongs to one organisation and carries only the permissions you tick.",
          "Tokens can be given an expiry date and revoked at any time.",
          "Every request is recorded in the audit log with the token that made it.",
          "Requests are rate limited per token. A response over the limit says when to try again.",
        ]}
      />
      <Callout tone="warn" title="Keep tokens out of your code">
        Store a token in an environment variable or a secrets manager. Never commit it to a repository or put it in a
        web page or mobile app.
      </Callout>

      <H2 id="send">Sending mail from your app</H2>
      <P>
        Any language can send through Rexo using standard SMTP. Create an app password for the sending address and
        connect on port 587 with encryption. Messages are signed with your domain&apos;s DKIM key like any other.
      </P>
      <Code label="Node.js with Nodemailer">{`import nodemailer from "nodemailer";

const transport = nodemailer.createTransport({
  host: "mail.yourdomain.com",
  port: 587,
  secure: false, // upgraded with STARTTLS
  auth: { user: "billing@yourdomain.com", pass: process.env.REXO_APP_PASSWORD },
});

await transport.sendMail({
  from: "Billing <billing@yourdomain.com>",
  to: "customer@example.com",
  subject: "Your receipt",
  text: "Thank you for your payment.",
});`}</Code>
      <P>
        Sending limits apply to app passwords just as they do to people, so a bug in your code cannot empty your
        reputation in an afternoon. An HTTP endpoint for sending is planned alongside the campaigns API.
      </P>

      <H2 id="webhooks">Webhooks</H2>
      <P>
        Give Rexo a URL and choose the events you care about. Each delivery is a JSON POST signed with a secret you
        hold, so your server can confirm it came from Rexo. Failed deliveries are retried.
      </P>
      <Table
        head={["Event", "Sent when"]}
        rows={[
          ["domain.verified", "A domain passes its ownership check"],
          ["mailbox.created, mailbox.suspended", "An account is added or switched off"],
          ["quota.exceeded", "A mailbox or domain reaches its limit"],
          ["message.delivered, message.bounced", "A sent message reaches the other server, or is refused"],
          ["service.degraded", "A part of the server stops responding"],
          ["backup.completed, backup.failed", "A backup run finishes"],
        ]}
      />
      <Code label="Example delivery">{`POST /your/webhook
X-Rexo-Signature: sha256=<signature of the body>

{
  "event": "message.bounced",
  "at": "2026-12-11T09:42:09Z",
  "data": {
    "from": "news@news.yourdomain.com",
    "to": "j.doe@example.com",
    "reason": "Mailbox does not exist",
    "permanent": true
  }
}`}</Code>

      <H2 id="connectors">Connectors</H2>
      <List
        items={[
          "Address verification: connect your own ZeroBounce account to check single addresses and whole lists.",
          "DNS providers: let Rexo add and update records for you, with a preview before anything changes.",
          "Metrics: a Prometheus endpoint for the monitoring you already run.",
          "Relays: send through a relay service you are authorised to use, per server or per domain.",
        ]}
      />
    </DocPage>
  );
}
