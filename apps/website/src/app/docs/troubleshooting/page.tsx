import { A, Callout, Code, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";
import { site } from "@/lib/site";

export const metadata = pageMeta({
  title: "Troubleshooting",
  description:
    "Fixes for common Rexo.email problems: port 25 blocked, relay tests, missing reverse DNS, certificate not issued, mail in spam, blocklist checks, MTA-STS, reports, held mail, unhealthy services, sign-in problems, refused sending, full mailboxes, lost admin access, app passwords, passkeys, single sign-on, webhooks and a full disk.",
  path: "/docs/troubleshooting",
});

const resetMfa = `sudo docker exec -it rexo-postgres-1 psql -U postgres -d rexo -c \\
  "UPDATE admins SET totp_secret_enc = NULL, totp_pending_secret_enc = NULL, totp_enabled_at = NULL, recovery_code_hashes = '{}' WHERE email = 'you@example.org';"`;

const resetPassword = `sudo docker exec rexo-api-1 node -e 'const {PrismaClient}=require("@prisma/client");const argon2=require("@node-rs/argon2");const [email,pw]=process.argv.slice(1);(async()=>{const db=new PrismaClient();const r=await db.admin.updateMany({where:{email},data:{passwordHash:await argon2.hash(pw)}});console.log(r.count+" account(s) updated");await db.$disconnect();})()' you@example.org 'a-temporary-password-123'`;

const apiResetMfa = `curl -X PATCH https://mail.example.org/api/v1/admins/<their id> \\
  -H "Authorization: Bearer $REXO_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"resetMfa": true}'`;

export default function Troubleshooting() {
  return (
    <DocPage
      href="/docs/troubleshooting"
      title="Troubleshooting"
      lede="Start with sudo rexo doctor on the server: it checks the things that most often go wrong and says how to fix each one. The sections below cover the rest."
    >
      <Code label="First, on the server" copy={"sudo rexo doctor\nsudo rexo status"}>{`sudo rexo doctor
sudo rexo status`}</Code>

      <H2 id="port-25">Port 25 is blocked by the provider</H2>
      <P>
        Symptoms: <Mono>rexo doctor</Mono> says outbound port 25 looks blocked; mail you send sits in the Mail queue
        with reasons such as &quot;connection timed out&quot;; receiving works.
      </P>
      <P>
        Many hosting providers block outgoing connections on port 25 to stop spam from new accounts. Rexo does not work
        around the block. Ask your provider&apos;s support to open outbound TCP port 25 for your server&apos;s IP address;
        many do for a genuine mail server. Some providers only open it after the account has been active for a while, and
        some never do, in which case you need another provider. Once it is open, retry the waiting messages from Mail
        queue (Retry all now). If the provider will not open it, set up a relay you are authorised to use under
        Server, Outbound relay (see <A href="/docs/deliverability#relay">Sending through a relay</A>). A relay only
        fixes sending: receiving still needs port 25 open inward.
      </P>

      <H2 id="relay">The relay test fails</H2>
      <P>
        Send a test message on the relay settings says which step failed. What to check for each:
      </P>
      <List
        items={[
          <><strong>Finding or connecting</strong>: the host name is wrong, or this server may not connect out on that port. Try the relay&apos;s other port (587 or 465), and check your provider&apos;s firewall. Relays on private addresses are refused.</>,
          <><strong>Encryption</strong>: the TLS mode does not match the port (STARTTLS for 587, TLS from the first byte for 465), or the relay&apos;s certificate is not valid for the host name you typed. Use the exact host name the relay documents.</>,
          <><strong>Signing in</strong>: the user name or password is wrong, or the relay wants an API key or app password in place of your account password.</>,
          <><strong>Sending</strong>: the relay does not accept the sender address. Confirm your domain with the relay first, or give a sender address it allows.</>,
        ]}
      />
      <P>
        Messages that waited while the relay was wrong stay in the Mail queue; Retry all now sends them through the
        corrected relay.
      </P>

      <H2 id="ptr">Reverse DNS (PTR) is missing or wrong</H2>
      <P>
        Symptoms: <Mono>rexo doctor</Mono> or the domain&apos;s DNS records screen shows reverse DNS missing or
        different; large providers refuse your mail or put it in spam.
      </P>
      <P>
        Reverse DNS is not set in your domain&apos;s DNS zone. It belongs to whoever owns the IP address: your server
        provider. In their control panel, find reverse DNS or PTR for the server&apos;s IP address and set it to the
        hostname, for example <Mono>mail.example.org</Mono>. The hostname&apos;s A record must point back to the same
        address. Changes can take a few hours to show.
      </P>

      <H2 id="certificate">The certificate is not issued</H2>
      <P>
        Symptoms: the browser warns that the connection is not private, the setup link does not open, mail apps
        complain about the certificate, and <Mono>rexo status</Mono> says a temporary self-signed certificate is in use.
      </P>
      <List
        ordered
        items={[
          <>Check that the hostname points to the server: its A record must be the server&apos;s public IPv4 address. If there is an AAAA record, it must also be this server&apos;s address, or be removed. <Mono>rexo doctor</Mono> compares them for you.</>,
          "Check that ports 80 and 443 are open: in the server's own firewall (rexo doctor prints the commands) and in your provider's firewall or security group.",
          <>Look at the certificate log: <Mono>sudo rexo logs caddy</Mono>.</>,
        ]}
      />
      <P>
        Once both are right, the certificate is issued automatically, usually within minutes and at most within the
        hour, and the mail services switch to it by themselves. Avoid repeatedly restarting while DNS is wrong: Let&apos;s
        Encrypt limits how many failed attempts it accepts.
      </P>

      <H2 id="spam">Mail goes to spam</H2>
      <P>Nobody can guarantee the inbox, but these are the usual causes, in the order to check them:</P>
      <List
        ordered
        items={[
          "In the admin panel, open the domain's DNS records tab. Every record, including reverse DNS, should say Correct.",
          "The domain must be verified, otherwise its mail is not signed with DKIM.",
          "Check your server's IP address on the public blocklists. If it is listed, ask your provider for a different address or follow the list's removal steps.",
          "A new domain or IP address has no reputation yet. Start with mail to people who expect it and grow slowly; see Domain warm-up.",
          "Look at the full headers of a message that landed in spam at the receiving end: they usually say whether SPF, DKIM and DMARC passed.",
        ]}
      />
      <P>
        More in <A href="/docs/deliverability">Deliverability basics</A> and <A href="/docs/dns">DNS records</A>.
      </P>

      <H2 id="blocklists">Blocklist checks do not work</H2>
      <P>
        Symptoms: <Mono>rexo doctor</Mono> says the resolver does not answer, or that a blocklist refused its test
        query; obvious spam gets through.
      </P>
      <P>
        Rexo runs its own DNS resolver (the <Mono>unbound</Mono> service) so the spam filter can ask blocklists
        directly. Check it with <Mono>sudo rexo status</Mono> and <Mono>sudo rexo logs unbound</Mono>.
      </P>
      <List
        items={[
          "If it does not answer, the server may not be allowed to send DNS questions out (UDP and TCP port 53). Allow outgoing port 53 in your provider's firewall.",
          "If the blocklist refuses the query, the list does not accept questions from this server's address. This happens on some shared and cloud address ranges, and when a server asks very many questions. The other checks keep working; the list's website explains its access rules.",
          <>If <Mono>rexo doctor</Mono> says DNSSEC checking is not working, look at <Mono>sudo rexo logs unbound</Mono> for errors about the root key or the clock: a wrong system time breaks DNSSEC.</>,
        ]}
      />
      <H3 id="resolver-network">The resolver&apos;s network clashes with another network</H3>
      <P>
        The resolver lives on a private network, <Mono>10.201.53.0/24</Mono>. If your server already uses that range
        (the installer and <Mono>rexo doctor</Mono> warn about it, and Docker may refuse to start the services), choose
        another range by setting its first three numbers in <Mono>/opt/rexo/.env</Mono>, then restart:
      </P>
      <Code label="Move the resolver's network" copy={"REXO_RESOLVER_NET=10.123.45"}>{`# in /opt/rexo/.env
REXO_RESOLVER_NET=10.123.45

sudo rexo restart`}</Code>

      <H2 id="mta-sts">The MTA-STS policy does not load</H2>
      <P>
        Symptoms: the domain&apos;s DNS records tab shows the MTA-STS host as missing, or{" "}
        <Mono>https://mta-sts.&lt;domain&gt;/.well-known/mta-sts.txt</Mono> gives a certificate error.
      </P>
      <List
        items={[
          <>The name <Mono>mta-sts.&lt;domain&gt;</Mono> must point at this server: a CNAME to the server&apos;s hostname, or an A record with its address. The certificate for it is only requested once it does.</>,
          "MTA-STS must be turned on for the domain (Testing, Enforce or Withdrawing), and the domain must be verified and not suspended.",
          "Ports 80 and 443 must be open, as for the main certificate.",
          <>The first visit after the DNS change takes a few seconds while the certificate is fetched. <Mono>sudo rexo logs caddy</Mono> shows any error.</>,
          "If other servers keep an old policy, the _mta-sts TXT record still has the old id. Copy the current value from the DNS records tab.",
        ]}
      />

      <H2 id="reports">DMARC or TLS reports do not arrive</H2>
      <List
        items={[
          <>Reports are only sent if your DNS asks for them: the DMARC record needs <Mono>rua=mailto:dmarc-reports@&lt;domain&gt;</Mono> and the TLS record <Mono>rua=mailto:tls-reports@&lt;domain&gt;</Mono>. The DNS records tab shows both.</>,
          "Providers send reports once a day, for the day before, and only after they have received mail from your domain. Allow two days.",
          "If the API is stopped, reports wait in the mail server and are collected when it is back. A report that cannot be read (damaged, or larger than 10 MB) is dropped and noted in the API log.",
        ]}
      />

      <H2 id="held-mail">A message was held for review</H2>
      <P>
        If a domain is set to hold spam for review, mail the spam filter would have refused is kept on the server
        instead. Administrators find it under Held mail, where they can deliver it or delete it. If the domain allows
        it, recipients get a daily summary with a link to deliver their own held mail. Held mail is deleted after the
        number of days set for the domain (14 unless changed). Viruses and mail that fails the sender&apos;s strict
        DMARC policy are always refused, never held.
      </P>

      <H2 id="unhealthy">A service is unhealthy</H2>
      <P>
        Symptoms: the admin panel&apos;s Services screen shows something not running, or <Mono>rexo status</Mono>{" "}
        lists a service as still starting or stopped with an error.
      </P>
      <Code label="Find out why" copy={"sudo rexo status\nsudo rexo logs postfix\nsudo rexo restart postfix\nsudo rexo doctor"}>{`sudo rexo status              # which one
sudo rexo logs postfix        # its recent log, using the name of the service
sudo rexo restart postfix     # restart it
sudo rexo doctor              # check the whole server`}</Code>
      <List
        items={[
          "Right after installing, updating or restarting, services take a minute or two to become healthy. The mail services can stay unhealthy until the API has prepared the database; give them a few minutes.",
          <>If a service keeps failing, the last lines of <Mono>rexo logs &lt;service&gt;</Mono> almost always name the cause: a full disk, a port taken by another program, or not enough memory.</>,
          "If the installation itself is damaged, run the install command again. It repairs what is missing and keeps settings and mail.",
        ]}
      />

      <H2 id="mail-sign-in">Cannot sign in to webmail or a mail app</H2>
      <List
        items={[
          <>Use the <strong>full email address</strong> as the username, in webmail and in mail apps, for both incoming and outgoing mail.</>,
          "Use the server's hostname as the server name, with port 993 (SSL/TLS) for IMAP and 465 (SSL/TLS) or 587 (STARTTLS) for SMTP. Unencrypted connections are refused.",
          "Check that the mailbox's Can sign in switch is on, and that its domain and organisation are not suspended. A blocked mailbox gets the same message as a wrong password.",
          "The domain must be verified for the mailbox to sign in, receive and send. Mailboxes on a domain that is not verified yet cannot sign in.",
          "After many wrong passwords sign-in is paused for a few minutes. Wait, then try once with the right password.",
          "If the password is forgotten, an administrator sets a new one: Mailboxes, Manage, Set new password.",
          <>If the app complains about the certificate, see <A href="#certificate">The certificate is not issued</A>.</>,
        ]}
      />

      <H3 id="app-password-asked">A mail app keeps asking for the password</H3>
      <P>
        If this started when an administrator turned on <strong>Require app passwords for mail apps</strong>, it is
        expected: the mailbox password now works only in webmail. Sign in to webmail, make an{" "}
        <A href="/docs/webmail#app-passwords">app password</A> under Settings, App passwords, and enter it in the mail
        app as the password for both incoming and outgoing mail. Programs that send mail through the server need one
        too.
      </P>
      <H3 id="app-password-stopped">An app password stopped working</H3>
      <List
        items={[
          "Changing the mailbox password stops all of that mailbox's app passwords. The list in webmail marks them as stopped. Make a new one for each app.",
          "It may have been revoked, in webmail or by an administrator. Make a new one.",
          <>Type it exactly as it was shown, in the form <Mono>abcd-efgh-ijkl-mnop</Mono>, dashes included, with the full email address as the user name.</>,
          "Mailbox sign-in must still be allowed: an app password does not work for a mailbox whose sign-in is switched off or whose domain or organisation is suspended.",
        ]}
      />
      <H3 id="passkey-missing">A passkey is not offered, or adding one fails</H3>
      <List
        items={[
          <>Open webmail and the admin panel through the server&apos;s name over https, such as <Mono>https://mail.example.org/</Mono>. Passkeys do not work on an IP address, on another name pointing at the server, or while the browser warns about the certificate.</>,
          "Use an up-to-date browser and operating system. Some older browsers and some private-browsing windows do not offer passkeys.",
          "A passkey belongs to the server name it was made on. If the server's name changes, add your passkeys again.",
          "Webmail asks for the passkey only after the right password, and only once you have added one in Settings.",
        ]}
      />

      <H2 id="sending-refused">Sending is refused</H2>
      <List
        items={[
          <><strong>&quot;Sender address rejected: not owned by user&quot;</strong>: the From address is not the signed-in mailbox, or an alias that delivers straight to it. Send from the mailbox&apos;s own address, or create an alias for it in the same organisation.</>,
          <><strong>&quot;Sending is suspended for this account&quot;</strong>: the mailbox&apos;s Can send mail switch is off. An administrator can turn it back on under Mailboxes, Manage.</>,
          "The domain is not verified, or the domain or organisation is suspended. Verify or resume it in the admin panel.",
          "A temporary error after many messages in a short time is the sending limit: about 200 messages an hour per mailbox after an initial burst of 100. The mail app retries by itself.",
          "Messages over 25 MB are refused. In webmail, attachments are limited to 17 MB in total.",
        ]}
      />

      <H2 id="delivery-reasons">Reading delivery reasons</H2>
      <P>
        When a sent message shows Delayed or Bounced, in webmail&apos;s Sent folder or in the admin panel&apos;s Message
        trace, Rexo gives a plain reason and, under Details, the receiving server&apos;s own words. The words usually
        include a three-part code: a first digit of 4 means &quot;try again later&quot; (Rexo keeps trying for up to
        five days), 5 means &quot;refused for good&quot;. The common ones:
      </P>
      <List
        items={[
          <><strong>5.1.1, &quot;User unknown&quot;, &quot;Recipient address rejected&quot;</strong>: the address does not exist. Check it for a typo and send again.</>,
          <><strong>&quot;Host or domain name not found&quot;</strong>: the part after the @ has no mail server. Usually a typo in the domain.</>,
          <><strong>4.4.1, &quot;Connection timed out&quot;</strong>: their server did not answer. If it happens for every outside address, your provider may block port 25 (see <A href="#port-25">above</A>); otherwise it is their side and Rexo keeps trying.</>,
          <><strong>4.7.1 with &quot;try again later&quot; or &quot;greylisted&quot;</strong>: their server holds back mail from senders it has not seen before. It clears by itself within minutes to an hour.</>,
          <><strong>5.2.2, &quot;Mailbox full&quot;, &quot;over quota&quot;</strong>: the recipient has to make room. Nothing to fix on your side.</>,
          <><strong>5.7.1 with &quot;blocked&quot;, &quot;listed&quot; or a blocklist name such as Spamhaus</strong>: your server&apos;s address is on a blocklist. Check it on the blocklist&apos;s website, follow its removal steps, and see <A href="#spam">Mail goes to spam</A>.</>,
          <><strong>5.7.x mentioning SPF, DKIM or DMARC</strong>: their server could not confirm the message came from your domain. Open the domain&apos;s DNS records tab in the admin panel; every record should say Correct.</>,
          <><strong>5.3.4 or 5.2.3, &quot;message too large&quot;</strong>: their server takes smaller messages. Send fewer or smaller attachments, or a link.</>,
          <><strong>&quot;Gave up&quot; (expired)</strong>: Rexo tried for five days without success. The sender also gets a notice by email with the last reason.</>,
        ]}
      />
      <P>
        &quot;Delivered to their server&quot; means the recipient&apos;s server accepted the message. If the person
        still cannot find it, it is usually in their spam folder. If no result shows at all after a minute, check that
        the Postfix service is healthy (<Mono>sudo rexo status</Mono>) and look for lines starting{" "}
        <Mono>delivery-agent:</Mono> in <Mono>sudo rexo logs postfix</Mono>; the mail itself still goes out while results
        cannot be recorded, and they are filled in once the problem is fixed.
      </P>

      <H2 id="forwarding">Forwarding, automatic replies or filters do not work</H2>
      <List
        items={[
          <><strong>An alias cannot be saved with an outside address</strong> (&quot;forwarding to other servers is turned off&quot;): turn on Allow forwarding to other servers for the organisation. See <A href="/docs/admin-panel#forwarding">Forwarding to other servers</A>.</>,
          <><strong>Forwarded mail is rejected or lands in spam at the other end</strong>: publish an SPF record for the server&apos;s own name, such as <Mono>mail.example.org TXT &quot;v=spf1 a -all&quot;</Mono>. Forwarded mail is sent from an address on that name. Mail marked as spam here is never forwarded.</>,
          "Forwarding stopped after it worked: someone turned the organisation's forwarding switch off. The aliases are still there and work again when it is turned back on.",
          "An automatic reply was not sent: each person gets at most one reply in the period you chose (7 days unless changed), and lists, newsletters, other automatic messages, no-reply addresses and mail filed into Junk never get one. Check the first and last days too.",
          "Filters and the automatic reply stopped together: another mail app may have switched on its own filters. Open Filters in webmail; it says so, and saving there switches webmail's filters back on while keeping the other app's running.",
          <>Look at what the mail services did with <Mono>sudo rexo logs postfix</Mono> (forwarding and replies) and <Mono>sudo rexo logs dovecot</Mono> (filters). If forwarding fails with &quot;temporary lookup failure&quot;, check <Mono>sudo rexo logs postsrsd</Mono>; Postfix keeps the mail and retries.</>,
        ]}
      />

      <H2 id="mailbox-full">A mailbox is full</H2>
      <P>
        When a mailbox reaches its space limit, new mail for it is refused with &quot;Mailbox is full&quot;, and the
        sender&apos;s server tells the sender. Either give the mailbox more space (Mailboxes, Manage, Space; 0 means no
        limit) or delete mail. Deleted messages still count until Trash is emptied, so empty Trash too. The panel&apos;s
        storage figures refresh every few minutes.
      </P>

      <H2 id="locked-out">Forgotten admin password or lost two-step device</H2>
      <P>
        There is no &quot;forgot password&quot; link for administrators. If sign-in says there were too many failed
        attempts, wait the minutes it names and try again from the same place; someone else guessing at your account from
        other addresses does not stop you signing in with the right password and code. What works when the password or
        the authenticator is lost:
      </P>
      <H3 id="another-admin">If another server owner (or your organisation&apos;s administrator) can sign in</H3>
      <P>
        They can open your account under Administrators and use <strong>Reset two-step sign-in</strong> or{" "}
        <strong>Set new password</strong>, or do the same through the API with their own API token (Access, API tokens).
        Your account id is in the Administrators list in the API (<Mono>GET /api/v1/admins</Mono>). Either change signs
        you out everywhere and deletes all of your API tokens, so create new ones for your scripts afterwards.
      </P>
      <Code label="Remove someone's two-step sign-in" copy={apiResetMfa}>
        {apiResetMfa}
      </Code>
      <P>
        To set a new password instead, send <Mono>{`{"password": "a new password"}`}</Mono> in the same request. See{" "}
        <A href="/docs/api#admins">Administrators in the API reference</A>.
      </P>

      <H3 id="only-owner">If you are the only owner</H3>
      <P>
        Then the fix is made directly in the database on the server. These commands need root on the server, change
        exactly one account, and are recorded nowhere in the audit log, so use them only for your own account. Replace{" "}
        <Mono>you@example.org</Mono> with your sign-in address.
      </P>
      <P>To turn off two-step sign-in for your account:</P>
      <Code label="Turn off two-step sign-in" copy={resetMfa}>
        {resetMfa}
      </Code>
      <P>
        To set a temporary password (at least 10 characters), then sign in and change it. The temporary password
        appears in your shell history, so choose one you will replace straight away:
      </P>
      <Code label="Set a temporary password" copy={resetPassword}>
        {resetPassword}
      </Code>
      <P>
        Both should report that one row or account was updated. If it says 0, the email address does not match an
        administrator. Afterwards, add a second owner so this is not needed again.
      </P>
      <Callout tone="warn" title="Recovery codes">
        The panel shows ten one-time recovery codes when you turn on two-step sign-in or add your first passkey, and
        you can make a new set under Account security. At sign-in, type one in place of the code or passkey. Each
        code works once.
      </Callout>

      <H3 id="lost-passkey">Lost passkey</H3>
      <P>
        If your account uses a passkey as its second step and you have lost the device, sign in with your password and
        one of your recovery codes in place of the passkey, then remove the lost passkey under Account security and
        add a new one. Without a recovery code, another owner or your organisation&apos;s administrator can use{" "}
        <strong>Reset two-step sign-in</strong> on your account, as described above.
      </P>

      <H2 id="sso">Single sign-on problems</H2>
      <P>
        When sign-in through your identity provider fails, the panel&apos;s sign-in page shows a message and its
        address ends in <Mono>?sso_error=</Mono> followed by one of these codes:
      </P>
      <List
        items={[
          <><Mono>sso_no_account</Mono>: the provider signed the person in, but no administrator in Rexo has that email address. Add them under Administrators with exactly the address the provider reports, or turn on creating accounts automatically.</>,
          <><Mono>sso_disabled_account</Mono>: the matching administrator account is turned off. Turn it back on under Administrators.</>,
          <><Mono>sso_email_unverified</Mono>: the provider did not say the email address is verified. Verify the address at the provider, or, if your provider never reports it, turn off &quot;email must be verified&quot; for this provider.</>,
          <><Mono>sso_expired</Mono>: the sign-in took longer than 10 minutes, or was finished in a different browser from the one it started in. Start again from the sign-in page.</>,
          <><Mono>sso_failed</Mono>: anything else, most often a wrong client secret, a redirect URI at the provider that does not match <Mono>https://&lt;your server name&gt;/api/v1/auth/sso/oidc/callback</Mono> exactly, or a provider that cannot be reached. Use <strong>Test</strong> on the provider under Access, Single sign-on, and check <Mono>sudo rexo logs api</Mono>.</>,
        ]}
      />
      <P>
        For LDAP, &quot;The email address or password is not correct&quot; also appears when the directory cannot be
        reached over an encrypted connection, the service account cannot search, or the person is not in a mapped
        group. <strong>Test</strong> checks the connection and the service account.
      </P>
      <H3 id="sso-locked-out">Locked out after requiring single sign-on</H3>
      <P>
        While single sign-on is required, only the break-glass accounts chosen when it was turned on can sign in with
        a password. Sign in with one of them, then fix the provider or turn the requirement off under Access, Single
        sign-on. If no break-glass account can sign in either, follow{" "}
        <A href="#only-owner">If you are the only owner</A> for that account.
      </P>

      <H2 id="webhooks">Webhook problems</H2>
      <List
        items={[
          <><strong>The endpoint was turned off.</strong> Rexo turns an endpoint off after 3 days of failed deliveries; the Webhooks screen shows the reason and the last answer. Fix the receiving side, check it with Send test, turn the endpoint back on, and resend any deliveries you still need.</>,
          <><strong>The address is refused.</strong> Endpoints must use https and be reachable on the public internet. Addresses on your own network, on the server itself, or that redirect elsewhere are not accepted, for safety.</>,
          <><strong>The signature does not match.</strong> Compute it over the raw request body exactly as it arrived, not over JSON you parsed and wrote out again; use the whole secret, including <Mono>whsec_</Mono>; and use the secret shown for this endpoint most recently (making a new secret stops the old one). See <A href="/docs/api#webhook-signature">Checking the signature</A>.</>,
          <><strong>Every request is refused as too old.</strong> The receiver&apos;s clock is probably wrong. Turn on automatic time setting (NTP) on the receiving machine; a 5-minute allowance is normal.</>,
          <><strong>The same event arrived twice.</strong> Deliveries are at least once. Ignore an <Mono>X-Rexo-Event-Id</Mono> you have already handled.</>,
        ]}
      />

      <H2 id="disk-full">The disk is full</H2>
      <P>
        When the disk fills, the database and mail services stop working and mail is refused. Find out what is using
        the space:
      </P>
      <Code label="See where the space went" copy={"sudo rexo status\nsudo du -sh /opt/rexo/backups\nsudo docker system df"}>{`sudo rexo status                 # free space for mail, database and backups
sudo du -sh /opt/rexo/backups    # size of local backups
sudo docker system df            # images, build cache and volumes`}</Code>
      <List
        items={[
          <>Old backups are the most common cause. Copy the ones you want to keep off the server, then delete them from <Mono>/opt/rexo/backups</Mono>.</>,
          <>Each update builds new images and leaves the old ones behind. <Mono>sudo docker image prune</Mono> and <Mono>sudo docker builder prune</Mono> remove unused images and build cache; mail and the database are in volumes and are not touched.</>,
          "If mail itself has outgrown the disk, give mailboxes smaller limits, ask people to empty Trash, or move to a larger disk.",
          <>Then run <Mono>sudo rexo restart</Mono> and <Mono>sudo rexo doctor</Mono>.</>,
        ]}
      />
      <P>Container logs are capped in size, so logs alone do not fill the disk.</P>

      <H2 id="update-refused">An update or install refuses the release</H2>
      <P>
        <strong>The release signature does not match</strong> or <strong>does not match its signed checksum</strong>{" "}
        means the download was not the file Rexo published: a broken mirror, a proxy that changes files, or
        tampering. Nothing was installed or changed. Try again later; if it keeps happening, report it on GitHub.
      </P>
      <P>
        <strong>The latest release is older than the version installed here</strong>: you installed a newer tag or a
        development version on purpose. To go back to the release anyway, use the command the message prints.
      </P>
      <P>
        <strong>Could not ask GitHub for the release</strong>: the server cannot reach github.com. Fix the network
        and run the command again; Rexo does not fall back to an unsigned version when it cannot check.
      </P>

      <H2 id="remote-backup">Remote backups fail</H2>
      <P>The history under Remote backups says what went wrong. The usual causes:</P>
      <Table
        head={["Message", "What to do"]}
        rows={[
          ["The storage refused the access keys", "Check the key ID and secret, and that the key may read, write, list and delete in that bucket. Save the settings again with the right secret."],
          ["The bucket does not exist", "Create it at the storage provider, then press Try again."],
          ["The backup server refused the SSH key", "Add the public key shown in the panel to authorized_keys for that user on the backup server."],
          ["The backup server's fingerprint has changed", "If you replaced the server on purpose, save the settings again with the option to trust the new one. Otherwise find out why before going on."],
          ["The repository password does not open this repository", "The folder already holds backups made with another password. Use a new folder, or set up again with the right password."],
          ["The backup service is not answering", <>Run <Mono key="b">sudo rexo status</Mono> and look for the backup service; <Mono key="c">sudo rexo logs backup</Mono> shows its log.</>],
        ]}
      />

      <H2 id="migration">Moving mail in does not work</H2>
      <P>
        Most problems are the sign-in at the old provider: use the connection test in the form, and an app password
        where the provider needs one. Microsoft 365 and Outlook.com accounts often allow only Microsoft&apos;s own
        sign-in screen, which Rexo cannot use. More in <A href="/docs/moving-to-rexo#problems">Moving to Rexo</A>.
      </P>

      <H2 id="help">Getting help</H2>
      <P>
        Write to <A href={`mailto:${site.supportEmail}`}>{site.supportEmail}</A>, or open an issue on{" "}
        <A href={`${site.github}/issues`}>GitHub</A>. It helps to include:
      </P>
      <List
        items={[
          <>the output of <Mono>sudo rexo doctor</Mono> and <Mono>sudo rexo status</Mono>;</>,
          <>the last lines of <Mono>sudo rexo logs &lt;service&gt;</Mono> for the service involved;</>,
          <>for an install problem, the end of <Mono>/var/log/rexo-install.log</Mono> (passwords and keys are already removed from it);</>,
          <>for an API or admin panel error, the <Mono>requestId</Mono> shown with the error.</>,
        ]}
      />
      <P>Read anything you send first and remove names and addresses you would rather not share.</P>
    </DocPage>
  );
}
