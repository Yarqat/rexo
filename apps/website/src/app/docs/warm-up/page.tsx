import { Callout, DocPage, H2, List, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Domain warm-up: how to build sender reputation on a new domain",
  description:
    "A practical guide to warming up a new email domain or IP address: a day-by-day sending schedule, what to watch, when to slow down, and how Rexo.email's warm-up schedule does it for you.",
  path: "/docs/warm-up",
});

export default function WarmUp() {
  return (
    <DocPage
      href="/docs/warm-up"
      title="Domain warm-up"
      lede="A new domain or IP address has no history, and mail providers treat senders without history with suspicion. Warming up means earning that history gradually, with real mail to real people."
    >
      <H2 id="why">Why it matters</H2>
      <P>
        If a brand-new domain sends five thousand messages on its first day, it looks exactly like a spammer who
        registered a domain yesterday. Providers respond by delaying the mail, filing it as spam, or refusing it. The
        same five thousand messages sent after four weeks of steady, wanted mail are treated very differently.
      </P>

      <H2 id="before">Before you send anything</H2>
      <List
        items={[
          "Set up MX, SPF, DKIM, DMARC and reverse DNS, and confirm each one passes.",
          "Look up your server's IP address on the common blocklists. If it is listed, ask your provider for another.",
          "Register the domain with Google Postmaster Tools and the IP address with Microsoft SNDS.",
          "Send a few messages to your own accounts at Gmail, Outlook and Yahoo and check they arrive in the inbox.",
        ]}
      />

      <H2 id="schedule">A cautious schedule</H2>
      <P>
        This is an example, not a guarantee. The right pace depends on your list and how people respond. The pattern
        is what matters: start small, grow by no more than about half again every few days, and hold or step back
        the moment the numbers turn.
      </P>
      <Table
        head={["Days", "Messages per day", "Who to send to"]}
        rows={[
          ["1 to 3", "20 to 50", "Colleagues and customers who know you and will reply"],
          ["4 to 7", "100", "Your most active contacts"],
          ["8 to 14", "250 to 500", "People who opened or replied recently"],
          ["15 to 21", "1,000 to 2,000", "The wider active list"],
          ["22 to 30", "5,000", "The full list, still only people who signed up"],
          ["After 30", "Grow by up to half again every few days", "Keep volume steady from week to week"],
        ]}
      />

      <H2 id="watch">What to watch every day</H2>
      <Table
        head={["Number", "Healthy", "Slow down when"]}
        rows={[
          ["Bounces", "Under 2 percent", "Above 2 percent: stop and clean the list"],
          ["Spam complaints", "Under 0.1 percent", "Above 0.3 percent: pause and find out why"],
          ["Deferrals", "A handful", "Many from one provider: halve what you send them"],
          ["Inbox placement", "Your own test accounts get it in the inbox", "It starts arriving in spam"],
        ]}
      />

      <H2 id="tips">Tips that make the difference</H2>
      <List
        items={[
          "Send to people who expect your mail first. Replies and opens in the first weeks count the most.",
          "Spread sending through the day instead of one burst.",
          "Keep volume even. A quiet fortnight followed by a spike looks like a hijacked account.",
          "Split by provider. If Outlook starts deferring, slow Outlook only and keep the rest on schedule.",
          "Use a subdomain for newsletters so their reputation is separate from your everyday mail.",
          "Do not buy lists. Bought addresses bounce, complain and include traps set to catch exactly this.",
          "Make unsubscribing one click. A person who cannot leave presses the spam button instead.",
        ]}
      />

      <Callout tone="warn" title="Avoid automated warm-up networks">
        Some services warm a domain by having a pool of accounts open and reply to each other&apos;s mail
        automatically. This fakes engagement, breaks the rules of the large mail providers, and domains caught doing
        it are penalised. Rexo does not include one. Reputation that lasts comes from real recipients.
      </Callout>

      <H2 id="tools">Warm-up in Rexo</H2>
      <P>
        Each campaign sending domain has a warm-up schedule. Open it under Campaigns, Sending domains, enter the
        number of messages a day you want to reach, and start. Rexo then:
      </P>
      <List
        items={[
          "Refuses to start until MX, SPF, DKIM, DMARC and reverse DNS all pass, checked at that moment.",
          "Sets a daily limit from the cautious schedule above: 50 a day at first, 5,000 by the end of the first month, then up to half again every three days until your target.",
          "Enforces the limit in the sending engine, which is the only way campaign mail leaves the server. Every campaign on the domain shares it; when it is reached, sending waits for the next day (midnight UTC).",
          "Moves to the next day of the schedule only after a healthy day that used at least half of its limit. A quiet day holds it where it is.",
          "Steps back three days, with a note saying why, when more than 2% of a day's messages bounced or more than 0.3% were reported as spam.",
          "Paces Gmail, Outlook and Hotmail, Yahoo and AOL, and everyone else separately, and halves the pace for a provider for two days when it delayed more than 10% (or bounced more than 5%) of a day's messages.",
          "Shows sent, delivered, delayed, bounced and spam reports for each day next to the limit.",
        ]}
      />
      <P>
        Without a warm-up, a sending domain has a fixed daily limit (500 to start with), which you can change. Delays
        are learned from the reports receiving servers send back, which Postfix only sends after a message has waited a
        few hours, so a slow-down reacts to the previous day rather than the last few minutes.
      </P>
    </DocPage>
  );
}
