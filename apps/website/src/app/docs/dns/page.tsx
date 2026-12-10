import { Callout, Code, DocPage, H2, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "DNS records for email: MX, SPF, DKIM, DMARC and PTR",
  description:
    "The five DNS records every sending domain needs, what each one does, example values, and the mistakes that most often send mail to spam.",
  path: "/docs/dns",
});

export default function Dns() {
  return (
    <DocPage
      href="/docs/dns"
      title="DNS records"
      lede="Five records tell the rest of the internet where your mail goes and whether to trust what you send. This guide applies to any mail server."
    >
      <H2 id="five">The five records</H2>
      <Table
        head={["Record", "What it does", "Where you set it"]}
        rows={[
          ["MX", "Tells other servers where to deliver mail for your domain", "Your domain's DNS"],
          ["SPF", "Lists the servers allowed to send as your domain", "Your domain's DNS"],
          ["DKIM", "Publishes the key that proves a message was signed by you", "Your domain's DNS"],
          ["DMARC", "Says what to do with mail that fails SPF and DKIM, and where to send reports", "Your domain's DNS"],
          ["PTR", "Maps your server's IP address back to its hostname", "Your server provider's panel"],
        ]}
      />

      <H2 id="example">Example values</H2>
      <P>
        For a domain <Mono>example.org</Mono> whose mail server is <Mono>mail.example.org</Mono> at{" "}
        <Mono>203.0.113.25</Mono>:
      </P>
      <Code label="DNS zone for example.org">{`mail.example.org.               A      203.0.113.25
example.org.                    MX     10 mail.example.org.
example.org.                    TXT    "v=spf1 mx -all"
rexo2026._domainkey.example.org. TXT   "v=DKIM1; k=rsa; p=<public key>"
_dmarc.example.org.             TXT    "v=DMARC1; p=none; rua=mailto:dmarc@example.org"`}</Code>
      <P>
        Rexo generates the DKIM key for each domain and shows you the exact record to copy. The selector name (here{" "}
        <Mono>rexo2026</Mono>) changes when a key is rotated, and the old record stays valid for a while so signed
        mail already in transit still verifies.
      </P>

      <H2 id="ptr">Reverse DNS (PTR)</H2>
      <P>
        The PTR record is the one people miss, because it is not in your DNS zone. It belongs to whoever owns the IP
        address, which is your server provider. In their control panel, set the reverse DNS of your server&apos;s
        address to its hostname, so that <Mono>203.0.113.25</Mono> answers <Mono>mail.example.org</Mono> and{" "}
        <Mono>mail.example.org</Mono> answers <Mono>203.0.113.25</Mono>. Several large providers refuse mail from
        servers where these do not match.
      </P>

      <H2 id="dmarc">Tightening DMARC over time</H2>
      <List
        ordered
        items={[
          <>Start with <Mono>p=none</Mono>. Nothing is blocked, and you receive reports showing who sends as your domain.</>,
          "Read the reports for a few weeks. Make sure every legitimate sender passes SPF or DKIM.",
          <>Move to <Mono>p=quarantine</Mono>, which sends failing mail to spam.</>,
          <>When the reports are clean, move to <Mono>p=reject</Mono>.</>,
        ]}
      />

      <H2 id="mistakes">Common mistakes</H2>
      <List
        items={[
          "Two SPF records on one domain. Only one is allowed; merge them into a single record.",
          "An SPF record with more than ten lookups. Receivers treat it as failed.",
          "A DKIM key pasted with line breaks or missing characters.",
          "Jumping straight to a strict DMARC policy before checking the reports.",
          "Publishing an IPv6 address for the mail server without reverse DNS for it.",
        ]}
      />
      <Callout title="Rexo checks these for you">
        The DNS health screen compares what your domain publishes with what the server needs, record by record, and
        explains each mismatch in plain words.
      </Callout>
    </DocPage>
  );
}
