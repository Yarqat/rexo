import Link from "next/link";
import { Callout, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Campaigns: newsletters and bulk email from your own server",
  description:
    "How campaigns work in Rexo.email: sending subdomains, subscriber lists with consent records, imports, a sign-up form with email confirmation, one-click unsubscribe, bounce and complaint handling, address checking with ZeroBounce or NeverBounce, and reports.",
  path: "/docs/campaigns",
});

const link = "font-semibold text-brand-text underline underline-offset-4";

export default function Campaigns() {
  return (
    <DocPage
      href="/docs/campaigns"
      title="Campaigns"
      lede="Send newsletters, announcements and product updates to the people who asked for them, from the same server that runs your everyday mail."
    >
      <P>
        Campaigns live in the admin panel under <strong>Campaigns</strong>. The server owner and each organisation&apos;s
        administrators can use them. Domain administrators cannot: a campaign affects the reputation of the whole
        organisation, so it is an organisation-level decision.
      </P>

      <H2 id="how">How a campaign works</H2>
      <List
        ordered
        items={[
          "Add a sending domain, such as news.yourdomain.com, and publish the DNS records it shows.",
          "Create a list and add people: one by one, by importing a file, or from a sign-up form on your website.",
          "Optionally check the list with an address-verification service.",
          "Write the message or start from a template, preview it, and send yourself a test.",
          "Send now or at a set time. Rexo paces delivery and stays inside the domain's daily limit.",
          "Read the report: sent, delivered, bounced, unsubscribed, spam reports, and clicks and opens if you turned them on.",
        ]}
      />

      <H2 id="subdomain">A separate sending subdomain</H2>
      <P>
        Campaigns go out from a subdomain, for example <Mono>news.yourdomain.com</Mono>, with its own DKIM key and its
        own reputation. Your everyday mail from <Mono>yourdomain.com</Mono> is kept apart from it. Add one under{" "}
        <strong>Campaigns → Sending domains</strong>; it must be a subdomain of a domain you have already verified.
      </P>
      <P>Rexo shows five records to publish, and checks them when you press Check now:</P>
      <Table
        head={["Record", "Why"]}
        rows={[
          ["MX for the subdomain, pointing to this server", "Bounce reports and spam reports come back here, which is how Rexo learns that an address no longer works"],
          ["SPF (TXT) for the subdomain", "Says this server may send for it"],
          ["DKIM (TXT) at the name shown", "The subdomain's own signing key"],
          ["DMARC", "The subdomain's own record, or your main domain's: receivers fall back to it"],
          ["Reverse DNS (PTR) of the server", "The same one your everyday mail needs"],
        ]}
      />
      <P>
        Campaigns cannot be sent, and a warm-up cannot start, until all five pass. A new subdomain has no history with
        mail providers; see{" "}
        <Link className={link} href="/docs/warm-up">
          Domain warm-up
        </Link>
        .
      </P>

      <H2 id="lists">Lists and consent</H2>
      <P>
        Every subscriber record keeps how and when the person joined, who recorded it, and how they agreed. This is what
        the law requires in most countries, and it is also what keeps complaints low enough for your mail to keep
        arriving. A subscriber is one of: waiting for confirmation, subscribed, unsubscribed, bounced or reported spam.
      </P>
      <H3 id="add">Adding people</H3>
      <List
        items={[
          "One at a time: type the address, say how the person agreed (for example \"Asked at the shop on 3 May\"), and confirm that they did.",
          "From a file: a CSV file whose first line names the columns, with one called email. A name column is optional, and any other column becomes a merge field. Rexo checks every row first and lists what it will skip and why (not an address, a repeat, already on the list, or on the suppression list). Before importing you describe how the people agreed and confirm it; that statement, your name and the time are kept with every subscriber.",
          "From the sign-up form: copy the form from the list's Sign-up form tab into your website. It needs no script.",
          "Through the API, with the same consent fields.",
        ]}
      />
      <Callout tone="warn" title="Campaigns are for people who signed up">
        Sending to bought or scraped lists gets a server blocklisted, and a blocklisted server cannot deliver invoices or
        password resets either. Rexo has no tools for cold email: no list buying, no rotating addresses, no automated
        engagement. It caps daily volume and pauses a campaign when bounces or complaints pass safe levels.
      </Callout>

      <H2 id="form">The sign-up form</H2>
      <P>
        Every sign-up gets an email asking the person to confirm, from the list&apos;s sending domain. Nobody is added
        until they click the button on the confirmation page, so someone cannot sign up another person, and a link
        checker opening the message does not confirm anything. Sign-ups are limited per visitor and per list, and a
        hidden field catches simple bots. Afterwards people see a page telling them to check their inbox, or a page of
        your own if you set one in the list&apos;s settings.
      </P>

      <H2 id="suppression">The suppression list</H2>
      <P>
        Each organisation has one suppression list. An address on it never receives a campaign from that organisation,
        whatever list it is on, and no import or administrator can add it back to a list.
      </P>
      <Table
        head={["Why it is there", "Who can take it off"]}
        rows={[
          ["The person unsubscribed", "Only the person, by signing up again on the form and confirming"],
          ["The person reported a message as spam", "Only the person, the same way"],
          ["The address does not exist (hard bounce)", "An administrator, if they know it works now"],
          ["Three delivery failures in a row (soft bounces)", "An administrator"],
          ["Added by an administrator", "An administrator"],
        ]}
      />

      <H2 id="write">Writing a campaign</H2>
      <P>
        A campaign has a subject, a sender name and address on the sending domain, an optional reply-to address, and the
        message in HTML. The plain-text version is made from the HTML unless you write one. Start from a saved template
        if you like. Merge fields fill in each person&apos;s details:
      </P>
      <Table
        head={["Write", "Becomes"]}
        rows={[
          [<Mono key="a">{"{{ name }}"}</Mono>, "The person's name, or nothing"],
          [<Mono key="b">{"{{ first_name | there }}"}</Mono>, "The first name, or \"there\" when there is none"],
          [<Mono key="c">{"{{ email }}"}</Mono>, "Their address"],
          [<Mono key="d">{"{{ company }}"}</Mono>, "Any column from an import, by its name"],
          [<Mono key="e">{"{{ unsubscribe_url }}"}</Mono>, "Their own unsubscribe link"],
          [<Mono key="f">{"{{ postal_address }}"}</Mono>, "The list's postal address"],
        ]}
      />
      <P>
        Every message ends with an unsubscribe link and the list&apos;s postal address unless you place them yourself.
        The postal address is required before a campaign can be sent, because anti-spam laws in many countries ask for
        it. The preview shows the message as the first person on the list will see it and warns about merge fields the
        list has no data for. A test goes to up to five addresses, with [Test] in the subject.
      </P>

      <H2 id="sending">Sending</H2>
      <List
        items={[
          "Recipients are fixed when sending starts: everyone subscribed, minus suppressed addresses and addresses an address check marked bad. You can also leave out risky ones.",
          "The sending domain's daily limit is never passed. When it is reached, sending waits and carries on after midnight (UTC); the campaign page says so.",
          "Gmail, Outlook and Hotmail, Yahoo and AOL, and everyone else each get their own pace, so one provider slowing down does not hold up the rest.",
          "Each person gets exactly one message, even if the server restarts mid-send. If it is not certain whether a message left, it is marked failed rather than sent again.",
          "You can pause, resume or cancel at any time. Cancelling stops messages that have not gone yet.",
        ]}
      />

      <H2 id="unsubscribe">Unsubscribing</H2>
      <P>
        Each campaign message carries a visible unsubscribe link and the <Mono>List-Unsubscribe</Mono> and{" "}
        <Mono>List-Unsubscribe-Post</Mono> headers that let Gmail, Outlook, Yahoo and Apple Mail show their own unsubscribe
        button. That button removes the person at once, without a sign-in. The link in the message opens a page with one
        button. Either way the address goes on the suppression list.
      </P>

      <H2 id="bounces">Bounces and complaints</H2>
      <P>
        Every message is sent with its own return address on the sending subdomain. Delivery reports come back to it,
        and Rexo reads them:
      </P>
      <Table
        head={["What happened", "What Rexo does"]}
        rows={[
          ["The receiving server accepted the message", "Counts it as delivered"],
          ["Delivery is taking longer than usual", "Counts it as delayed, which feeds the warm-up's slow-down"],
          ["The address does not exist", "Marks the subscriber bounced and suppresses the address"],
          ["The mailbox is full or the server refused for now", "Counts a soft bounce; three in a row suppress the address"],
          ["The recipient reported the message as spam", "Marks them, suppresses the address, where the provider sends reports"],
          ["Over 5% of at least 50 messages bounced", "Pauses the campaign and says why"],
          ["Over 0.3% of at least 200 messages (or 10 in all) were reported as spam", "Pauses the campaign and says why"],
        ]}
      />
      <P>
        Spam reports arrive through providers&apos; feedback loops. Yahoo and Microsoft send them to an address you
        register with them: use <Mono>fbl@</Mono> on your sending subdomain. Gmail does not send individual reports; its
        figures appear in Google Postmaster Tools, grouped by the Feedback-ID header Rexo adds. Resuming a campaign that
        paused by itself is allowed, but if the numbers stay high it pauses again at the next report.
      </P>

      <H2 id="verify">Checking addresses first</H2>
      <P>
        Under <strong>Campaigns → Address checking</strong>, connect ZeroBounce or NeverBounce with your own account and
        API key. The key is checked with the service, stored encrypted, and never shown again (only its last four
        characters). You can then check one address, or a whole list from its Address checks tab in the background.
        Results are stored with each subscriber as good, risky or bad, along with the service&apos;s own verdict.
        Addresses marked bad are always left out of campaigns. Each address costs one credit with the service; the
        panel shows how many you have left. Rexo adds no charge of its own.
      </P>

      <H2 id="status">Sent, delivered, opened</H2>
      <List
        items={[
          "Sent: your server accepted the message.",
          "Delivered: the receiving server accepted it. Some servers never report a delivery, so this can stay below sent.",
          "Bounced, delayed, unsubscribed, reported spam: exact, from the reports that come back.",
          "Clicks: counted only if you turn on click tracking for the campaign. Links then pass through a signed address on your server, which forwards to the original. Off by default.",
          "Opens: only if you turn on open estimates. Many mail apps block the tiny image this needs, or load it on their own, so the figure is always an estimate. Off by default.",
        ]}
      />
    </DocPage>
  );
}
