import { A, Callout, DocPage, H2, List, Mono, P, Table } from "@/components/docs";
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
        server. The installer and <Mono>rexo doctor</Mono> both test it. If your provider will not open it, send
        through a relay service you are authorised to use: see <A href="#relay">Sending through a relay</A>.
      </P>

      <H2 id="relay">Sending through a relay</H2>
      <P>
        A relay (sometimes called a smarthost) is another mail service that delivers your outgoing mail for you. Rexo
        can use one for the whole server, set by a server owner under Server, Outbound relay, or for one domain, set
        by a server owner or the domain&apos;s organisation administrator on the domain&apos;s page. A domain&apos;s
        own relay wins over the server-wide one.
      </P>
      <List
        items={[
          "You give the relay's host name, port, TLS mode and, if it asks for one, a user name and password. Choose STARTTLS for the usual port 587, or TLS from the first byte for port 465.",
          "The connection is always encrypted and the relay's certificate must be valid for its name, so the password is never sent to the wrong server.",
          "The password is stored encrypted and never shown again; the panel shows only that one is set and its last four characters.",
          "Send a test message tries the relay straight away and tells you which step failed: finding it, connecting, encryption, signing in or sending.",
          "Many relays only accept mail from sender addresses or domains you have confirmed with them. Add your domain there first, and add the relay to your SPF record as the relay asks.",
        ]}
      />
      <Callout tone="warn" title="A relay only helps sending">
        Receiving mail never goes through a relay. Other servers always deliver to your server on port 25, so port
        25 must still be open inward and the domain&apos;s MX record must point at your server.
      </Callout>

      <H2 id="reports">Reports that come back to you</H2>
      <P>
        Rexo receives the two kinds of reports large providers send about your domain and turns them into a summary
        on the domain&apos;s Reports tab in the admin panel. Both work once the matching DNS record is published; the
        DNS records tab shows the exact values.
      </P>
      <Table
        head={["Report", "Address it goes to", "What it tells you"]}
        rows={[
          ["DMARC aggregate", "dmarc-reports@<your domain>", "Every server that sent mail as your domain, how many messages, and whether SPF and DKIM passed for them"],
          ["TLS (TLS-RPT)", "tls-reports@<your domain>", "Whether other servers could deliver to you over an encrypted connection, and why not when they could not"],
        ]}
      />
      <P>
        The DMARC summary lists each sending address with its volume and results, and marks senders that fail both
        checks and are not your server as unknown senders: either a service you use that still needs SPF or DKIM set
        up, or someone pretending to be you. Reports are kept for 180 days. The two report addresses are reserved
        for every domain, so they cannot be used for a mailbox or alias.
      </P>

      <H2 id="mta-sts">MTA-STS: insist on encryption</H2>
      <P>
        MTA-STS lets your domain tell other servers that mail for it must only be delivered over an encrypted
        connection to your real mail server, so nobody on the way can quietly read or redirect it. Turn it on for a
        domain on its MTA-STS settings. Start in <strong>Testing</strong>: nothing changes for delivery, and the TLS
        reports show whether anything would have failed. Move to <strong>Enforce</strong> when the reports are clean.
        Rexo hosts the policy file for you with its own certificate; you publish two DNS records (see{" "}
        <A href="/docs/dns#mta-sts">DNS records</A>). To switch it off later, choose <strong>Withdrawing</strong>{" "}
        first, so other servers forget the policy, and switch it off after a week.
      </P>

      <H2 id="blocklists">Blocklist checks on incoming mail</H2>
      <P>
        The spam filter looks up every incoming connection and the links in a message on public blocklists. Most
        blocklists refuse to answer questions that come through large public DNS services, so Rexo runs its own
        private DNS resolver that asks the internet directly and checks DNSSEC signatures. It is set up by the
        installer; <Mono>rexo doctor</Mono> checks that it answers and that a blocklist test query works.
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
