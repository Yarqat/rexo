import { A, Callout, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Shared mailboxes, delegation and groups",
  description:
    "Set up a shared mailbox such as support@ that several people work from, let a colleague read or send on behalf of your mailbox, and create group addresses such as team@ with a choice of who may send and optional moderation.",
  path: "/docs/sharing",
});

export default function Sharing() {
  return (
    <DocPage
      href="/docs/sharing"
      title="Shared mailboxes and groups"
      lede="Three ways for people to work on mail together: a shared mailbox that a team reads and answers from, a personal mailbox lent to a colleague, and a group address that delivers to everyone in a team."
    >
      <Table
        head={["You want", "Use", "Example"]}
        rows={[
          ["Several people read and answer the same inbox", "A shared mailbox", <Mono key="s">support@example.org</Mono>],
          ["An assistant reads or sends for one person", "Delegation", <>Hana lets Tomas read her mailbox</>],
          ["One address delivers a copy to each person in a team", "A group", <Mono key="g">team@example.org</Mono>],
        ]}
      />

      <H2 id="shared-mailboxes">Shared mailboxes</H2>
      <P>
        A shared mailbox is a mailbox nobody signs in to directly. It has no password of its own. Instead, an
        administrator chooses which people may use it and what each of them may do. Each person works from it while
        signed in as themselves, in webmail or in their usual mail app, so nobody has to share a password and you can
        take someone&apos;s access away without changing anything for the others.
      </P>

      <H3 id="create">Creating one</H3>
      <List
        ordered
        items={[
          <>In the admin panel, open <strong>Shared mailboxes</strong> and choose <strong>New shared mailbox</strong>.</>,
          "Pick the domain, type the part of the address before the @ (for example support), a name people will see, and its storage space.",
          <>Open the new mailbox and choose <strong>Add member</strong>. Type the address of a mailbox in the same organisation and tick the rights that person should have.</>,
        ]}
      />
      <P>
        The address must not already be a mailbox, an alias or a group. Mail for a shared mailbox is stored once, and
        its size limit counts against the shared mailbox, not against the members.
      </P>

      <H3 id="rights">What each right allows</H3>
      <Table
        head={["Right", "The person can"]}
        rows={[
          ["Read", "See the mailbox and its folders, open messages, mark them read or unread, and flag them."],
          ["Write", "Also move and delete messages, and create, rename and delete folders. Needs Read."],
          ["Send as", <>Send with the shared address in From, for example <Mono>From: support@example.org</Mono>. Recipients see only the shared address.</>],
          ["Send on behalf", <>Send with the shared address in From and their own address in Sender. Many mail apps show this as &quot;Hana Novak on behalf of support@example.org&quot;.</>],
        ]}
      />
      <List
        items={[
          "Read, flagged and other marks are shared: when one member opens a message, it is read for everyone.",
          "Someone with Send as or Send on behalf but not Read can send from the address without seeing its mail.",
          "Replies and bounces to messages sent from the shared address go back to the shared mailbox.",
          "A person whose own mailbox is suspended, or cannot sign in, loses access to every shared mailbox too.",
          <>The shared mailbox&apos;s <strong>Can send mail</strong> switch stops everyone from sending from it at once. Mail still arrives.</>,
        ]}
      />

      <H3 id="where">Where members find it</H3>
      <List
        items={[
          "In webmail, shared mailboxes appear in the folder list under their own name, below your own folders.",
          <>In any mail app that uses IMAP, they appear under a folder called <Mono>Shared</Mono>, for example{" "}<Mono>Shared/support@example.org/INBOX</Mono>. Some apps only show new folders after you choose to refresh or manage the folder list, or ask you to subscribe to them first.</>,
          <>To send from the shared address in a mail app, add it as an extra identity or From address in that app&apos;s account settings, keeping your own address and password for signing in. The server only lets it through for people with Send as or Send on behalf; everyone else gets an error when they try to send.</>,
        ]}
      />
      <Callout title="Changes take effect within about a minute">
        Adding a member, changing rights or removing someone needs no restart. Webmail picks the change up straight
        away; a mail app that is already open may need its folder list reopened before a new shared mailbox shows up.
      </Callout>
      <P>
        Deleting a shared mailbox stops it receiving mail and removes everyone&apos;s access. As with an ordinary
        mailbox, its stored messages are left on the server&apos;s disk.
      </P>

      <H2 id="delegation">Delegation</H2>
      <P>
        Delegation lends a personal mailbox to a colleague in the same organisation, for example to an assistant or a
        stand-in during a holiday. The owner keeps signing in as usual; the colleague uses their own sign-in.
      </P>
      <Table
        head={["Right", "The colleague can"]}
        rows={[
          ["Read", "Open the mailbox, read messages, mark them read or unread, and flag them. They appear in the colleague's webmail folder list and in their mail app under Shared."],
          ["Send on behalf", "Send with the owner's address in From and their own address in Sender, so recipients can see who actually wrote."],
        ]}
      />
      <List
        items={[
          <>The owner sets it up in webmail under <strong>Settings</strong>, <strong>Delegation</strong>: type the colleague&apos;s address and tick Read, Send on behalf or both.</>,
          <>An administrator can do the same in the admin panel: open the mailbox and use <strong>Delegates</strong>.</>,
          "Only mailboxes in the same organisation can be chosen. Removing a delegate takes effect within about a minute.",
          "Every change is recorded in the audit log, whether the owner or an administrator made it.",
        ]}
      />

      <H2 id="groups">Groups</H2>
      <P>
        A group is an address, such as <Mono>team@example.org</Mono>, that delivers a copy of each message to every
        member. Members are mailboxes in the same organisation, shared mailboxes included, or other groups: a group
        can contain a smaller group, and each person still gets one copy. A setup where a group would end up
        containing itself is refused.
      </P>
      <P>
        Create groups in the admin panel under <strong>Groups</strong>. A group has an address, a name, its members,
        who may send to it, and whether messages need a moderator. A group with no members cannot receive mail;
        messages to it are refused.
      </P>

      <H3 id="who-may-send">Who may send to a group</H3>
      <Table
        head={["Choice", "Accepted from"]}
        rows={[
          ["Anyone", "Every sender, including people on the internet."],
          ["Members only", "The addresses the group's members send from, including members of groups inside it."],
          ["Anyone in your organisation", "Any mailbox in the same organisation, from any of its domains."],
          ["Only listed senders", <>The addresses you list. Write a full address, or <Mono>@example.com</Mono> to allow a whole domain.</>],
        ]}
      />
      <List
        items={[
          "Moderators may always send, whatever the choice.",
          "The mail server checks this while the message is being received. A sender who is not allowed gets an error message back from their own mail server straight away, so nothing disappears silently.",
          "People inside your organisation have to be signed in to send from their address, so nobody outside can pretend to be a member to get past this check.",
        ]}
      />

      <H3 id="moderation">Moderation</H3>
      <P>
        Turn on moderation for the group and choose one or more moderators from the organisation&apos;s mailboxes.
        Messages from anyone but
        a moderator then wait until a moderator releases or declines them:
      </P>
      <List
        items={[
          <>Moderators see waiting messages in webmail under <strong>Moderation</strong>, with sender, subject and when each arrived. Administrators see them on the group&apos;s page in the admin panel.</>,
          "Release delivers the message to every member. Decline deletes it; the sender is not told.",
          "A message sent to a moderated group and to other people at the same time waits as a whole, so the other people receive it only once it is released.",
          "Messages from a moderator are delivered straight away.",
        ]}
      />
      <Callout tone="warn" title="Do not leave messages waiting for long">
        Release or decline held messages within a few days. Very old held messages may be returned to the sender
        instead of delivered.
      </Callout>

      <H2 id="api">Through the API</H2>
      <P>
        Everything on this page can also be done with the <A href="/docs/api#shared-mailboxes">API</A>: shared
        mailboxes and their members, delegates of a mailbox, groups and held messages. Each change is recorded in the
        audit log.
      </P>
    </DocPage>
  );
}
