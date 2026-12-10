import Link from "next/link";
import { Callout, DocPage, H2, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Campaigns: newsletters and bulk email from your own server",
  description:
    "How campaigns work in Rexo.email: subscriber lists, consent, one-click unsubscribe, bounce handling, address checking, sending subdomains and delivery reports.",
  path: "/docs/campaigns",
});

export default function Campaigns() {
  return (
    <DocPage
      href="/docs/campaigns"
      title="Campaigns"
      lede="Send newsletters, announcements and product updates to many people at once, from the same server that runs your everyday mail."
      planned
    >
      <H2 id="how">How a campaign works</H2>
      <List
        ordered
        items={[
          "Create a list and add subscribers, by import or from a sign-up form.",
          "Write the message, or start from a saved template.",
          "Check the list. Addresses that are invalid or risky are flagged before you send.",
          "Send now or schedule it. Rexo paces delivery to stay inside the domain's daily limit.",
          "Read the report: sent, delivered, bounced, unsubscribed, and opened where that can be known.",
        ]}
      />

      <H2 id="lists">Lists and consent</H2>
      <P>
        Every subscriber record keeps how and when the person joined. Imports ask you to confirm that the people in
        the file agreed to hear from you. This is what the law requires in most countries, and it is also what keeps
        complaints low enough for your mail to keep arriving.
      </P>
      <Callout tone="warn" title="Campaigns are for people who signed up">
        Sending to bought or scraped lists gets a server blocklisted, and a blocklisted server cannot deliver
        invoices or password resets either. Rexo limits unusual sending and suspends a campaign when bounces or
        complaints pass safe levels.
      </Callout>

      <H2 id="unsubscribe">Unsubscribing</H2>
      <P>
        Each campaign message carries a visible unsubscribe link and the <Mono>List-Unsubscribe</Mono> headers that
        let Gmail, Outlook and Apple Mail show their own unsubscribe button. One click removes the person at once.
        They are added to a suppression list, so a later import cannot add them back by mistake.
      </P>

      <H2 id="bounces">Bounces and complaints</H2>
      <Table
        head={["What happened", "What Rexo does"]}
        rows={[
          ["The address does not exist", "Removes it from the list and suppresses it"],
          ["The mailbox is full or the server is busy", "Retries, then suppresses after repeated failures"],
          ["The recipient marked the message as spam", "Suppresses the address, where the provider reports it"],
          ["Bounces pass the safe level mid-send", "Pauses the campaign and tells you why"],
        ]}
      />

      <H2 id="verify">Checking addresses first</H2>
      <P>
        Connect a verification service such as ZeroBounce with your own account, and Rexo can check a whole list
        before a send or a single address as it is typed into a form. Results are stored with the subscriber as
        good, risky or bad. The provider&apos;s own charges apply; Rexo adds none.
      </P>

      <H2 id="subdomain">A separate sending subdomain</H2>
      <P>
        Campaigns go out from a subdomain, for example <Mono>news.yourdomain.com</Mono>, with its own DKIM key and
        its own reputation. Your everyday mail from <Mono>yourdomain.com</Mono> is kept apart from it. A new
        subdomain needs warming up like any other; see{" "}
        <Link className="font-semibold text-brand-text underline underline-offset-4" href="/docs/warm-up">
          Domain warm-up
        </Link>
        .
      </P>

      <H2 id="status">Sent, delivered, read</H2>
      <List
        items={[
          "Sent: your server accepted the message.",
          "Delivered: the recipient's server accepted it. This is exact.",
          "Read: the recipient's mail app loaded the message. Many apps block or disguise this, so treat it as a hint.",
        ]}
      />
    </DocPage>
  );
}
