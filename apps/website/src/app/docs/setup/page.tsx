import { A, Callout, Code, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "First-time setup",
  description:
    "Finish setting up Rexo.email in the browser: create the owner account, add your first domain, prove you own it, publish the DNS records and create your first mailbox.",
  path: "/docs/setup",
});

export default function Setup() {
  return (
    <DocPage
      href="/docs/setup"
      title="First-time setup"
      lede="The installer ends with a one-time link. Opening it starts a short wizard in the admin panel that takes you from an empty server to a working mailbox."
    >
      <H2 id="before">Before you open the link</H2>
      <List
        items={[
          <>The hostname you gave the installer (for example <Mono>mail.example.org</Mono>) must point to the server with an A record.</>,
          "Ports 80 and 443 must be reachable from the internet, so a certificate can be issued.",
        ]}
      />
      <P>
        The certificate usually arrives a few minutes after the DNS record is in place. Until then the link will not
        open. If you have lost the link, show it again on the server:
      </P>
      <Code label="On the server" copy="sudo rexo setup-link">
        {"sudo rexo setup-link"}
      </Code>
      <P>
        The link has the form <Mono>https://mail.example.org/admin/setup?token=…</Mono>. Keep it private until you
        have used it: whoever opens it first becomes the owner of the server. Once the owner account exists the link
        stops working, and <Mono>rexo setup-link</Mono> tells you to sign in at <Mono>/admin</Mono> instead.
      </P>

      <H2 id="steps">The wizard, step by step</H2>
      <P>
        The steps are Your account, Your domain, Prove ownership, DNS records, First mailbox and Ready. Progress is
        saved, so you can leave at any point with &quot;Leave setup and open the admin panel&quot; and finish the rest
        from the Domains and Mailboxes screens.
      </P>

      <H3 id="account">1. Your account</H3>
      <P>
        Enter your name, your email address, a password (twice) and the name of your organisation, usually your
        company. The setup token is filled in from the link. The password must be at least 12 characters. Select{" "}
        <strong>Create owner account</strong>: this makes you the <strong>server owner</strong>, the role that can do
        everything, and signs you in.
      </P>
      <P>
        Your sign-in email address does not have to be on this server. Use an address you can already receive mail at.
      </P>

      <H3 id="domain">2. Your domain</H3>
      <P>
        Enter the domain you want to receive mail for, such as <Mono>example.org</Mono>, and the space each new
        mailbox gets by default (1024 MB unless you change it; 0 means no limit). Rexo creates a DKIM signing key for
        the domain straight away.
      </P>

      <H3 id="ownership">3. Prove you own the domain</H3>
      <P>
        Before a domain can receive or send mail, Rexo needs proof that it is yours. The wizard shows a TXT record to
        add at your DNS provider, with a copy button for each part:
      </P>
      <Table
        head={["Type", "Name (host)", "Value"]}
        rows={[["TXT", <Mono key="n">_rexo-verify.example.org</Mono>, <Mono key="v">rexo-verify=&lt;your token&gt;</Mono>]]}
      />
      <P>
        Many DNS providers add the domain to the name for you. If yours does, enter only <Mono>_rexo-verify</Mono> as
        the name. Then select <strong>Check now</strong>. New records can take a few minutes to appear; if the check
        says the record was not found yet, wait and check again.
      </P>
      <Callout title="Until the domain is verified">
        A domain that is not verified yet does not receive mail, and its mailboxes cannot sign in or send. You can still
        create mailboxes for it in the meantime. A domain that is not verified within 7 days of being added is removed
        with its mailboxes, so publish the record soon.
      </Callout>

      <H3 id="dns">4. DNS records for mail</H3>
      <P>
        Next the wizard lists the records that make mail work, each with the expected value, what it found in DNS
        and a badge: Correct, Different value found, or Missing. Anything wrong comes with a note on how to fix it.
        The page checks again every 30 seconds for a while, and there is a <strong>Check again</strong> button.
      </P>
      <Table
        head={["Record", "Name", "Value Rexo expects"]}
        rows={[
          ["MX", <Mono key="1">example.org</Mono>, <Mono key="2">10 mail.example.org</Mono>],
          ["SPF (TXT)", <Mono key="3">example.org</Mono>, <Mono key="4">v=spf1 mx ~all</Mono>],
          ["DKIM (TXT)", <Mono key="5">rexo202612._domainkey.example.org</Mono>, "The long key shown in the panel, copied in full"],
          ["DMARC (TXT)", <Mono key="7">_dmarc.example.org</Mono>, <Mono key="8">v=DMARC1; p=none</Mono>],
          ["Reverse DNS (PTR)", "Your server's IP address", <Mono key="9">mail.example.org</Mono>],
        ]}
      />
      <P>
        The DKIM name starts with a selector made of <Mono>rexo</Mono> and the year and month the key was created;
        always copy the name the panel shows. If the domain already has an SPF record for another service, do not add
        a second one: add <Mono>mx</Mono> to the existing record. Reverse DNS is not set in your DNS zone but in your
        server provider&apos;s control panel. The <A href="/docs/dns">DNS records guide</A> explains each record.
      </P>
      <P>
        You can continue with records still outstanding (&quot;Continue and finish DNS later&quot;). Mail will not be
        trusted by other providers until they are all correct.
      </P>

      <H3 id="mailbox">5. Your first mailbox</H3>
      <P>
        Enter the part of the address before the @, the person&apos;s name, a password (at least 12 characters; the{" "}
        <strong>Suggest</strong> button makes a strong one) and the mailbox&apos;s space. The address and password are
        shown once after the mailbox is created, so note them down or hand them to the person. You can also skip this
        step and create mailboxes later.
      </P>

      <H3 id="ready">6. Ready</H3>
      <P>
        The last page sums up what is done: ownership proven, how many DNS records are still outstanding, and whether
        a mailbox exists. It links to the admin panel and back to the DNS records.
      </P>

      <H2 id="two-step">Protect the owner account with two-step sign-in</H2>
      <P>
        The wizard does not turn on two-step sign-in, but you should. In the admin panel open{" "}
        <strong>Account security</strong>, select <strong>Set up two-step sign-in</strong>, scan the QR code with an
        authenticator app (or type the key shown), and enter the 6-digit code it gives you. From then on, signing in
        asks for a code from the app after your password.
      </P>
      <Callout tone="warn" title="Add a second owner">
        If you lose the phone with your authenticator app, another server owner can remove two-step sign-in from your
        account (which also deletes your API tokens). With only one owner, getting back in needs work on the server. Create a second owner account for
        someone you trust, or for yourself on another device, under Administrators. See{" "}
        <A href="/docs/troubleshooting#locked-out">Troubleshooting</A>.
      </Callout>

      <H2 id="test">Test that mail flows</H2>
      <List
        ordered
        items={[
          <>Sign in to webmail at <Mono>https://mail.example.org/</Mono> with the new mailbox&apos;s full address and password.</>,
          "Send a message to an address you have at another provider, and check that it arrives and is not in spam.",
          "Reply to it from the other provider, and check that the reply arrives in webmail.",
          <>If either direction fails, run <Mono>sudo rexo doctor</Mono> on the server and see <A href="/docs/troubleshooting">Troubleshooting</A>.</>,
        ]}
      />
      <P>
        Next: <A href="/docs/admin-panel">Managing your server</A> and <A href="/docs/webmail">Webmail and mail apps</A>.
      </P>
    </DocPage>
  );
}
