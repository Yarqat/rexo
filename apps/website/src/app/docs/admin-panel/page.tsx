import { A, Callout, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Managing your server: the admin panel",
  description:
    "A tour of the Rexo.email admin panel: organisations, domains, DNS checks, mailboxes, aliases, shared mailboxes, groups, administrators and roles, API tokens, the mail queue, services and the audit log.",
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
          ["Mail", "Domains, Mailboxes, Aliases, Shared mailboxes, Groups, Message trace"],
          ["Server", "Organisations, Mail queue, Services (server owners only)"],
          ["Access", "Administrators, API tokens, Audit log"],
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
          <><strong>DNS records</strong>: a live check of MX, SPF, DKIM, DMARC and reverse DNS, each with the expected value, what was found, and how to fix it. See <A href="/docs/dns">DNS records</A>.</>,
          <><strong>Mailboxes</strong> and <strong>Aliases</strong>: the ones on this domain.</>,
          <><strong>Settings</strong> (owners and organisation administrators): the default space for new mailboxes, Replace DKIM key, Suspend or Resume domain, and Delete domain.</>,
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

      <H2 id="mailboxes">Mailboxes</H2>
      <P>
        The list shows each mailbox with the space it uses out of its limit and its status: Active, Sign-in blocked or
        Sending blocked. Filter by domain or search by address and name.
      </P>
      <List
        items={[
          <><strong>New mailbox</strong>: domain, the part of the address before the @, the person&apos;s name, a password of at least 12 characters (Suggest makes one), and its space in MB, which defaults to the domain&apos;s setting. The password is shown once.</>,
          <><strong>Manage</strong> opens the mailbox: storage used, name and space, two switches (Can sign in, Can send mail), Set new password, and Delete.</>,
          <><strong>Delegates</strong>, on the mailbox&apos;s page, lets another mailbox in the same organisation read this one or send on its behalf. See <A href="/docs/sharing#delegation">Delegation</A>.</>,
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
          "Delivering to addresses at other providers works, but such forwarded mail is more likely to be filtered as spam there. Proper forwarding with sender rewriting comes in a later release.",
        ]}
      />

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
          "Read receipts and the opened signal are not shown here: only the person who sent the message sees those, in webmail.",
          "Server owners set how long results are kept (30 days to start with) and whether webmail offers \u201cTell me when it is opened\u201d, at the bottom of the page.",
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
        storage, Spam filter and Virus scanner. Each shows Running, Down, or, for the virus scanner only, Off when
        virus scanning was not turned on for this server. Off is a choice, not a fault; Down means it should be
        running and is not. The page checks every 30 seconds. If something is down, run{" "}
        <Mono>sudo rexo status</Mono> and <Mono>sudo rexo logs &lt;service&gt;</Mono> on the server; see{" "}
        <A href="/docs/rexo-command">The rexo command</A>.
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

      <H2 id="not-yet">Not in this release</H2>
      <P>
        Scheduled and remote backups, address verification, campaigns and webhooks are planned for later releases. Backups are made from the terminal today: see{" "}
        <A href="/docs/backups">Backups and updates</A>.
      </P>
    </DocPage>
  );
}
