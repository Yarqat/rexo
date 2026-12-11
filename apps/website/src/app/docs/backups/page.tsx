import { A, Callout, Code, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Backups and updates",
  description:
    "Back up a Rexo.email server, copy the backup somewhere safe, restore it onto a new server, update to a newer version and go back if an update goes wrong.",
  path: "/docs/backups",
});

const copyOff = `# Run this on your own computer, not on the server
scp 'root@mail.example.org:/opt/rexo/backups/rexo-backup-20261211-020000.tar*' .`;

const cron = `# /etc/cron.d/rexo-backup
# A full backup every night at 03:00, and backups older than 14 days removed.
0 3 * * * root /usr/local/bin/rexo backup >/dev/null
30 4 * * * root find /opt/rexo/backups -name 'rexo-*.tar*' -mtime +14 -delete`;

export default function Backups() {
  return (
    <DocPage
      href="/docs/backups"
      title="Backups and updates"
      lede="A backup is one file you can carry to another machine. Updates back up the database first and tell you how to go back."
    >
      <H2 id="make">Making a backup</H2>
      <Code label="On the server" copy="sudo rexo backup">
        {"sudo rexo backup"}
      </Code>
      <P>
        This writes an archive such as <Mono>/opt/rexo/backups/rexo-backup-20261211-020000.tar</Mono> (the date and
        time are in UTC) and a checksum file with the same name plus <Mono>.sha256</Mono>. Keep the two together: a
        restore checks one against the other.
      </P>
      <P>
        Mail keeps flowing while the backup runs, so a message that arrives during the copy may be left out. For an
        exact copy, for example right before moving to a new server, use <Mono>sudo rexo backup --offline</Mono>,
        which pauses the mail services for the minutes the copy takes. Other servers hold mail for you during that time
        and deliver it afterwards.
      </P>

      <H3 id="contents">What a backup contains</H3>
      <Table
        head={["In the archive", "What it is"]}
        rows={[
          [<Mono key="1">db.dump</Mono>, "The database: organisations, domains, mailboxes and their passwords, aliases, administrators, API tokens and the audit log"],
          [<Mono key="2">maildata.tar.gz</Mono>, "Every message in every mailbox, with folders and people's filter rules"],
          [<Mono key="3">dkim.tar.gz</Mono>, "The DKIM signing keys, so restored domains keep signing with keys that match their DNS"],
          [<Mono key="6">dav.tar.gz</Mono>, "Everyone's calendars and address books"],
          [<Mono key="4">env</Mono>, <>A copy of <Mono>/opt/rexo/.env</Mono>, the server&apos;s passwords and keys</>],
          [<Mono key="5">manifest.txt</Mono>, "When the backup was made, on which server, and what it contains"],
        ]}
      />
      <P>
        <Mono>sudo rexo backup --db-only</Mono> makes a smaller <Mono>rexo-db-….tar</Mono> with the database alone.
        Updates make one of these automatically.
      </P>
      <P>Not included, because they rebuild themselves or are short-lived:</P>
      <List
        items={[
          "certificates, which are issued again automatically;",
          "sign-in sessions, so everyone signs in again after a restore;",
          "what the spam filter has learned;",
          "messages still waiting in the outgoing queue at the moment of the backup.",
        ]}
      />
      <Callout tone="warn" title="Treat a backup as secret">
        A full backup holds all mail and the server&apos;s passwords and keys. Anyone with the file can read the mail.
        Store it somewhere only you can reach, and encrypt it if it leaves your control.
      </Callout>

      <H3 id="copy-off">Copy it off the server</H3>
      <P>
        A backup that stays on the same server does not help if you lose the server. Copy both files somewhere else,
        for example to your own computer:
      </P>
      <Code label="Copy a backup to your computer" copy={copyOff}>
        {copyOff}
      </Code>
      <P>
        <Mono>rsync</Mono> or any other tool that copies files over SSH works just as well. Backups straight to remote
        storage are planned for a later release.
      </P>

      <H3 id="schedule">Backing up on a schedule</H3>
      <P>
        This release does not schedule backups for you, and it does not delete old ones. A cron entry like this one
        does both. Backups accumulate in <Mono>/opt/rexo/backups</Mono> otherwise, and each full backup is about the
        size of all your mail, so keep an eye on disk space.
      </P>
      <Code label="A nightly backup with cron" copy={cron}>
        {cron}
      </Code>
      <P>Copying the nightly backup off the server is still up to you.</P>

      <H2 id="restore">Restoring</H2>
      <Code label="On the server" copy="sudo rexo restore /opt/rexo/backups/rexo-backup-20261211-020000.tar">
        {"sudo rexo restore /opt/rexo/backups/rexo-backup-20261211-020000.tar"}
      </Code>
      <P>
        Restore checks the archive, shows where and when it was made, and asks you to type <Mono>restore</Mono>. It
        offers to back up the current data first; say yes. It then pauses mail, replaces the database, all mail, the DKIM
        keys and the calendars and contacts with the ones in the backup, and starts everything again. Anything created since the backup was
        made is lost.
      </P>

      <H3 id="new-server">Moving to a new server</H3>
      <List
        ordered
        items={[
          <>On the old server, make an exact backup: <Mono>sudo rexo backup --offline</Mono>. Copy the archive and its <Mono>.sha256</Mono> file off the server.</>,
          <>Install Rexo on the new server with the <strong>same hostname</strong>: <Mono>curl -fsSL https://rexo.email/install.sh | sudo bash -s -- --hostname mail.example.org</Mono>. You do not need to open the setup link.</>,
          "Copy both backup files onto the new server.",
          <>Run <Mono>sudo rexo restore /path/to/rexo-backup-….tar</Mono> and type <Mono>restore</Mono>.</>,
          "Point the hostname's A record at the new server's IP address, and set reverse DNS (PTR) for the new address at the new provider. Wait for the certificate (sudo rexo status shows it).",
          "Sign in to the admin panel with your existing owner account and check the DNS records of each domain.",
          "When everything works on the new server, stop the old one.",
        ]}
      />
      <P>
        Mailbox passwords, administrator accounts, API tokens and DKIM keys all come across, so people and mail apps
        carry on without changes. The SPF record Rexo suggests (<Mono>v=spf1 mx ~all</Mono>) follows the MX record, so
        it needs no change either; if you wrote IP addresses into SPF yourself, update them. If you restore onto a
        server with a different hostname, Rexo warns you, and DNS records and mail app settings must then be changed
        to the new name.
      </P>

      <H2 id="updates">Updates</H2>
      <Code label="On the server" copy="sudo rexo update">
        {"sudo rexo update"}
      </Code>
      <P>An update:</P>
      <List
        ordered
        items={[
          "backs up the database (only the database; mail is not touched by an update);",
          "downloads the newer version of the Rexo source;",
          "rebuilds the containers and restarts them, which pauses mail for a minute or two;",
          "waits until every service is healthy and tells you whether it is;",
          "prints how to go back.",
        ]}
      />
      <P>
        By default Rexo updates to the newest code of the version you installed from, which is <Mono>main</Mono> unless
        you chose another with <Mono>--ref</Mono>. Because this is an early release, <Mono>main</Mono> moves often. To
        move to a particular tag, branch or commit, use <Mono>sudo rexo update --ref &lt;ref&gt;</Mono>. Rexo does not
        update itself: nothing changes until you run the command.
      </P>

      <H3 id="go-back">Going back after an update</H3>
      <P>
        The end of every update prints two commands for your installation, with the real version and file name filled
        in. They look like this:
      </P>
      <Code label="Printed at the end of an update">{`Return to the version you had:   rexo update --ref <previous version>
If the newer version changed the database and the older one will not start, put the database back first:
  rexo restore /opt/rexo/backups/rexo-db-20261211-101500.tar`}</Code>
      <List
        items={[
          <>First try returning to the previous version with <Mono>sudo rexo update --ref &lt;previous version&gt;</Mono>.</>,
          "If the older version will not start because the newer one changed the database, restore the database backup the update made, then run the update command for the previous version again.",
          "Restoring that backup puts back the database only. Mail is not affected, but changes made in the admin panel since the update are undone.",
        ]}
      />
      <P>
        The previous source is also kept in <Mono>/opt/rexo/src.previous</Mono> until the next update. If an update
        fails half way, run <Mono>sudo rexo doctor</Mono> and see <A href="/docs/troubleshooting">Troubleshooting</A>.
      </P>
    </DocPage>
  );
}
