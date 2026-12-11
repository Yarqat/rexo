import { A, Callout, Code, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "Backups and updates",
  description:
    "Back up a Rexo.email server every day, send encrypted backups to S3-compatible storage or SFTP, restore a whole server or one mailbox, and update safely with signed releases.",
  path: "/docs/backups",
});

const copyOff = `# Run this on your own computer, not on the server
scp 'root@mail.example.org:/opt/rexo/backups/rexo-backup-20261211-020000.tar*' .`;

const remoteConfig = `# /root/rexo-remote.conf  (delete it when you are done: it holds keys)
repository = s3:https://s3.eu-central-1.amazonaws.com/my-bucket/rexo
access_key_id = AKIA...
secret_access_key = ...
region = eu-central-1
password = the repository password you stored`;

export default function Backups() {
  return (
    <DocPage
      href="/docs/backups"
      title="Backups and updates"
      lede="Rexo backs itself up every day on the server, and can also send encrypted backups somewhere else. Updates install only signed releases, back up the database first and tell you how to go back."
    >
      <H2 id="kinds">Two kinds of backup</H2>
      <Table
        head={["", "On the server", "Remote"]}
        rows={[
          ["Set up with", <Mono key="a">rexo backup</Mono>, "The admin panel, Remote backups (server owner)"],
          ["Kept", <><Mono key="b">/opt/rexo/backups</Mono> on this server</>, "S3-compatible storage (Amazon S3, Backblaze B2, Wasabi, Cloudflare R2, MinIO, others) or your own server over SFTP"],
          ["Schedule", "Daily at 03:30 server time, newest 7 kept (changeable)", "Daily at a time you choose (UTC), keeping daily, weekly and monthly backups"],
          ["Protects against", "Mistakes, failed updates", "Losing the whole server"],
          ["Encrypted", "No: treat the files as secret", "Yes, before anything leaves the server"],
        ]}
      />
      <P>Use both. A backup that only lives on the server is lost with the server.</P>

      <H2 id="local">Backups on the server</H2>
      <Code label="On the server" copy="sudo rexo backup">
        {"sudo rexo backup"}
      </Code>
      <P>
        This writes an archive such as <Mono>/opt/rexo/backups/rexo-backup-20261211-020000.tar</Mono> (the date and
        time are in UTC) and a checksum file with the same name plus <Mono>.sha256</Mono>. Keep the two together: a
        restore checks one against the other.
      </P>
      <P>
        The installer schedules one every day. <Mono>sudo rexo backup --schedule off</Mono> turns that off,{" "}
        <Mono>sudo rexo backup --schedule on --keep 14</Mono> turns it on and keeps the newest 14.
      </P>
      <P>
        Mail keeps flowing while the backup runs, so a message that arrives during the copy may be left out. For an
        exact copy, for example right before moving to a new server, use <Mono>sudo rexo backup --offline</Mono>, which
        pauses the mail services for the minutes the copy takes and also saves the queue of outgoing mail.
      </P>

      <H3 id="contents">What a backup on the server contains</H3>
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
      <Callout tone="warn" title="Treat these files as secret">
        A full backup holds all mail and the server&apos;s passwords and keys. Anyone with the file can read the mail.
        If you copy it off the server yourself, keep it somewhere only you can reach.
      </Callout>
      <Code label="Copy a backup to your computer" copy={copyOff}>
        {copyOff}
      </Code>

      <H2 id="remote">Remote backups</H2>
      <P>
        In the admin panel, open <strong>Remote backups</strong> (server owner only) and choose where to keep them.
        Rexo uses restic: every backup is encrypted on this server with a repository password before it is sent, and
        only data that changed since the last backup travels, so daily backups are small after the first one.
      </P>
      <List
        items={[
          <><strong>S3-compatible storage.</strong> Create a private bucket and an access key that may read, write, list and delete in that bucket only. Enter the storage address (the panel fills it in for Amazon S3, Backblaze B2 and Wasabi from the region), bucket, an optional folder, the access key ID and the secret.</>,
          <><strong>Your own server (SFTP).</strong> Enter the server, user and folder. Rexo makes an SSH key and shows its public half: add that line to the user&apos;s <Mono>~/.ssh/authorized_keys</Mono>, then press <strong>Try again</strong>. The server&apos;s fingerprint is remembered from the first connection, so a server that changes is noticed.</>,
        ]}
      />
      <Callout tone="warn" title="Store the repository password away from the server">
        When you first save the settings, Rexo shows the repository password once. Without it nobody, including you,
        can read the backups. Keep it in a password manager or on paper, not only on this server.
      </Callout>
      <P>
        Each remote backup holds a consistent copy of the database, all mail, the DKIM keys, everyone&apos;s calendars
        and address books, and the server&apos;s secret key (needed to read the settings stored in the database on a new server). Old backups are removed by
        the retention you choose, for example 7 daily, 4 weekly and 6 monthly.
      </P>
      <List
        items={[
          <><strong>Back up now</strong> makes one straight away.</>,
          <><strong>Check repository</strong> reads part of the stored data back to prove it can be restored. Each check reads a different twentieth, so regular checks cover everything.</>,
          <><strong>Show backups</strong> lists what is in the storage, read from the storage itself.</>,
          <>A failed backup shows a warning at the top of the page and is recorded as a <Mono>backup.failed</Mono> event. The page also warns when there has been no good backup for two days.</>,
        ]}
      />
      <P>
        Credentials and keys are stored encrypted and never shown again; the panel shows only the last four characters
        of the secret. <strong>Stop</strong> ends remote backups without deleting anything from the storage.
      </P>

      <H2 id="restore">Restoring</H2>
      <H3 id="restore-local">From a backup on the server</H3>
      <Code label="On the server" copy="sudo rexo restore /opt/rexo/backups/rexo-backup-20261211-020000.tar">
        {"sudo rexo restore /opt/rexo/backups/rexo-backup-20261211-020000.tar"}
      </Code>
      <P>
        Restore checks the archive, shows where and when it was made, and asks you to type <Mono>restore</Mono>. It
        offers to back up the current data first; say yes. It then pauses mail, replaces the database, all mail, the DKIM
        keys and the calendars and contacts with the ones in the backup, and starts everything again. Anything created since the backup was
        made is lost.
      </P>

      <H3 id="restore-remote">The whole server, from remote backups</H3>
      <P>After losing a server, install Rexo on a new one with the same hostname, then run:</P>
      <Code label="On the new server" copy="sudo rexo restore --from-remote">
        {"sudo rexo restore --from-remote"}
      </Code>
      <P>
        It asks for the repository address (shown in the panel under Remote backups; note it down), the storage keys
        and the repository password, lists the backups, asks you to type{" "}
        <Mono>restore</Mono>, downloads the newest one and replaces the database, mail, DKIM keys, calendars and contacts. Add{" "}
        <Mono>--snapshot &lt;id&gt;</Mono> for an older backup. To avoid typing, put the details in a file:
      </P>
      <Code label="Details in a file" copy={remoteConfig}>
        {remoteConfig}
      </Code>
      <Code label="On the new server" copy="sudo rexo restore --from-remote --remote-config /root/rexo-remote.conf">
        {"sudo rexo restore --from-remote --remote-config /root/rexo-remote.conf"}
      </Code>
      <P>
        For SFTP the key Rexo made is gone with the old server, so give the path to a private key that can sign in to
        the backup server, for example your own (<Mono>ssh_key = /root/.ssh/id_ed25519</Mono>, and{" "}
        <Mono>ssh_port</Mono> if it is not 22).
      </P>
      <P>
        The remote backup settings are part of the restored database, so the new server carries on backing up to the
        same place. If you set Rexo up again instead of restoring, choose <strong>Use backups that already
        exist</strong> in Remote backups and enter the same repository password.
      </P>

      <H3 id="restore-mailbox">One mailbox</H3>
      <P>
        Under Remote backups, <strong>Show backups</strong>, then <strong>Restore one mailbox</strong>: pick the backup
        and the mailbox. The mail from that backup appears in a new folder called Restored with the date, inside the
        mailbox. Nothing already in the mailbox is changed or removed, so the person can move back what they need.
      </P>

      <H3 id="new-server">Moving to a new server</H3>
      <List
        ordered
        items={[
          <>On the old server, make an exact backup: <Mono>sudo rexo backup --offline</Mono>. Copy the archive and its <Mono>.sha256</Mono> file off the server (or use remote backups and <Mono>rexo restore --from-remote</Mono>).</>,
          <>Install Rexo on the new server with the <strong>same hostname</strong>. You do not need to open the setup link.</>,
          <>Copy both backup files onto the new server and run <Mono>sudo rexo restore /path/to/rexo-backup-….tar</Mono>.</>,
          "Point the hostname's A record at the new server's IP address, and set reverse DNS (PTR) for the new address at the new provider. Wait for the certificate (sudo rexo status shows it).",
          "Sign in to the admin panel with your existing owner account and check the DNS records of each domain.",
          "When everything works on the new server, stop the old one.",
        ]}
      />

      <H2 id="updates">Updates</H2>
      <Code label="On the server" copy="sudo rexo update">
        {"sudo rexo update"}
      </Code>
      <P>An update:</P>
      <List
        ordered
        items={[
          "finds the latest published release of Rexo;",
          "downloads its checksum list and signature, and checks the signature with the key built into Rexo;",
          "backs up the database (mail is not touched by an update);",
          "downloads the release, checks it against the signed checksum, and only then unpacks it;",
          "rebuilds the containers and restarts them, which pauses mail for a minute or two;",
          "waits until every service is healthy and prints how to go back.",
        ]}
      />
      <P>
        If the signature or the checksum does not match, nothing is unpacked and nothing changes: Rexo keeps running
        the version it has. Rexo never updates itself; nothing happens until you run the command. An update never moves
        to an older release on its own.
      </P>
      <P>
        Until the first release is published, installs and updates use the development version (<Mono>main</Mono>)
        and say clearly that it is not signed. For advanced use, <Mono>sudo rexo update --ref &lt;ref&gt;</Mono>{" "}
        installs a particular tag, branch or commit; only release tags (such as <Mono>v1.2.0</Mono>) are checked
        against a signature, and anything else is installed unverified with a warning.
      </P>

      <H3 id="go-back">Going back after an update</H3>
      <Code label="Printed at the end of an update">{`Return to the version you had:   rexo update --ref <previous version>
If the newer version changed the database and the older one will not start, put the database back first:
  rexo restore /opt/rexo/backups/rexo-db-20261211-101500.tar`}</Code>
      <P>
        Restoring that backup puts back the database only. Mail is not affected, but changes made in the admin panel
        since the update are undone. The previous source is also kept in <Mono>/opt/rexo/src.previous</Mono> until the
        next update. If an update fails half way, run <Mono>sudo rexo doctor</Mono> and see{" "}
        <A href="/docs/troubleshooting">Troubleshooting</A>.
      </P>
    </DocPage>
  );
}
