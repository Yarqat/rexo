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
example.org.                    TXT    "v=spf1 mx ~all"
rexo202612._domainkey.example.org. TXT "v=DKIM1; k=rsa; p=<public key>"
_dmarc.example.org.             TXT    "v=DMARC1; p=none; rua=mailto:dmarc-reports@example.org"
_rexo-verify.example.org.       TXT    "rexo-verify=<token>"`}</Code>
      <P>
        Rexo generates the DKIM key for each domain and shows you the exact record to copy. The selector name (here{" "}
        <Mono>rexo202612</Mono>, from the year and month the key was made) changes when you replace the key. Keep the
        old record for the 7 days Rexo keeps the old key, so mail signed with it still verifies. The last line is not
        a mail record: it is the one-time proof that the domain is yours, which Rexo asks for before the domain can
        receive or send.
      </P>
      <P>
        The <Mono>rua=</Mono> part of the DMARC record asks other providers to send daily reports to{" "}
        <Mono>dmarc-reports@example.org</Mono>. Rexo receives that address for every domain it hosts and shows the
        reports on the domain&apos;s Reports tab, so you do not need a mailbox for it. If you already send DMARC
        reports to another service, you can list both addresses, separated by a comma.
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

      <H2 id="mta-sts">MTA-STS and TLS reports (optional)</H2>
      <P>
        These records ask other servers to deliver to you only over encrypted connections, and to tell you when that
        fails. Turn MTA-STS on for the domain in the admin panel first; the DNS records tab then shows the exact
        values, including the policy id.
      </P>
      <Code label="Extra records for example.org">{`mta-sts.example.org.            CNAME  mail.example.org.
_mta-sts.example.org.           TXT    "v=STSv1; id=<id shown in the admin panel>"
_smtp._tls.example.org.         TXT    "v=TLSRPTv1; rua=mailto:tls-reports@example.org"`}</Code>
      <List
        items={[
          <>The <Mono>mta-sts</Mono> name must point at your mail server (a CNAME to its hostname, or an A record with its address). Rexo serves the policy file at <Mono>https://mta-sts.example.org/.well-known/mta-sts.txt</Mono> and gets a certificate for that name by itself the first time it is asked for, but only once the name points here.</>,
          <>The <Mono>id</Mono> tells other servers the policy changed. Rexo changes it whenever you change the mode or the list of mail servers; update the TXT record each time, or other servers keep the old policy for up to a week.</>,
          <>The policy lists your mail server&apos;s hostname. If other servers also receive mail for the domain (a backup MX), add them in the MTA-STS settings, or mail to them would be refused once you enforce.</>,
          <>The TLS reporting record works on its own too: it tells you when other servers had trouble with your encryption.</>,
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
          "Enforcing MTA-STS while a backup MX that is not in the policy still receives mail.",
        ]}
      />
      <Callout title="Rexo checks these for you">
        Each domain&apos;s DNS records tab in the admin panel compares what your domain publishes with what the
        server needs, record by record, including reverse DNS, and explains each mismatch in plain words. Rexo
        suggests <Mono>~all</Mono> in SPF, which asks receivers to treat other senders with suspicion rather than
        reject them outright; tighten it to <Mono>-all</Mono> once you know every service that sends as your
        domain.
      </Callout>
    </DocPage>
  );
}
