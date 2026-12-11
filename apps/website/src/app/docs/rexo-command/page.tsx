import { A, Callout, Code, DocPage, H2, H3, List, Mono, P, Table } from "@/components/docs";
import { pageMeta } from "@/lib/seo";

export const metadata = pageMeta({
  title: "The rexo command",
  description:
    "Reference for the rexo command on a Rexo.email server: status, logs, start, stop, restart, update, backup, restore, doctor, setup-link and uninstall, with every option and examples.",
  path: "/docs/rexo-command",
});

export default function RexoCommand() {
  return (
    <DocPage
      href="/docs/rexo-command"
      title="The rexo command"
      lede="The installer adds a rexo command to the server for everything you do from the terminal: checking on services, reading logs, updating, and making and restoring backups."
    >
      <H2 id="basics">Basics</H2>
      <P>
        Every command except <Mono>help</Mono> and <Mono>version</Mono> needs root, so run it with{" "}
        <Mono>sudo</Mono>. Only one command that changes something runs at a time; a second one stops and asks you to
        try again when the first has finished. Commands that change something write to <Mono>/var/log/rexo-install.log</Mono>, with passwords and
        keys removed.
      </P>
      <Code label="Show the commands" copy="sudo rexo help">
        {"sudo rexo help"}
      </Code>
      <P>
        On Red Hat family systems <Mono>sudo</Mono> may not find commands in <Mono>/usr/local/bin</Mono>. If{" "}
        <Mono>sudo rexo</Mono> says command not found, use the full path: <Mono>sudo /usr/local/bin/rexo status</Mono>.
      </P>
      <P>The services the commands talk about are:</P>
      <Table
        head={["Service", "What it is"]}
        rows={[
          [<Mono key="1">postfix</Mono>, "Sends and receives mail (ports 25, 465, 587)"],
          [<Mono key="2">dovecot</Mono>, "Stores mailboxes and serves mail apps (ports 993, 4190)"],
          [<Mono key="3">rspamd</Mono>, "Spam filter, and DKIM signing of outgoing mail"],
          [<Mono key="4">clamav</Mono>, "Virus scanner, only when installed with --antivirus"],
          [<Mono key="5">caddy</Mono>, "Web front door and certificates (ports 80, 443)"],
          [<Mono key="6">api</Mono>, "The API behind the admin panel"],
          [<Mono key="7">admin</Mono>, "The admin panel"],
          [<Mono key="8">webmail</Mono>, "Webmail"],
          [<Mono key="9">postgres</Mono>, "The database: accounts, domains, mailboxes, settings"],
          [<Mono key="10">redis</Mono>, "Short-term memory: sessions, limits, spam filter data"],
          [<Mono key="11">backup</Mono>, "Sends encrypted backups to remote storage, when set up in the admin panel"],
        ]}
      />

      <H2 id="status">status</H2>
      <P>
        What is running and whether it is healthy, the certificate in use and when it expires, and disk space for
        mail, the database and backups.
      </P>
      <Code copy="sudo rexo status">{"sudo rexo status"}</Code>
      <P>
        If the certificate line says a temporary self-signed certificate is in use, the hostname does not point to the
        server yet or ports 80 and 443 are not reachable. A trusted certificate is issued automatically once both are
        right.
      </P>

      <H2 id="logs">logs</H2>
      <P>
        Recent log lines from every service, or from one. Shows the last 200 lines unless you ask for more.
      </P>
      <Table
        head={["Option", "Meaning"]}
        rows={[
          [<Mono key="1">[service]</Mono>, "Only this service, for example postfix"],
          [<Mono key="2">-f</Mono>, <>Keep following new lines until you press Ctrl+C. Also <Mono>--follow</Mono></>],
          [<Mono key="3">--tail N</Mono>, "Show the last N lines instead of 200"],
        ]}
      />
      <Code label="Examples">{`sudo rexo logs postfix
sudo rexo logs dovecot -f
sudo rexo logs caddy --tail 500`}</Code>

      <H2 id="start-stop">start, stop, restart</H2>
      <Table
        head={["Command", "What it does"]}
        rows={[
          [<Mono key="1">sudo rexo start</Mono>, "Starts every service and waits until all are healthy"],
          [<Mono key="2">sudo rexo stop</Mono>, "Stops every service. While stopped, no mail is accepted; other servers keep it and retry for a few days"],
          [<Mono key="3">sudo rexo restart</Mono>, "Restarts everything and waits until healthy"],
          [<Mono key="4">sudo rexo restart postfix</Mono>, "Restarts one service"],
        ]}
      />
      <P>
        Services start by themselves when the server reboots, unless you stopped them with <Mono>rexo stop</Mono>; then
        start them again with <Mono>rexo start</Mono>.
      </P>

      <H2 id="update">update</H2>
      <P>
        Finds the latest signed release, checks its signature, backs up the database, downloads the release and
        checks it against the signed checksum before unpacking it, rebuilds the containers, restarts and checks that
        everything is healthy. Mail services restart, which takes a minute or two. At the end it prints how to go back.
        If a check fails, nothing changes and Rexo keeps running the version it has.
      </P>
      <Table
        head={["Option", "Meaning"]}
        rows={[
          [<Mono key="1">--ref &lt;ref&gt;</Mono>, <>For advanced use: update to this tag, branch or commit instead of the latest release. Only release tags are checked against a signature; anything else is installed unverified, with a warning.</>],
          [<Mono key="2">--yes</Mono>, <>Do not ask for confirmation. Also <Mono>-y</Mono></>],
        ]}
      />
      <Code label="Examples">{`sudo rexo update
sudo rexo update --yes
sudo rexo update --ref v1.2.0`}</Code>
      <P>
        Details, and how to go back to the version you had: <A href="/docs/backups#updates">Backups and updates</A>.
      </P>

      <H2 id="backup">backup</H2>
      <P>
        Saves the database, all mail, the DKIM keys and a copy of the settings file to one archive in{" "}
        <Mono>/opt/rexo/backups</Mono>, with a checksum file next to it. Mail keeps flowing while it runs.
      </P>
      <Table
        head={["Option", "Meaning"]}
        rows={[
          [<Mono key="1">--db-only</Mono>, "Save the database only: no mail, no DKIM keys"],
          [<Mono key="2">--offline</Mono>, "Pause the mail services while mail is copied, so the copy is exact. Mail is not accepted for those minutes; other servers retry"],
          [<Mono key="3">--keep N</Mono>, "Afterwards, delete all but the newest N backups of the same kind"],
          [<Mono key="4">--schedule on|off</Mono>, "Turn the daily backup on or off (with --keep N: how many it keeps)"],
        ]}
      />
      <Code label="Examples">{`sudo rexo backup
sudo rexo backup --offline
sudo rexo backup --db-only`}</Code>
      <P>
        What is in the archive and how to copy it off the server: <A href="/docs/backups">Backups and updates</A>.
      </P>

      <H2 id="restore">restore</H2>
      <P>
        Replaces the data on this server with the data in a backup. It checks the archive against its checksum file,
        shows where and when the backup was made, asks you to type <Mono>restore</Mono>, offers to make a backup of
        the current data first, pauses mail, restores, and starts everything again.
      </P>
      <Table
        head={["Option", "Meaning"]}
        rows={[
          [<Mono key="1">&lt;file&gt;</Mono>, "The backup archive (.tar). Its .sha256 file must be next to it"],
          [<Mono key="2">--skip-checksum</Mono>, "Restore even though the checksum file is missing. Not recommended"],
          [<Mono key="3">--from-remote</Mono>, "Restore the newest remote backup instead of a file. Asks for the repository address, storage keys and repository password"],
          [<Mono key="4">--remote-config &lt;file&gt;</Mono>, "With --from-remote: read those details from a file (repository, access_key_id, secret_access_key, region, password, ssh_key, ssh_port)"],
          [<Mono key="5">--snapshot &lt;id&gt;</Mono>, "With --from-remote: restore this backup instead of the newest"],
        ]}
      />
      <Code label="Example" copy="sudo rexo restore /opt/rexo/backups/rexo-backup-20261211-020000.tar">
        {"sudo rexo restore /opt/rexo/backups/rexo-backup-20261211-020000.tar"}
      </Code>
      <Callout tone="warn" title="Restoring replaces data">
        Anything created since the backup was made, including mail that arrived since, is lost. Accept the offer to
        back up the current data first.
      </Callout>

      <H2 id="doctor">doctor</H2>
      <P>
        Runs the installer&apos;s server checks again, plus checks of the installation itself, and says how to fix
        each problem it finds: memory, disk, clock, DNS for the hostname, reverse DNS, outgoing port 25, ports in use,
        the settings file, service health, the certificate, and whether the API answers. It also prints the firewall
        commands if a firewall is active.
      </P>
      <Code copy="sudo rexo doctor">{"sudo rexo doctor"}</Code>
      <P>
        One thing it cannot test from the server itself is whether mail can reach you from outside on port 25. To be
        sure, send a message from an address at another provider.
      </P>

      <H2 id="setup-link">setup-link</H2>
      <P>
        Shows the one-time link that creates the owner account. Once setup is finished it says so and points you to
        the admin panel instead.
      </P>
      <Code copy="sudo rexo setup-link">{"sudo rexo setup-link"}</Code>

      <H2 id="uninstall">uninstall</H2>
      <P>
        Removes Rexo&apos;s containers, the images built for them, the installed source and tools in{" "}
        <Mono>/opt/rexo</Mono>, and the rexo command. It offers to make a backup first and asks you to type{" "}
        <Mono>uninstall</Mono>.
      </P>
      <List
        items={[
          <>By default it keeps all mail, the database, DKIM keys and certificates (Docker volumes whose names start with <Mono>rexo_</Mono>) and <Mono>/opt/rexo/.env</Mono>, so installing again picks everything up.</>,
          <>It always keeps backups in <Mono>/opt/rexo/backups</Mono>, Docker itself, your firewall rules and every other package.</>,
          <>With <Mono>--purge-data</Mono> it also deletes all mail, the database, DKIM keys, certificates and the settings file. You must also type <Mono>delete all mail</Mono>. This cannot be undone.</>,
        ]}
      />
      <Code label="Examples">{`sudo rexo uninstall
sudo rexo uninstall --purge-data`}</Code>

      <H2 id="other">help and version</H2>
      <P>
        <Mono>rexo help</Mono> lists the commands and <Mono>rexo version</Mono> prints the version of the rexo tools.
        Neither needs root.
      </P>

      <H3 id="installer-again">Running the installer again</H3>
      <P>
        If the rexo command itself is missing or damaged, run the install command again. It repairs the installation
        and keeps your settings and mail. See <A href="/docs/installation">Installation</A>.
      </P>
    </DocPage>
  );
}
