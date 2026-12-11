import { A, Callout, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Managing your server: the admin panel",
  description:
    "A tour of the Rexo.email admin panel: organisations, domains, DNS checks, DMARC and TLS reports, MTA-STS, held mail, mailboxes, aliases, shared mailboxes, groups, administrators and roles, API tokens, the mail queue, the outbound relay, services, the audit log, passkeys, app passwords, webhooks and single sign-on.",
  path: "/docs/admin-panel",
});

export default function AdminPanel() {
  return (
    <DocPage
      href="/docs/admin-panel"
      title="Managing your server"
      lede="Day-to-day administration happens in the admin panel at https://<your hostname>/admin. This page walks through every screen."
    >
      <H2 id="layout">Finding your way around</H2>
      <P>The menu on the left is grouped like this. Which items you see depends on your role.</P>
      <Table
        head={["Group", "Screens"]}
        rows={[
          ["Home", "Overview"],
          ["Mail", "Domains, Mailboxes, Aliases, Shared mailboxes, Groups, Message trace, AI drafting, Held mail"],
          ["Server", "Organisations, Mail queue, Services, Outbound relay (server owners only)"],
          ["Access", "Administrators, API tokens, Audit log, Webhooks, Single sign-on (server owners only)"],
          ["You", "Account security"],
        ]}
      />
      <P>
        The bar at the top has an organisation switcher (&quot;All organisations&quot;, or one organisation) that
        narrows the lists to one company, a light and dark theme toggle, your name and role, and Sign out. Signing in
        lasts until you have been inactive for 8 hours, and at most 7 days. Five wrong passwords for one account
        within 15 minutes lock sign-in for that account for 15 minutes.
      </P>

      <H2 id="roles">Roles</H2>
      <Table
        head={["Role", "Can do", "Sees"]}
        rows={[
          ["Server owner", "Everything, including organisations, the mail queue and services", "The whole server"],
          ["Organisation administrator", "Add and manage domains, mailboxes, aliases and administrators in their organisation; read its audit log", "One organisation"],
          ["Domain administrator", "Manage mailboxes and aliases on the domains they are given; see those domains' DNS checks", "Chosen domains"],
        ]}
      />
      <P>
        Only server owners and organisation administrators can add, suspend or delete domains and replace DKIM keys.
        Only a server owner can make someone else an owner. Administrators cannot read anyone&apos;s mail from the
        panel: no role includes opening messages.
      </P>

      <H2 id="overview">Overview</H2>
      <P>
        Totals for what you administer: domains, mailboxes, storage used across those mailboxes, and, for server
        owners, the number of organisations and of messages in the mail queue. Choose an organisation in the top bar
        and the domains, mailboxes and storage figures cover only that organisation. The mail queue is shared by the
        whole server, so it always shows every organisation&apos;s waiting mail, is labelled &ldquo;whole server&rdquo;,
        and only server owners see it. Cards point you to domains that still need their ownership check, and server
        owners see the state of each service with a red banner when one that should be running is down.
      </P>

      <H2 id="organisations">Organisations</H2>
      <P>
        An organisation is one company or client on the server. Each has its own domains, mailboxes and
        administrators, and its administrators see nothing outside it. Server owners manage them here:
      </P>
      <List
        items={[
          <><strong>New organisation</strong> asks for a name. A short name (used in links) is made from it.</>,
          "The detail page shows its domains and mailbox count, lets you rename it, and suspend or resume it. Suspending an organisation stops sign-in, sending and delivery for every domain in it. Nothing is deleted.",
          <><strong>Delete organisation</strong> asks you to type its name. An organisation can only be deleted once it has no domains left; delete those first.</>,
          <><strong>Require app passwords for mail apps</strong> (server owners and the organisation&apos;s administrators): while it is on, mailbox passwords work only for webmail, and phone and desktop mail apps must use <A href="/docs/webmail#app-passwords">app passwords</A>. Tell people before you turn it on: their mail apps will ask for a password until they enter an app password.</>,
        ]}
      />

      <H2 id="domains">Domains</H2>
      <P>
        The list shows each domain with its mailbox and alias counts and its status: Verified, Not verified yet, or
        Suspended. <strong>Add domain</strong> walks through the same steps as the setup wizard: the domain&apos;s name
        and default mailbox space, the ownership record, then the DNS records.
      </P>
      <P>
        Mailboxes on a domain that is not verified yet can be created but cannot sign in until the domain is verified.
        A domain that is still not verified 7 days after it was added is removed automatically, together with any
        mailboxes and aliases made for it, and the removal is recorded in the audit log. Add it again when you are ready
        to publish the ownership record. A domain another organisation on the server has verified cannot be added; one
        that another organisation only added, without verifying it, is moved to yours when you add it.
      </P>
      <H3 id="domain-detail">A domain&apos;s page</H3>
      <List
        items={[
          <><strong>Overview</strong>: until the domain is verified, the ownership TXT record (<Mono>_rexo-verify.&lt;domain&gt;</Mono>) with copy buttons and a Check now button. Afterwards, a summary of its DNS state and its details.</>,
          <><strong>DNS records</strong>: a live check of MX, SPF, DKIM, DMARC and reverse DNS, plus the TLS reporting record and, when MTA-STS is on, its two records, each with the expected value, what was found, and how to fix it. See <A href="/docs/dns">DNS records</A>.</>,
          <><strong>Reports</strong>: the DMARC and TLS reports other providers sent about the domain. See <A href="#reports">Reports</A>.</>,
          <><strong>Mailboxes</strong> and <strong>Aliases</strong>: the ones on this domain.</>,
          <><strong>Settings</strong> (owners and organisation administrators): the default space for new mailboxes, Replace DKIM key, Suspend or Resume domain, and Delete domain.</>,
          <><strong>MTA-STS</strong>, <strong>Held mail policy</strong> and <strong>Relay</strong>: the domain&apos;s mail security settings, described below. Domain administrators can see them; owners and organisation administrators change them.</>,
        ]}
      />
      <P>
        <strong>Replace DKIM key</strong> creates a new signing key with a new selector. Publish the new TXT record it
        shows. Mail keeps being signed with the old key until the new record is seen in DNS, and the old key is
        deleted after 7 days, so leave its record in place until then.
      </P>
      <P>
        <strong>Suspend domain</strong> stops sign-in, sending and delivery for the domain and keeps all its data.{" "}
        <strong>Delete domain</strong> asks you to type the domain name; delete its mailboxes and aliases first.
      </P>

      <H3 id="reports">Reports</H3>
      <P>
        Choose the last 7, 30 or 90 days. The DMARC part shows how many messages were sent as the domain, how many
        passed DKIM and SPF in a way that matches the From address, a day-by-day count, and every sending address
        with its results. Addresses that are not this server and fail both checks are listed as unknown senders:
        either a service you use that still needs SPF or DKIM, or someone pretending to be you. The TLS part shows
        how many connections to your server were encrypted successfully, and the reasons for any that failed. The
        reports arrive at <Mono>dmarc-reports@</Mono> and <Mono>tls-reports@</Mono> the domain once the DNS records
        ask for them, and are kept for 180 days.
      </P>

      <H3 id="mta-sts">MTA-STS</H3>
      <Table
        head={["Mode", "What it does"]}
        rows={[
          ["Off", "No policy is published. The default."],
          ["Testing", "Other servers check encryption and report problems, but still deliver if it fails. Policy kept by them for a day."],
          ["Enforce", "Other servers only deliver over a verified encrypted connection to the listed mail servers. Policy kept for a week."],
          ["Withdrawing", "Tells other servers to forget the policy. Use it for a week before switching off."],
        ]}
      />
      <P>
        The policy always lists this server&apos;s hostname; add any other servers that receive mail for the domain.
        The page shows the policy file exactly as it is served and the DNS records to publish.
      </P>

      <H3 id="held-policy">Held mail policy</H3>
      <List
        items={[
          <><strong>Refuse spam</strong> (the default): mail the spam filter scores very high is refused while the sender is connected, so the sending server tells its user.</>,
          <><strong>Hold spam for review</strong>: that mail is kept on the server instead and listed under Held mail. Viruses, mail that fails the sender&apos;s strict DMARC policy, and messages that also go to other organisations are still refused.</>,
          <><strong>Let recipients release their own mail</strong>: the daily summary includes a link each recipient can use to deliver or delete a held message.</>,
          <><strong>Daily summary</strong>: each recipient with newly held mail gets one email a day, in the morning (UTC), listing it.</>,
          <><strong>Keep held mail for</strong> 1 to 30 days (14 unless changed); after that it is deleted without telling the sender.</>,
        ]}
      />

      <H3 id="domain-relay">Relay for this domain</H3>
      <P>
        Mail sent from this domain&apos;s addresses can go through a relay of its own instead of the server-wide one.
        See <A href="#relay">Outbound relay</A> for the settings.
      </P>

      <H2 id="held-mail">Held mail</H2>
      <P>
        Messages held for review on the domains you administer: sender, recipients, subject, spam score, when it
        arrived and when it will be deleted. Open one to see its main headers and the start of its text (links and
        pictures are never loaded). <strong>Deliver</strong> sends it on to every recipient as it is;{" "}
        <strong>Delete</strong> removes it for good. Both are recorded in the audit log. Filter by domain or status
        (held, delivered, deleted, expired).
      </P>

      <H2 id="mailboxes">Mailboxes</H2>
      <P>
        The list shows each mailbox with the space it uses out of its limit and its status: Active, Sign-in blocked or
        Sending blocked. Filter by domain or search by address and name.
      </P>
      <List
        items={[
          <><strong>New mailbox</strong>: domain, the part of the address before the @, the person&apos;s name, a password of at least 12 characters (Suggest makes one), and its space in MB, which defaults to the domain&apos;s setting. The password is shown once.</>,
          <><strong>Manage</strong> opens the mailbox: storage used, name and space, two switches (Can sign in, Can send mail), Set new password, app passwords, and Delete.</>,
          <><strong>Delegates</strong>, on the mailbox&apos;s page, lets another mailbox in the same organisation read this one or send on its behalf. See <A href="/docs/sharing#delegation">Delegation</A>.</>,
          <><strong>App passwords</strong>: the names of the mailbox&apos;s app passwords and when each was made, with Revoke to stop one at once (for example when a phone is lost). The passwords themselves are never shown. While the organisation requires app passwords, webmail sign-ins also appear here, and revoking one signs that browser out. Setting a new mailbox password stops all of its app passwords.</>,
        ]}
      />
      <Table
        head={["Switch off", "What happens"]}
        rows={[
          ["Can sign in", "The person cannot use webmail, mail apps or send. Mail sent to the address is still delivered."],
          ["Can send mail", "The person can read mail but every message they try to send is refused."],
        ]}
      />
      <P>
        Storage figures are refreshed every few minutes, so they lag slightly behind reality. When a mailbox is full,
        new mail for it is refused while the sending server is still connected, so the sender is told; nothing is
        accepted and lost.
      </P>
      <Callout tone="warn" title="Deleting a mailbox">
        Delete asks you to type the address. It removes the mailbox from Rexo so it can no longer sign in or receive
        mail. In this release the stored messages are not wiped from the server&apos;s disk by this step.
      </Callout>

      <H2 id="aliases">Aliases</H2>
      <P>
        An alias is an extra address that delivers to one or more other addresses, such as{" "}
        <Mono>sales@example.org</Mono> delivering to two colleagues. <strong>New alias</strong> asks for the part
        before the @ and the addresses to deliver to, separated by commas or new lines (up to 50).
      </P>
      <List
        items={[
          "An alias cannot have the same address as a mailbox, and Rexo refuses aliases that would send mail round in a circle.",
          "A mailbox can send as an alias that delivers straight to it, as long as both are in the same organisation.",
          "Addresses on this organisation's own domains must exist first. A catch-all can only deliver to mailboxes of the organisation.",
          "Delivering to addresses on other servers (another provider, or another organisation on this server) needs the organisation's forwarding switch, below.",
        ]}
      />

      <H3 id="forwarding">Forwarding to other servers</H3>
      <P>
        Each organisation has a switch, <strong>Allow forwarding to other servers</strong>, on the organisation&apos;s
        page and under the alias list. It is off for new organisations. While it is on:
      </P>
      <List
        items={[
          "aliases may deliver to any address, and people may forward mail with filters in webmail;",
          "forwarded mail leaves with a rewritten sender address on the server's own name, so the receiving server's SPF check passes and returned mail finds its way back to the original sender;",
          "mail the spam filter marked as spam is not forwarded, and a catch-all never forwards.",
        ]}
      />
      <P>
        Turning it off stops aliases from delivering outside the organisation straight away. The aliases stay saved and
        work again when it is turned back on. Filters in webmail that forward stop forwarding too; those messages stay
        in the person&apos;s inbox. Server owners and the organisation&apos;s administrators can change the switch;
        domain administrators can see it. Every change is recorded in the Activity log.
      </P>
      <Callout tone="info" title="One DNS record for forwarding">
        Forwarded mail is sent from an address on the server&apos;s own name (such as <Mono>mail.example.org</Mono>).
        Publish an SPF record for that name, for example <Mono>mail.example.org TXT &quot;v=spf1 a -all&quot;</Mono>, so
        receiving servers accept it.
      </Callout>

      {/* sharing */}
      <H2 id="shared-mailboxes">Shared mailboxes</H2>
      <P>
        A shared mailbox, such as <Mono>support@example.org</Mono>, is one nobody signs in to directly. The list shows
        each one with its members and storage. Create one with the domain and the part before the @, then open it and
        add members: each member is a mailbox in the same organisation with any of the rights Read, Write, Send as and
        Send on behalf. Changes reach the mail server within about a minute. See{" "}
        <A href="/docs/sharing#shared-mailboxes">Shared mailboxes</A> for what each right allows.
      </P>

      <H2 id="groups">Groups</H2>
      <P>
        A group, such as <Mono>team@example.org</Mono>, delivers to every member: mailboxes and other groups in the
        same organisation. On a group&apos;s page you choose its members, who may send to it (anyone, members only,
        anyone in your organisation, or only listed senders), and whether messages wait for a moderator. Messages
        waiting for a moderator are listed there too, with Release and Decline. See{" "}
        <A href="/docs/sharing#groups">Groups</A>.
      </P>
      <H2 id="message-trace">Message trace</H2>
      <P>
        Follow a message after it left a mailbox, or check whether mail from outside arrived. Search by sender,
        recipient, Message-ID or queue id (the id the mail server gives each message, also shown in the Mail queue),
        and narrow by date. Each row shows the worst result among the recipients first: bounced, then delayed, then
        delivered.
      </P>
      <P>
        Open a message for its full timeline: for every recipient, each delivery attempt with its time, what the
        receiving server said word for word, its delivery code (such as 5.1.1) and a sentence explaining what that
        means. Results appear a few seconds after the mail server acts, for mail sent from webmail and from mail apps
        alike. See <A href="/docs/troubleshooting#delivery-reasons">Reading delivery reasons</A> for the common ones.
      </P>
      <List
        items={[
          "Server owners see every message. Organisation administrators see messages sent from their organisation's domains, and mail from outside to them. Domain administrators see the same for their domains.",
          "Read receipts are not shown here: only the person who sent the message sees those, in webmail.",
          "When the sender chose to track a message, its row and its page show the totals: how often it was opened, from how many different places, and how many link clicks. The timeline of opens and clicks is only shown to the sender, in webmail.",
          "Server owners set how long results are kept (30 days to start with), at the bottom of the page. Tracking is deleted at the same time.",
          "Server owners also choose whether webmail offers tracking, with two switches: one for opens and one for link clicks. With a switch off, new messages are sent without it, and opens or clicks of earlier messages are no longer counted; links in earlier messages keep working.",
        ]}
      />

      <H2 id="administrators">Administrators</H2>
      <P>
        Server owners and organisation administrators add other administrators here. Each one has a name, an email
        address, a password (at least 12 characters), a role, and for organisation and domain administrators the
        organisation or domains they look after. The list shows whether each person has two-step sign-in on. You
        cannot delete or demote yourself, and the last active server owner cannot be removed.
      </P>
      <P>
        Open an administrator to see their API tokens (name, first characters, when each was created and last used,
        and when it expires) and revoke any of them. Server owners can also change the email address someone signs in
        with, for example when a colleague&apos;s address changes. Setting a new password for someone, changing their
        email address or role, turning their account off or resetting their two-step sign-in signs them out
        everywhere and deletes all of their API tokens.
      </P>

      <H2 id="tokens">API tokens</H2>
      <P>
        Tokens let your own scripts use the <A href="/docs/api">API</A>. <strong>New token</strong> asks for a name, an
        optional date after which it stops working, and your current password. The token is shown once; copy it then. A token acts with your
        roles, so it can do what you can do. Delete a token to stop it working at once. Each administrator can hold up
        to 50 tokens.
      </P>

      <H2 id="queue">Mail queue</H2>
      <P>
        Server owners see messages that are waiting to be delivered: sender, recipients, why each one is waiting (for
        example the other server refusing or not answering), when it arrived and its size. You can retry one message,
        Retry all now, or delete a message. Deleting means it will not be delivered, and the sender is not told.
        Waiting messages are retried automatically, and the sender is told if one has waited four hours.
      </P>

      <H2 id="services">Services</H2>
      <P>
        Server owners see whether each part of the server answers: Database, Short-term memory, Mail delivery, Mail
        storage, Spam filter, Virus scanner and the DNS resolver the spam filter uses for blocklist checks. Each shows Running, Down, or, for the virus scanner only, Off when
        virus scanning was not turned on for this server. Off is a choice, not a fault; Down means it should be
        running and is not. The page checks every 30 seconds. If something is down, run{" "}
        <Mono>sudo rexo status</Mono> and <Mono>sudo rexo logs &lt;service&gt;</Mono> on the server; see{" "}
        <A href="/docs/rexo-command">The rexo command</A>.
      </P>

      <H2 id="relay">Outbound relay</H2>
      <P>
        Server owners can send all outgoing mail through a relay, for example when the provider blocks port 25.
        Organisation administrators can set a relay for one domain on the domain&apos;s page, which wins over the
        server-wide one for mail from that domain.
      </P>
      <Table
        head={["Setting", "Meaning"]}
        rows={[
          ["Host and port", "The relay's server name and port, usually 587 or 465"],
          ["TLS mode", "STARTTLS (for 587) or TLS from the first byte (for 465). Encryption is always required and the relay's certificate must be valid"],
          ["User name and password", "If the relay asks for them. The password is stored encrypted and only its last four characters are shown"],
          ["On", "Switch the relay off without losing its settings"],
        ]}
      />
      <P>
        <strong>Send a test message</strong> connects to the relay now, signs in and sends a short message to the
        address you give, then says which step failed if any. The page also says whether the mail server has picked
        up the latest settings. A relay does not help receiving: other servers still deliver to this server on port
        25. See <A href="/docs/deliverability#relay">Sending through a relay</A>.
      </P>

      <H2 id="audit">Audit log</H2>
      <P>
        Every sign-in, failed sign-in, and change made in the panel or through the API is recorded with who did it,
        what they did, what it was done to, and the address it came from. Filter by action (for example{" "}
        <Mono>mailbox.create</Mono>, or <Mono>mailbox.*</Mono> for all mailbox actions) and by date, or search. Server
        owners see everything; organisation administrators see their organisation&apos;s events.
      </P>

      <H2 id="account">Account security</H2>
      <P>
        Your name, email address and role. You can change your name, your password and the email address you sign in
        with; changing the password or the address asks for your current password. Changing your password signs out
        your other browsers; changing your address keeps you signed in.
      </P>
      <P>
        Two-step sign-in: set it up with an authenticator app, or turn it off, which asks for your password or a
        current code from the app. While it is on, <strong>New recovery codes</strong> replaces your recovery codes
        with a fresh set, for when you have used some or lost the list. It asks for your password or a current code
        from the app (not a recovery code). The new codes are shown once and the old ones stop working straight away.
        Sign out ends your session in this browser.
      </P>
      <H3 id="passkeys">Passkeys</H3>
      <P>
        A passkey is a sign-in key kept by your phone, computer or a security key, unlocked with your fingerprint, face
        or device PIN. Add one under Account security: give it a name, such as &quot;Work laptop&quot;, and follow what
        your browser asks. Adding a passkey signs out your other browsers. If it is your first second step (no
        authenticator app yet), you are shown a set of recovery codes once; keep them somewhere safe.
      </P>
      <List
        items={[
          <><strong>As a second step</strong>: sign in with your email address and password as usual, then confirm with your passkey instead of typing a code. If you also use an authenticator app, you can choose either.</>,
          <><strong>On its own</strong>: on the sign-in page, choose <strong>Sign in with a passkey</strong> and confirm on your device. No password is needed, because the passkey already proves both that you have the device and that you unlocked it.</>,
          "Add a passkey on each device you use, or a security key you keep safe. If every passkey and the authenticator app are lost, a recovery code still works in place of the second step.",
          "Removing a passkey asks for your password or a current code from your authenticator app.",
          "Passkeys work only when the panel is opened through the server's name over https, as in https://mail.example.org/admin.",
        ]}
      />

      <H2 id="webhooks">Webhooks</H2>
      <P>
        Webhooks tell your own systems when something happens on the server, such as a domain being verified or a
        mailbox being created, by sending a signed message to a web address you choose. Server owners can add
        endpoints for the whole server or for one organisation; organisation administrators add them for their own
        organisation, and those only receive that organisation&apos;s events.
      </P>
      <List
        items={[
          <><strong>New webhook</strong> asks for the address (it must start with https:// and be reachable on the public internet), an optional description, and which events to send: single events, every event of one kind (such as all mailbox events), or everything.</>,
          "The signing secret is shown once, when the endpoint is made. Give it to whoever builds the receiving side; New secret makes a fresh one and the old one stops at once.",
          <><strong>Send test</strong> sends a test event straight away and shows what the endpoint answered.</>,
          <>Each endpoint shows its recent deliveries: the event, whether it was delivered, is waiting to be tried again or failed, the answer it got and how many attempts were made. <strong>Resend</strong> sends one again.</>,
          "Failed deliveries are tried again for up to 3 days, in order. If an endpoint keeps failing for that long, Rexo turns it off and the Webhooks screen says why. Fix the receiver, then turn the endpoint back on.",
        ]}
      />
      <P>
        For the format of each message and how to check its signature, see{" "}
        <A href="/docs/api#receiving-webhooks">Receiving webhooks</A> in the API reference.
      </P>

      <H2 id="sso">Single sign-on</H2>
      <P>
        Server owners can let administrators sign in with the accounts they already have at work, through an identity
        provider that speaks OpenID Connect, or through a company directory (LDAP). Rexo matches people to existing
        administrators by email address. Single sign-on is for administrators of the panel; mailboxes still sign in
        with their own password.
      </P>
      <H3 id="sso-oidc">OpenID Connect</H3>
      <P>At your identity provider, create an application (often called a web application or client) with:</P>
      <Table
        head={["Setting at the provider", "Value"]}
        rows={[
          ["Sign-in redirect URI (callback)", <Mono key="r">https://&lt;your server name&gt;/api/v1/auth/sso/oidc/callback</Mono>],
          ["Grant type", "Authorization code (Rexo also uses PKCE)"],
          ["Scopes", <><Mono key="s">openid email profile</Mono></>],
        ]}
      />
      <P>
        Then, in Rexo, under Access, Single sign-on, add an OpenID Connect provider with a name for the sign-in button,
        the provider&apos;s issuer address (Rexo reads the rest of its settings from there), the client ID and the
        client secret the provider gave you. You can choose which claim holds the email address (normally{" "}
        <Mono>email</Mono>) and whether the provider must say the address is verified (on by default; leave it on
        unless your provider does not report it). <strong>Test</strong> checks that Rexo can reach the provider.
      </P>
      <H3 id="sso-ldap">LDAP directory</H3>
      <List
        items={[
          <>The connection must be encrypted: an address starting with <Mono>ldaps://</Mono>, or <Mono>ldap://</Mono> with STARTTLS turned on. Unencrypted directory connections are refused.</>,
          "A service account (bind DN and password) that may search the directory, and the base DN to search under.",
          <>A user filter that finds a person from what they type, with <Mono>{"{username}"}</Mono> where their entry goes, for example <Mono>{"(uid={username})"}</Mono>. The default is <Mono>{"(|(uid={username})(mail={username}))"}</Mono>, which accepts a user name or an email address.</>,
          <>The attribute that holds the email address (normally <Mono>mail</Mono>) and the one that lists a person&apos;s groups (normally <Mono>memberOf</Mono>).</>,
          "Group mappings: a directory group and the organisation it stands for. When any mappings exist, only people in a mapped group can sign in.",
        ]}
      />
      <P>
        People then sign in on the panel&apos;s sign-in page with their directory user name and password. The bind
        password, like the OpenID Connect client secret, is stored encrypted and never shown again; the panel only
        shows that one is set and its last 4 characters.
      </P>
      <H3 id="sso-provisioning">New administrators from single sign-on</H3>
      <P>
        Normally a person must already be an administrator in Rexo, with the same email address, to sign in this way.
        Turn on <strong>Create accounts automatically</strong> and choose an organisation, and someone who signs in
        without an account gets one as that organisation&apos;s administrator. With LDAP group mappings, they become
        administrator of each organisation mapped to a group they are in. Existing administrators keep the roles they
        have; change them under Administrators.
      </P>
      <H3 id="sso-require">Requiring single sign-on</H3>
      <P>
        <strong>Require single sign-on</strong> stops password and passkey sign-in for administrators, so leaving the
        company&apos;s directory also ends access to Rexo. Before it can be turned on you must pick at least one
        break-glass account: an active server owner who can still sign in with a password (and two-step sign-in) if
        the identity provider is down or misconfigured. Keep that account&apos;s details somewhere safe, give it
        two-step sign-in, and use it only in an emergency. API tokens keep working.
      </P>

      <H2 id="ai-drafting">AI drafting</H2>
      <P>
        Add AI providers and their keys, test them, switch AI drafting on for a domain with a provider and model, teach
        it the domain&apos;s tone, sign-off, saved answers and example replies, and see each organisation&apos;s use
        against its monthly limits. It is off for every domain until you switch it on. The full guide is{" "}
        <A href="/docs/ai-drafting">AI drafting</A>.
      </P>

      <H2 id="not-yet">Not in this release</H2>
      <P>
        Campaigns have their own section in the menu; see <A href="/docs/campaigns">Campaigns</A>. Moving mail in from
        another provider has its own guide, <A href="/docs/moving-to-rexo">Moving to Rexo</A>, and remote backups are
        explained in <A href="/docs/backups#remote">Backups and updates</A>.
      </P>
    </DocPage>
  );
}
