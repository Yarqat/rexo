import { A, Callout, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Moving to Rexo",
  description:
    "Copy mailboxes from Gmail, Microsoft 365, Outlook.com, Yahoo, iCloud, Zoho, cPanel or any IMAP server into Rexo.email, catch up before switching, and change the MX record without losing mail.",
  path: "/docs/moving-to-rexo",
});

export default function MovingToRexo() {
  return (
    <DocPage
      href="/docs/moving-to-rexo"
      title="Moving to Rexo"
      lede="Rexo copies mail from the provider you use now, folder by folder, while people keep working. You copy once, catch up as often as you like, and switch your domain over when you are ready."
    >
      <Callout title="Your old mailbox is only read">
        Copying never changes or deletes anything at the old provider. Mail already in the Rexo mailbox is kept too:
        copying again only adds what is new.
      </Callout>

      <H2 id="before">Before you start</H2>
      <List
        items={[
          <>Add your domain in the admin panel and create the mailboxes (<A href="/docs/setup">First-time setup</A>). The domain does not need to point to Rexo yet.</>,
          "For each mailbox, have the user name and the password at the old provider. Most large providers want an app password here rather than the normal one; the table below says where to make it.",
          "Make sure the mailboxes on Rexo are big enough: set the size limit in Mailboxes, or leave it unlimited while you move.",
        ]}
      />

      <H3 id="providers">Settings for common providers</H3>
      <P>Choose the provider in the form and Rexo fills in the server and folder rules. For reference:</P>
      <Table
        head={["Provider", "Server and port", "What to know"]}
        rows={[
          ["Gmail and Google Workspace", <Mono key="g">imap.gmail.com:993</Mono>, "Needs an app password, which needs 2-Step Verification. A Workspace administrator may have turned app passwords or IMAP off. Labels arrive as folders."],
          ["Microsoft 365 and Outlook.com", <Mono key="m">outlook.office365.com:993</Mono>, "Microsoft has switched off password sign-in for IMAP on most accounts and only allows its own sign-in screen, which Rexo cannot use. Try the connection test; if it fails, this provider cannot be copied this way."],
          ["Yahoo Mail", <Mono key="y">imap.mail.yahoo.com:993</Mono>, "Needs an app password (Account security, Generate app password)."],
          ["iCloud Mail", <Mono key="i">imap.mail.me.com:993</Mono>, "Needs an app-specific password from account.apple.com."],
          ["Zoho Mail", <Mono key="z">imap.zoho.com:993</Mono>, "Turn IMAP on in Zoho Mail settings. Accounts in Europe use imap.zoho.eu, in India imap.zoho.in."],
          ["cPanel, Plesk or another server", "Your host's IMAP server, usually port 993", "Usually the full address and normal password. If folders show as INBOX.Sent, enter INBOX as the folder prefix."],
        ]}
      />
      <P>Only encrypted connections are offered: SSL/TLS (usually port 993) or STARTTLS (usually port 143).</P>

      <H2 id="one">Moving one mailbox</H2>
      <List
        ordered
        items={[
          <>In the admin panel, open <strong>Move mail in</strong> and choose <strong>Move a mailbox</strong>.</>,
          "Pick the Rexo mailbox, the provider, and enter the user name and password at the old provider.",
          <>Press <strong>Test the connection</strong>. Rexo signs in and lists the old folders with their message counts, without copying anything. A failure says why, for example a wrong password or an app password that is needed.</>,
          <>Press <strong>Start copying</strong>. The list shows progress. A large mailbox can take hours the first time; people can keep using their old mail meanwhile.</>,
        ]}
      />
      <P>
        The old provider&apos;s password is stored encrypted, never shown again, and deleted when the move is finished
        (or after 30 days without a copy).
      </P>

      <H3 id="folders">Folders</H3>
      <P>
        Folders keep their names, with a few rules filled in for each provider so mail lands in Rexo&apos;s own Sent,
        Drafts, Trash and Junk folders: for example Gmail&apos;s <Mono>[Gmail]/Sent Mail</Mono> goes into{" "}
        <Mono>Sent</Mono>, and Microsoft&apos;s <Mono>Sent Items</Mono> too. Folders that only repeat mail from other
        folders are skipped, such as Gmail&apos;s All Mail, Important and Starred. Mail you only archived in Gmail lives
        in All Mail; to bring it too, add the line <Mono>[Gmail]/All Mail -&gt; Archive</Mono> under Folders (messages
        that are also in another folder then appear twice).
      </P>
      <P>
        Under <strong>Folders</strong> in the form you can change both lists: folders to skip (one per line,{" "}
        <Mono>*</Mono> matches anything) and folders whose mail goes into a Rexo folder (<Mono>old folder -&gt; Rexo
        folder</Mono>). The old folder of a moved pair stays in the mailbox, empty and hidden from mail apps.
      </P>

      <H2 id="many">Moving many mailboxes</H2>
      <P>
        <strong>From a file</strong> takes a CSV with one line per mailbox: the Rexo mailbox, the user name at the old
        provider and the password, optionally followed by a server, port and encryption for that line. Press{" "}
        <strong>Check the file</strong>: every line is checked and problems are listed. Nothing starts until every line
        is good. Delete the file afterwards, as it holds passwords.
      </P>
      <P>
        Rexo copies two mailboxes at a time and queues the rest, so a large batch finishes over a few hours without
        overloading the server.
      </P>

      <H2 id="switch">Switching over without losing mail</H2>
      <List
        ordered
        items={[
          <><strong>A day before:</strong> lower the TTL of your domain&apos;s MX record to 300 seconds where your DNS is managed, so the switch takes effect within minutes.</>,
          <><strong>Copy everything once</strong>, for every mailbox.</>,
          <><strong>Just before the switch</strong>, press <strong>Copy again</strong> for each mailbox. Only new mail is fetched, so it is quick.</>,
          <><strong>Switch:</strong> set the MX record to this server, as shown on the domain&apos;s DNS page (<A href="/docs/dns">DNS records</A>). New mail now arrives at Rexo.</>,
          <><strong>Final copy:</strong> after the switch, run <strong>Final copy</strong> for each mailbox. It fetches what still reached the old provider during the switch, then deletes the stored password.</>,
          <><strong>Afterwards:</strong> set the TTL back, move people&apos;s phones and computers to the new settings (<A href="/docs/webmail">Webmail and mail apps</A>), and keep the old account for a few weeks before closing it.</>,
        ]}
      />

      <H2 id="webmail">Letting people move their own mail</H2>
      <P>
        In <strong>Move mail in</strong>, the <strong>Webmail</strong> button lets an owner or organisation
        administrator allow it per organisation. People then find <strong>Move my mail here</strong> in webmail
        Settings: they choose their old provider, test the connection, start the copy, copy again later, and finish
        when they are done. They can only copy into their own mailbox, and administrators see these moves in the same
        list.
      </P>

      <H2 id="problems">When something goes wrong</H2>
      <List
        items={[
          <><strong>The old server refused the user name or password:</strong> most providers need an app password, and some need IMAP turned on first. Give the new password with the key button; it replaces the stored one.</>,
          <><strong>The old server could not be reached:</strong> check the server name, port and encryption. The server must be on the internet; private addresses are refused.</>,
          <><strong>Some changes could not be applied yet:</strong> press Copy again; it finishes what is left.</>,
          <><strong>Moving mail in is not available right now:</strong> the Dovecot service is not answering. Run <Mono>sudo rexo status</Mono>, then <Mono>sudo rexo restart dovecot</Mono>. A copy that was running continues where it stopped.</>,
        ]}
      />
    </DocPage>
  );
}
