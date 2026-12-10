import { Callout, DocPage, H2, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Email deliverability basics",
  description:
    "Why email reaches the inbox or lands in spam: authentication, sender reputation, complaints, bounces and content, with the free tools for monitoring each.",
  path: "/docs/deliverability",
});

export default function Deliverability() {
  return (
    <DocPage
      href="/docs/deliverability"
      title="Deliverability basics"
      lede="Delivered means the other server accepted your message. Whether it lands in the inbox is decided by how much the receiver trusts you, and that trust is earned."
    >
      <Callout tone="warn" title="Nobody can guarantee the inbox">
        No software controls another provider&apos;s spam filter. Rexo gets the parts you control right and shows you
        clearly when something is wrong. The rest depends on how you send.
      </Callout>

      <H2 id="decides">What receivers look at</H2>
      <Table
        head={["Signal", "What it means", "What you can do"]}
        rows={[
          ["Authentication", "SPF, DKIM and DMARC all pass and agree with the From address", "Set the DNS records and keep them correct"],
          ["IP reputation", "The history of the address your server sends from", "Check it is not on a blocklist before you start, then send steadily"],
          ["Domain reputation", "The history of your domain, which follows you between servers", "Warm it up, and keep complaints low"],
          ["Complaints", "How often people press the spam button", "Only write to people who expect it, and make leaving easy"],
          ["Bounces", "How often you write to addresses that do not exist", "Check lists before sending and remove bad addresses at once"],
          ["Engagement", "Whether people open, reply and move your mail out of spam", "Send mail people want"],
        ]}
      />

      <H2 id="rules">Rules the large providers enforce</H2>
      <P>
        Gmail and Yahoo have required the following from bulk senders since 2024, and other providers have followed.
        They are good practice at any volume.
      </P>
      <List
        items={[
          "SPF and DKIM on every message, and a published DMARC policy",
          "A From address whose domain matches the one that passed SPF or DKIM",
          "A one-click unsubscribe link in marketing mail, honoured within two days",
          "A spam complaint rate kept under 0.3 percent, and ideally under 0.1 percent",
          "Valid forward and reverse DNS for the sending server",
        ]}
      />

      <H2 id="monitor">Free tools for watching your reputation</H2>
      <List
        items={[
          "Google Postmaster Tools shows your domain's reputation and complaint rate at Gmail.",
          "Microsoft SNDS shows how Outlook and Hotmail see your IP address.",
          "DMARC reports, which arrive daily once you publish a DMARC record, show who is sending as your domain.",
          "Blocklist lookups tell you whether your IP address is listed before you send your first message.",
        ]}
      />

      <H2 id="blocked">If port 25 is blocked</H2>
      <P>
        Many server providers block outgoing mail to stop abuse. Ask them to open it; many do for a genuine mail
        server. The installer and <Mono>rexo doctor</Mono> both test it. In this release Rexo needs outgoing port 25
        and does not work around a block. Sending through a relay service you are authorised to use is planned for a
        later release. A relay would not help with receiving mail, which always needs port 25 open inward.
      </P>

      <H2 id="separate">Keep everyday mail and bulk mail apart</H2>
      <P>
        A newsletter attracts more complaints than a reply to a customer. Send campaigns from a subdomain such as{" "}
        news.yourdomain.com so its reputation is tracked on its own and a bad week for the newsletter does not send
        your invoices to spam.
      </P>
    </DocPage>
  );
}
